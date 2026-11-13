import { AudioGenerator } from './audio';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';
import { logSweepFrequencies } from './responseDsp';
import { crosstalkWindowSize, measureCrosstalkBlock, summarizeCrosstalk } from './crosstalkDsp';
import type { CrosstalkReading, CrosstalkBlock } from './crosstalkDsp';

export interface CrosstalkSettings { startHz: number; endHz: number; points: number; levelDbFS: number; leftAdc: number; integrationSeconds: number }
export const defaultCrosstalk: CrosstalkSettings = { startHz: 100, endHz: 10000, points: 15, levelDbFS: -24, leftAdc: 0, integrationSeconds: 2 };
export function restoreCrosstalk(value: Partial<CrosstalkSettings> | undefined): CrosstalkSettings {
  const number = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  return { startHz: number(value?.startHz, 20, 20000, 100), endHz: number(value?.endHz, 20, 20000, 10000),
    points: Math.round(number(value?.points, 3, 61, 15)), levelDbFS: number(value?.levelDbFS, -60, -6, -24), leftAdc: value?.leftAdc === 1 ? 1 : 0,
    integrationSeconds: [.5,2,8].includes(value?.integrationSeconds ?? 0) ? value!.integrationSeconds! : 2 };
}
export interface CrosstalkRow extends CrosstalkReading { direction: 'L → R' | 'R → L' }
export interface CrosstalkState { active: boolean; phase: string; error: string; rows: CrosstalkRow[];
  progress: number; total: number; currentHz: number | null; direction: string; label: string; startHz: number; endHz: number }
export const idleCrosstalk: CrosstalkState = { active: false, phase: 'Ready', error: '', rows: [], progress: 0, total: 0,
  currentHz: null, direction: '', label: '', startHz: 100, endHz: 10000 };
interface Audio { sampleRate: number | null; onRouteLost: ((message: string) => void) | null;
  start(settings: GeneratorSettings, sink: string): Promise<void>; update(settings: GeneratorSettings): void; stop(immediate?: boolean): Promise<void> }
