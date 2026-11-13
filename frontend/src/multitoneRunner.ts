import { MultitoneAudio } from './multitoneAudio';
import { MultitoneWorkerClient } from './multitoneWorkerClient';
import type { MultitoneProcessor } from './multitoneWorkerClient';
import type { MultitonePlan } from './multitoneDsp';
import { idleSweep, restoreSweep } from './responseRunner';
import type { SweepSettings, SweepState } from './responseRunner';
import type { SamplePacket } from './protocol';

interface MultitoneOutput {
  readonly sampleRate: number | null;
  onRouteLost: ((message: string) => void) | null;
  prepare(sinkId: string): Promise<void>;
  play(samples: Float32Array, levelDbFS: number): void;
  stop(immediate?: boolean): Promise<void>;
}

export class MultitoneRunner {
  state: SweepState = { ...idleSweep, rows: [] };
  private processor: MultitoneProcessor | null = null;
  private plan: MultitonePlan | null = null;
  private samples = new Float32Array(0);
  private used = 0;
  private settling = 0;
  private ready = false;
  private rate = 0;
  private channel = 0;
  private generation = 0;
  private expectedFrame: bigint | null = null;
  private lastPacket = 0;
  private phaseStarted = 0;
  private lastEmitted = 0;

  constructor(private changed: (state: SweepState) => void,
    private audio: MultitoneOutput = new MultitoneAudio(),
    private createProcessor: () => MultitoneProcessor = () => new MultitoneWorkerClient(),
    private now = () => performance.now()) {
    audio.onRouteLost = message => this.fail(message);
  }
  private emit(patch: Partial<SweepState>) {
    this.state = { ...this.state, ...patch }; this.changed(this.state);
  }
  async start(settings: SweepSettings, sinkId: string, outputLabel: string, captureRate: number) {
    if (this.state.active) throw new Error('A response measurement is already running');
    const generation = ++this.generation;
    this.rate = captureRate; this.channel = settings.channel;
    this.expectedFrame = null; this.ready = false; this.used = 0;
    this.lastPacket = this.phaseStarted = this.lastEmitted = this.now();
    this.emit({ ...idleSweep, rows: [], active: true, phase: 'Routing output',
      captureProgress: 0, captureTotal: 0, detail: '',
      startHz: settings.startHz, endHz: settings.endHz,
      resultLabel: `Multitone · ${outputLabel} · ADC ${settings.channel + 1} · ${settings.levelDbFS} dBFS combined peak · ${captureRate} Hz capture` });
    try {
      const safe = restoreSweep(settings);
      if (Object.keys(safe).some(key => safe[key as keyof SweepSettings] !== settings[key as keyof SweepSettings]) ||
          settings.startHz >= settings.endHz || settings.startHz > 1000 || settings.endHz < 1000)
        throw new Error('Use valid measurement settings with a range including 1 kHz');
      await this.audio.prepare(sinkId);
      if (generation !== this.generation) return;
      if (!this.audio.sampleRate || settings.endHz > Math.min(captureRate, this.audio.sampleRate) * .45)
        throw new Error('End frequency must be below 45% of both playback and capture rates');
      this.emit({ phase: 'Preparing multitone' });
      this.processor = this.createProcessor();
      const plan = await this.processor.prepare(settings, this.audio.sampleRate, captureRate);
      if (generation !== this.generation) return;
      this.plan = plan;
      this.samples = new Float32Array(plan.captureFrames);
      this.settling = Math.max(plan.settleFrames, Math.ceil(captureRate * .35));
      this.emit({ phase: 'Settling', total: plan.frequencies.length,
        captureTotal: plan.captureFrames / captureRate,
        resultLabel: `${this.state.resultLabel} · ${plan.playbackRate} Hz playback`,
        detail: `${plan.frequencies.length} simultaneous tones · ${(plan.captureFrames / captureRate).toFixed(2)} s capture · ${plan.crestFactorDb.toFixed(1)} dB crest factor` });
      this.audio.play(plan.waveform, settings.levelDbFS);
      this.ready = true; this.phaseStarted = this.lastPacket = this.now();
    } catch (error) {
      if (generation === this.generation) this.fail(error instanceof Error ? error.message : 'Could not start multitone');
    }
  }
  feed(packet: SamplePacket) {
    if (!this.state.active) return;
    this.lastPacket = this.now();
    if (packet.discontinuity || packet.sampleRate !== this.rate ||
        (this.expectedFrame !== null && packet.firstSampleIndex !== this.expectedFrame)) {
      this.fail('Capture discontinuity or sample-rate change. Multitone measurement invalidated.'); return;
    }
    this.expectedFrame = packet.firstSampleIndex + BigInt(packet.frameCount);
    const input = packet.samples[this.channel];
    if (!input) { this.fail('Selected ADC channel is unavailable'); return; }
    if (!this.ready) return;
    if (input.some(value => !Number.isFinite(value) || Math.abs(value) >= .9999)) {
      this.fail('ADC clipping detected. Reduce the combined output level and measure again.'); return;
    }
    const skip = Math.min(this.settling, input.length);
    this.settling -= skip;
    if (this.settling) return;
    if (this.state.phase === 'Settling') this.emit({ phase: 'Capturing all tones' });
    const count = Math.min(input.length - skip, this.samples.length - this.used);
    this.samples.set(input.subarray(skip, skip + count), this.used); this.used += count;
    if (this.now() - this.lastEmitted >= 100 || this.used === this.samples.length) {
      this.lastEmitted = this.now(); this.emit({ captureProgress: this.used / this.rate });
    }
    if (this.used === this.samples.length) void this.analyze();
  }
  private async analyze() {
    this.ready = false;
    const generation = this.generation;
    this.phaseStarted = this.now();
    this.emit({ phase: 'Analyzing all tones' });
    try {
      // End the stimulus before analysis; cancellation also terminates the worker.
      await this.audio.stop(true);
      if (generation !== this.generation) return;
      const result = await this.processor!.analyze(this.samples);
      if (generation !== this.generation) return;
      if (!result.valid) { this.fail(result.reason || 'Multitone quality checks failed'); return; }
      this.emit({ rows: result.rows, progress: result.rows.length,
        detail: `${this.plan!.frequencies.length} tones · ${(this.plan!.captureFrames / this.rate).toFixed(2)} s capture · ${(this.plan!.peakDbFS + 20 * Math.log10(this.plan!.perTonePeak)).toFixed(1)} dBFS per output tone · clock offset ${result.clockPpm.toFixed(0)} ppm · residual quality ${result.qualityDb.toFixed(1)} dB`,
        resultLabel: `${this.state.resultLabel} · ${(this.plan!.captureFrames / this.rate).toFixed(2)} s record · ${result.clockPpm.toFixed(0)} ppm clock offset` });
      this.finish('Complete', '');
    } catch (error) {
      if (generation === this.generation) this.fail(error instanceof Error ? error.message : 'Multitone analysis failed');
    }
  }
  watch() {
    if (!this.state.active) return;
    if (this.now() - this.lastPacket > 1500) this.fail('Live capture stopped. Check the CDC connection.');
    else if (this.now() - this.phaseStarted > Math.max(30000, (this.state.captureTotal ?? 0) * 1000 + 10000))
      this.fail('Multitone measurement timed out. Check the stream and try again.');
  }
  cancel() { if (this.state.active) this.finish('Cancelled', 'Multitone measurement stopped; no completed result.'); }
  fail(message: string) { if (this.state.active) this.finish('Failed', message); }
  private finish(phase: string, error: string) {
    this.generation++; this.ready = false;
    this.processor?.dispose(); this.processor = null; this.plan = null; this.samples = new Float32Array(0);
    void this.audio.stop(true).catch(() => {});
    this.emit({ active: false, phase, error });
  }
  dispose() { this.changed = () => {}; this.cancel(); }
}
