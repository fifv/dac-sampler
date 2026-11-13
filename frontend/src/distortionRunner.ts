import { AudioGenerator } from './audio';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';
import { measureDistortionBlock, summarizeDistortion } from './distortionDsp';
import type { DistortionBlock, DistortionResult } from './distortionDsp';

export interface DistortionSettings { frequencyHz: number; levelDbFS: number; channel: number; outputChannel: 'left' | 'right'; blocks: number }
export const defaultDistortion: DistortionSettings = { frequencyHz: 1000, levelDbFS: -14, channel: 0, outputChannel: 'left', blocks: 4 };
export function restoreDistortion(value?: Partial<DistortionSettings>): DistortionSettings {
  const clamp = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
  return { frequencyHz: clamp(value?.frequencyHz, 20, 5000, 1000), levelDbFS: clamp(value?.levelDbFS, -60, -6, -14),
    channel: value?.channel === 1 ? 1 : 0, outputChannel: value?.outputChannel === 'right' ? 'right' : 'left',
    blocks: [2, 4, 8].includes(value?.blocks ?? 0) ? value!.blocks! : 4 };
}
export interface DistortionState { active: boolean; phase: string; error: string; progress: number; total: number; result: DistortionResult | null; label: string }
export const idleDistortion: DistortionState = { active: false, phase: 'Ready', error: '', progress: 0, total: 0, result: null, label: '' };
interface Audio { sampleRate: number | null; onRouteLost: ((message: string) => void) | null;
  start(settings: GeneratorSettings, sink: string): Promise<void>; update(settings: GeneratorSettings): void; stop(immediate?: boolean): Promise<void> }
export class DistortionRunner {
  state: DistortionState = { ...idleDistortion };
  private settings = defaultDistortion;
  private rate = 0;
  private generation = 0;
  private ready = false;
  private expected: bigint | null = null;
  private lastPacket = 0;
  private started = 0;
  private skip = 0;
  private used = 0;
  private window = new Float32Array(65536);
  private blocks: DistortionBlock[] = [];
  private rejection = '';
  constructor(private changed: (state: DistortionState) => void, private audio: Audio = new AudioGenerator(), private now = () => performance.now()) {
    audio.onRouteLost = message => this.fail(message);
  }
  private emit(patch: Partial<DistortionState>) { this.state = { ...this.state, ...patch }; this.changed(this.state); }
  private tone(muted: boolean): GeneratorSettings { return { wave: 'sine', frequency: this.settings.frequencyHz, level: this.settings.levelDbFS, muted, outputChannel: this.settings.outputChannel }; }
  async start(settings: DistortionSettings, sink: string, label: string, rate: number) {
    if (this.state.active) return;
    const generation = ++this.generation;
    this.settings = { ...settings }; this.rate = rate; this.ready = false; this.expected = null;
    this.blocks = []; this.used = 0; this.rejection = ''; this.lastPacket = this.started = this.now();
    this.emit({ ...idleDistortion, active: true, phase: 'Routing output', total: settings.blocks,
      label: `${label} · ${settings.outputChannel} output · ADC ${settings.channel + 1} · ${settings.frequencyHz} Hz · ${settings.levelDbFS} dBFS output · ${rate} Hz capture` });
    try {
      const safe = restoreDistortion(settings);
      if (Object.keys(safe).some(key => safe[key as keyof DistortionSettings] !== settings[key as keyof DistortionSettings]) || !Number.isFinite(rate) || rate < 8000 || rate > 192000)
        throw new Error('Invalid distortion measurement settings or capture rate.');
      await this.audio.start(this.tone(true), sink);
      if (generation !== this.generation) return;
      if (!this.audio.sampleRate || settings.frequencyHz > this.audio.sampleRate * .45 || 2 * settings.frequencyHz > Math.min(20000, rate * .45))
        throw new Error('Lower the tone frequency to capture at least its second harmonic.');
      this.skip = Math.ceil(rate * .5); this.ready = true; this.lastPacket = this.started = this.now();
      this.emit({ phase: 'Settling', label: `${this.state.label} · ${this.audio.sampleRate} Hz playback` });
      this.audio.update(this.tone(false));
    } catch (error) { if (generation === this.generation) this.fail(error instanceof Error ? error.message : 'Measurement could not start.'); }
  }
  feed(packet: SamplePacket) {
    if (!this.state.active) return;
    this.lastPacket = this.now();
    if (packet.discontinuity || packet.sampleRate !== this.rate || (this.expected !== null && packet.firstSampleIndex !== this.expected)) { this.fail('Capture discontinuity or rate change. Run again after reconnecting.'); return; }
    this.expected = packet.firstSampleIndex + BigInt(packet.frameCount);
    const samples = packet.samples[this.settings.channel];
    if (!samples || this.settings.channel >= packet.channels || samples.length !== packet.frameCount) { this.fail('Selected ADC channel is unavailable.'); return; }
    if (!this.ready) return;
    if (samples.some(x => !Number.isFinite(x) || Math.abs(x) >= .9999)) { this.fail('ADC clipping or invalid samples detected. Reduce the output level.'); return; }
    let cursor = Math.min(this.skip, packet.frameCount); this.skip -= cursor;
    if (this.skip) return;
    if (this.state.phase === 'Settling') this.emit({ phase: 'Capturing' });
    while (cursor < packet.frameCount && this.state.active) {
      const count = Math.min(packet.frameCount - cursor, this.window.length - this.used);
      this.window.set(samples.subarray(cursor, cursor + count), this.used); this.used += count; cursor += count;
      if (this.used !== this.window.length) continue;
      this.used = 0;
      try {
        const block = measureDistortionBlock(this.window, this.rate, this.settings.frequencyHz);
        if (this.blocks.length && Math.abs(20 * Math.log10(block.fundamental / this.blocks[0].fundamental)) > .3)
          throw new Error('Fundamental level changed; waiting for stable output.');
        this.blocks.push(block);
        this.emit({ progress: this.blocks.length, error: '' });
        if (this.blocks.length === this.settings.blocks) {
          this.emit({ result: summarizeDistortion(this.blocks) }); this.finish('Complete', '');
        }
      } catch (error) {
        this.rejection = error instanceof Error ? error.message : 'Unstable capture';
        this.blocks = []; this.skip = Math.ceil(this.rate * .3);
        this.emit({ progress: 0, phase: 'Settling', error: this.rejection }); return;
      }
    }
  }
  watch() {
    if (!this.state.active) return;
    if (this.now() - this.lastPacket > 1500) this.fail('Live capture stopped. Check the CDC connection.');
    else if (this.now() - this.started > 10000 + this.settings.blocks * 65536 / this.rate * 2000) this.fail(`No stable measurement: ${this.rejection || 'check the selected output and ADC channel'}`);
  }
  private finish(phase: string, error: string) { this.generation++; this.ready = false; void this.audio.stop(true).catch(() => {}); this.emit({ active: false, phase, error }); }
  fail(message: string) { if (this.state.active) this.finish('Failed', message); }
  cancel() { if (this.state.active) this.finish('Cancelled', 'Measurement stopped.'); }
  dispose() { this.changed = () => {}; this.cancel(); }
}
