import { AudioGenerator } from './audio';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';
import { logSweepFrequencies, measureTone, normalizeResponse, RESPONSE_REFERENCE_HZ, windowSizeForFrequency } from './responseDsp';

export interface SweepSettings {
  startHz: number; endHz: number; points: number; levelDbFS: number; channel: number;
}
export interface SweepRow { frequencyHz: number; levelDbFS: number; responseDb: number | null; connectToPrevious?: boolean }
export interface SweepState {
  active: boolean; phase: string; progress: number; total: number;
  currentHz: number | null; rows: SweepRow[]; error: string; resultLabel: string;
  startHz: number; endHz: number;
  captureProgress?: number; captureTotal?: number; detail?: string;
}
export const defaultSweep: SweepSettings = { startHz: 20, endHz: 20000, points: 31, levelDbFS: -30, channel: 0 };
export const idleSweep: SweepState = { active: false, phase: 'Ready', progress: 0, total: 0, currentHz: null, rows: [], error: '', resultLabel: '', startHz: 20, endHz: 20000 };

export function restoreSweep(value: Partial<SweepSettings> | null | undefined): SweepSettings {
  const bounded = (v: unknown, low: number, high: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(low, Math.min(high, v)) : fallback;
  return {
    startHz: bounded(value?.startHz, 20, 20000, 20),
    endHz: bounded(value?.endHz, 20, 20000, 20000),
    points: Math.round(bounded(value?.points, 5, 101, 31)),
    levelDbFS: bounded(value?.levelDbFS, -90, -6, -30),
    channel: value?.channel === 1 ? 1 : 0,
  };
}

interface SweepAudio {
  readonly sampleRate: number | null;
  onRouteLost: ((message: string) => void) | null;
  start(settings: GeneratorSettings, sinkId: string): Promise<void>;
  update(settings: GeneratorSettings): void;
  stop(immediate?: boolean): Promise<void>;
}

/** Sequential, capture-driven stepped sweep. Only real decoded device packets enter here. */
export class ResponseRunner {
  state: SweepState = { ...idleSweep, rows: [] };
  private settings = defaultSweep;
  private frequencies: number[] = [];
  private step = 0;
  private orderedFrequencies: number[] = [];
  private rate = 0;
  private window = new Float32Array(0);
  private used = 0;
  private accepted: number[] = [];
  private settled = false;
  private generation = 0;
  private ready = false;
  private stepStarted = 0;
  private lastPacket = 0;
  private expectedFrame: bigint | null = null;
  private rejection = '';

  constructor(private changed: (state: SweepState) => void,
    private audio: SweepAudio = new AudioGenerator(), private now = () => performance.now()) {
    audio.onRouteLost = message => this.fail(message);
  }
  private emit(patch: Partial<SweepState>) {
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
  }
  private tone(muted = false): GeneratorSettings {
    return { wave: 'sine', frequency: this.state.currentHz!, level: this.settings.levelDbFS, muted };
  }
  async start(settings: SweepSettings, sinkId: string, outputLabel: string, captureRate: number) {
    if (this.state.active) throw new Error('A sweep is already running');
    const generation = ++this.generation;
    this.settings = { ...settings };
    this.rate = captureRate;
    this.ready = false;
    this.expectedFrame = null;
    this.emit({ ...idleSweep, active: true, phase: 'Starting', rows: [],
      startHz: settings.startHz, endHz: settings.endHz,
      captureProgress: undefined, captureTotal: undefined, detail: undefined,
      resultLabel: `Stepped sine · ${outputLabel} · ADC ${settings.channel + 1} · ${settings.levelDbFS} dBFS output · ${captureRate} Hz capture` });
    this.lastPacket = this.stepStarted = this.now();
    try {
      const safe = restoreSweep(settings);
      if (Object.keys(safe).some(key => safe[key as keyof SweepSettings] !== settings[key as keyof SweepSettings])) throw new Error('Sweep settings are out of range');
      if (settings.startHz >= settings.endHz || settings.startHz > 1000 || settings.endHz < 1000)
        throw new Error('Sweep range must include 1 kHz for normalization');
      this.orderedFrequencies = logSweepFrequencies(settings.startHz, settings.endHz, settings.points, captureRate);
      // Use a provisional reference for the live graph, then replace it in sweep order.
      this.step = 0;
      this.frequencies = this.orderedFrequencies[0] === RESPONSE_REFERENCE_HZ
        ? this.orderedFrequencies : [RESPONSE_REFERENCE_HZ, ...this.orderedFrequencies];
      this.emit({ total: this.orderedFrequencies.length, currentHz: this.frequencies[0] });
      // Start silent, verify output sample rate, then enable the selected route.
      await this.audio.start(this.tone(true), sinkId);
      if (generation !== this.generation) return;
      if (!this.audio.sampleRate || settings.endHz > Math.min(captureRate, this.audio.sampleRate) * .45)
        throw new Error('End frequency must be below 45% of both playback and capture rates');
      this.ready = true;
      this.lastPacket = this.now();
      this.nextStep();
    } catch (error) {
      if (generation === this.generation) this.fail(error instanceof Error ? error.message : 'Sweep could not start');
    }
  }
  private nextStep() {
    const frequencyHz = this.frequencies[this.step];
    this.window = new Float32Array(windowSizeForFrequency(frequencyHz, this.rate));
    this.used = 0; this.accepted = []; this.settled = false; this.rejection = '';
    this.stepStarted = this.now();
    this.emit({ currentHz: frequencyHz, phase: this.state.progress === 0 ? 'Measuring 1 kHz reference' : 'Settling' });
    this.audio.update(this.tone());
  }
  feed(packet: SamplePacket) {
    if (!this.state.active) return;
    this.lastPacket = this.now();
    if (packet.discontinuity || packet.sampleRate !== this.rate ||
        (this.expectedFrame !== null && packet.firstSampleIndex !== this.expectedFrame)) {
      this.fail('Capture discontinuity or sample-rate change. Sweep invalidated; run again.'); return;
    }
    this.expectedFrame = packet.firstSampleIndex + BigInt(packet.frameCount);
    const samples = packet.samples[this.settings.channel];
    if (!samples) { this.fail('Selected ADC channel is unavailable'); return; }
    if (!this.ready) return;
    if (samples.some(value => !Number.isFinite(value) || Math.abs(value) >= .9999)) {
      this.fail('ADC clipping detected. Reduce the output level and run again.'); return;
    }
    let cursor = 0;
    while (cursor < samples.length) {
      const count = Math.min(samples.length - cursor, this.window.length - this.used);
      this.window.set(samples.subarray(cursor, cursor + count), this.used);
      cursor += count; this.used += count;
      if (this.used !== this.window.length) continue;
      this.used = 0;
      const tone = measureTone(this.window, this.rate, this.state.currentHz!);
      if (!tone.valid) {
        this.rejection = tone.reason || 'Expected tone is not stable';
        this.settled = false; this.accepted = [];
        continue;
      }
      if (!this.settled) { this.settled = true; this.emit({ phase: this.state.progress === 0 ? 'Measuring 1 kHz reference' : 'Measuring' }); continue; }
      this.accepted.push(tone.levelDbFS);
      if (this.accepted.length < 2) continue;
      // Reject a changing level instead of plotting a transient as response.
      if (Math.abs(this.accepted[0] - this.accepted[1]) > .4) {
        this.rejection = 'Tone level is still changing';
        this.accepted.shift(); continue;
      }
      const amplitude = this.accepted.reduce((sum, level) => sum + 10 ** (level / 20), 0) / 2;
      const existing = this.state.rows.filter(row => row.frequencyHz !== this.state.currentHz);
      const rows = [...existing, { frequencyHz: this.state.currentHz!, levelDbFS: 20 * Math.log10(amplitude), responseDb: null }];
      const measured = new Set(rows.map(row => row.frequencyHz));
      const normalized = normalizeResponse(rows).map(row => {
        const index = this.orderedFrequencies.indexOf(row.frequencyHz);
        return { ...row, connectToPrevious: index === 0 || measured.has(this.orderedFrequencies[index - 1]) };
      });
      this.emit({ rows: normalized, progress: rows.length });
      if (++this.step === this.frequencies.length) {
        this.finish('Complete', '');
      } else this.nextStep();
      // The remainder of this packet was captured before the frequency change.
      return;
    }
  }
  watch() {
    if (!this.state.active) return;
    if (this.now() - this.lastPacket > 1500) this.fail('Live capture stopped. Sweep invalidated; check the CDC connection.');
    else if (this.now() - this.stepStarted > 10000)
      this.fail(`No stable ${this.state.currentHz?.toFixed(1) ?? ''} Hz tone: ${this.rejection || 'check the output route, cable, ADC channel, and level'}`);
  }
  fail(message: string) { if (this.state.active) this.finish('Failed', message); }
  cancel() { if (this.state.active) this.finish('Cancelled', 'Sweep stopped; partial points are not a completed measurement.'); }
  private finish(phase: string, error: string) {
    this.generation++; this.ready = false;
    void this.audio.stop(true).catch(() => {});
    this.emit({ active: false, phase, error });
  }
  dispose() { this.changed = () => {}; this.cancel(); }
}