export class CrosstalkRunner {
  state: CrosstalkState = { ...idleCrosstalk, rows: [] };
  private settings = defaultCrosstalk;
  private frequencies: number[] = [];
  private rate = 0;
  private generation = 0;
  private ready = false;
  private expected: bigint | null = null;
  private lastPacket = 0;
  private stepStarted = 0;
  private skip = 0;
  private used = 0;
  private windows = [new Float32Array(0), new Float32Array(0)];
  private accepted: CrosstalkBlock[] = [];
  private blockCount = 4;
  private rejection = '';
  constructor(private changed: (state: CrosstalkState) => void, private audio: Audio = new AudioGenerator(), private now = () => performance.now()) {
    audio.onRouteLost = message => this.fail(message);
  }
  private emit(patch: Partial<CrosstalkState>) { this.state = { ...this.state, ...patch }; this.changed(this.state); }
  private tone(muted = false): GeneratorSettings { return { wave: 'sine', frequency: this.state.currentHz ?? this.settings.startHz,
    level: this.settings.levelDbFS, muted, outputChannel: this.state.progress % 2 === 0 ? 'left' : 'right', polarity: this.accepted.length % 2 === 0 ? 1 : -1 }; }
  async start(settings: CrosstalkSettings, sink: string, label: string, rate: number) {
    if (this.state.active) return;
    settings = { ...defaultCrosstalk, ...settings };
    const generation = ++this.generation;
    this.settings = { ...settings }; this.rate = rate; this.ready = false; this.expected = null;
    this.lastPacket = this.stepStarted = this.now();
    this.emit({ ...idleCrosstalk, rows: [], active: true, phase: 'Routing output', startHz: settings.startHz, endHz: settings.endHz,
      label: `${label} · ${settings.levelDbFS} dBFS output · L = ADC ${settings.leftAdc + 1} · ${rate} Hz capture · ${settings.integrationSeconds} s target integration · polarity alternation` });
    try {
      const safe = restoreCrosstalk(settings);
      if (Object.keys(safe).some(key => safe[key as keyof CrosstalkSettings] !== settings[key as keyof CrosstalkSettings]) || settings.startHz > settings.endHz)
        throw new Error('Use a valid increasing frequency range (equal start/end measures a single tone).');
      this.frequencies = settings.startHz === settings.endHz ? [settings.startHz] : logSweepFrequencies(settings.startHz, settings.endHz, settings.points, rate);
      await this.audio.start(this.tone(true), sink);
      if (generation !== this.generation) return;
      if (!this.audio.sampleRate || settings.endHz > Math.min(rate, this.audio.sampleRate) * .45) throw new Error('End frequency must be below 45% of playback and capture rates.');
      this.ready = true; this.lastPacket = this.now();
      this.emit({ total: this.frequencies.length * 2, label: `${this.state.label} · ${this.audio.sampleRate} Hz playback` });
      this.next();
    } catch (error) { if (generation === this.generation) this.fail(error instanceof Error ? error.message : 'Measurement could not start'); }
  }
  private next() {
    const frequency = this.frequencies[Math.floor(this.state.progress / 2)];
    const length = crosstalkWindowSize(frequency, this.rate, this.settings.integrationSeconds);
    this.windows = [new Float32Array(length), new Float32Array(length)];
    this.blockCount = Math.max(4, 2 * Math.ceil(this.settings.integrationSeconds * this.rate / length / 2));
    this.used = 0; this.accepted = []; this.rejection = ''; this.skip = Math.ceil(this.rate * .35); this.stepStarted = this.now();
    this.emit({ currentHz: frequency, direction: this.state.progress % 2 === 0 ? 'L → R' : 'R → L', phase: 'Settling' });
    this.audio.update(this.tone());
  }
  feed(packet: SamplePacket) {
    if (!this.state.active) return;
    this.lastPacket = this.now();
    if (packet.discontinuity || packet.sampleRate !== this.rate || (this.expected !== null && packet.firstSampleIndex !== this.expected)) { this.fail('Capture discontinuity or rate change. Run again after reconnecting.'); return; }
    this.expected = packet.firstSampleIndex + BigInt(packet.frameCount);
    if (packet.channels !== 2 || packet.samples.length !== 2 || packet.samples.some(samples => samples.length !== packet.frameCount)) { this.fail('Two synchronized ADC channels are required.'); return; }
    if (!this.ready) return;
    if (packet.samples.some(samples => samples.some(x => !Number.isFinite(x) || Math.abs(x) >= .9999))) { this.fail('ADC clipping detected. Reduce the output level.'); return; }
    let cursor = Math.min(this.skip, packet.frameCount); this.skip -= cursor;
    if (this.skip) return;
    while (cursor < packet.frameCount) {
      const count = Math.min(packet.frameCount - cursor, this.windows[0].length - this.used);
      this.windows.forEach((buffer, i) => buffer.set(packet.samples[i].subarray(cursor, cursor + count), this.used));
      this.used += count; cursor += count;
      if (this.used !== this.windows[0].length) continue;
      this.used = 0;
      const main = this.state.progress % 2 === 0 ? this.settings.leftAdc : 1 - this.settings.leftAdc;
      let block: CrosstalkBlock;
      try { block = measureCrosstalkBlock(this.windows[main], this.windows[1 - main], this.rate, this.state.currentHz!); }
      catch (error) {
        this.accepted = []; this.rejection = error instanceof Error ? error.message : 'Unstable tone';
        this.skip = Math.ceil(this.rate * .35); this.audio.update(this.tone()); return;
      }
      if(this.accepted.length && Math.abs(20*Math.log10(block.drivenAmplitude/this.accepted[0].drivenAmplitude))>.4) {
        this.accepted=[];this.rejection='Driven level is still changing';
        this.skip=Math.ceil(this.rate*.35);this.audio.update(this.tone());return;
      }
      this.accepted.push(block); this.emit({ phase: `Integrating ${this.accepted.length}/${this.blockCount}` });
      if (this.accepted.length < this.blockCount) {
        // Vary the dwell to avoid locking unrelated nearby interference to a
        // periodic polarity-switch cadence. Minimum 200 ms is settling only.
        this.skip = Math.ceil(this.rate * (.2 + [0,.071,.023,.113,.047,.089][this.accepted.length % 6]));
        this.audio.update(this.tone()); return;
      }
      const row: CrosstalkRow = { ...summarizeCrosstalk(this.accepted,this.state.currentHz!), direction: this.state.direction as CrosstalkRow['direction'] };
      this.emit({ rows: [...this.state.rows, row], progress: this.state.progress + 1 });
      if (this.state.progress === this.state.total) this.finish('Complete', ''); else this.next();
      return;
    }
  }
  watch() {
    if (!this.state.active) return;
    if (this.now() - this.lastPacket > 1500) this.fail('Live capture stopped. Check the CDC connection.');
    else if (this.now() - this.stepStarted > Math.max(15000, this.settings.integrationSeconds * 2000 + 8000)) this.fail(`No stable driven-channel tone: ${this.rejection || 'check stereo wiring and ADC mapping'}`);
  }
  private finish(phase: string, error: string) { this.generation++; this.ready = false; void this.audio.stop(true).catch(() => {}); this.emit({ active: false, phase, error }); }
  fail(message: string) { if (this.state.active) this.finish('Failed', message); }
  cancel() { if (this.state.active) this.finish('Cancelled', 'Stopped; partial results retained.'); }
  dispose() { this.changed = () => {}; this.cancel(); }
}
