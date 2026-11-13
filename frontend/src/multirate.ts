import { analyze, SampleRing } from './dsp';
import type { Analysis } from './dsp';

export const DEFAULT_DECIMATIONS = 3;
export const MAX_DECIMATIONS = 5;
export function restoreDecimations(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMATIONS
    ? value : DEFAULT_DECIMATIONS;
}

// 63-tap Blackman-windowed half-band FIR. Retain only frequencies below
// 0.2 * the input rate, below the filter's transition band.
// Skip the exact half-band zeros; normalize DC gain, not each FFT's peak.
const TAPS = 63;
const coefficients = Float64Array.from({ length: TAPS }, (_, i) => {
  const d = i - (TAPS - 1) / 2;
  const sinc = d === 0 ? 0.5 : d % 2 === 0 ? 0 : Math.sin(Math.PI * d / 2) / (Math.PI * d);
  return sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (TAPS - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (TAPS - 1)));
});
const gain = coefficients.reduce((sum, value) => sum + value, 0);
const taps = Array.from(coefficients, (value, index) => ({ index, value: value / gain })).filter(tap => tap.value !== 0);

/** Stateful filter before every /2 step, with no zero-padded startup samples. */
class HalfBand {
  private history = new Float32Array(TAPS);
  private next = 0;
  private filled = 0;
  private phase = 0;
  push(input: Float32Array): Float32Array {
    const output = new Float32Array(Math.ceil(input.length / 2));
    let count = 0;
    for (const value of input) {
      this.history[this.next] = value;
      this.next = (this.next + 1) % TAPS;
      this.filled = Math.min(TAPS, this.filled + 1);
      this.phase ^= 1;
      if (this.phase || this.filled < TAPS) continue;
      let filtered = 0;
      for (const tap of taps) {
        const index = this.next - 1 - tap.index;
        filtered += tap.value * this.history[index < 0 ? index + TAPS : index];
      }
      output[count++] = filtered;
    }
    return output.subarray(0, count);
  }
}

export interface SpectrumSnapshot {
  /** Raw waveform history; may be longer than the independent FFT window. */
  samples: Float32Array;
  analysis: Analysis;
  sampleRate: number;
  effectiveDecimations: number;
  bassBinHz: number;
  bassWindowSeconds: number;
}

export const WAVEFORM_WINDOWS_MS = [2, 5, 10, 20, 50, 100, 200, 500, 1000] as const;
export const MAX_WAVEFORM_MS = WAVEFORM_WINDOWS_MS[WAVEFORM_WINDOWS_MS.length - 1];
const RAW_HISTORY_CAPACITY = 524288; // Full second even at 384 kHz loopback.

/** Bounded rolling histories at Fs, Fs/2, Fs/4, ...; independent of packet size. */
export class SpectrumStream {
  private rings: SampleRing[] = [];
  private filters: HalfBand[] = [];
  private stages = -1;

  constructor(decimations = DEFAULT_DECIMATIONS) { this.configure(decimations); }
  configure(decimations: number): void {
    if (!Number.isInteger(decimations) || decimations < 0 || decimations > MAX_DECIMATIONS)
      throw new RangeError('Decimations must be 0–5');
    if (this.stages === decimations) return;
    this.stages = decimations;
    this.clear();
  }
  clear(): void {
    this.rings = Array.from({ length: this.stages + 1 }, (_, stage) => new SampleRing(stage === 0 ? RAW_HISTORY_CAPACITY : 16384));
    this.filters = Array.from({ length: this.stages }, () => new HalfBand());
  }
  push(samples: Float32Array): void {
    this.rings[0].push(samples);
    let filtered = samples;
    for (let stage = 0; stage < this.stages; stage++) {
      filtered = this.filters[stage].push(filtered);
      this.rings[stage + 1].push(filtered);
    }
  }
  /** Raw history only: no FFT, windowing, or spectrum allocations. */
  waveform(sampleRate: number) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > 384000)
      throw new RangeError('Invalid waveform sample rate');
    if (this.rings[0].length < 2) return null;
    return { samples: this.rings[0].latest(Math.ceil(MAX_WAVEFORM_MS * sampleRate / 1000)), sampleRate };
  }
  snapshot(fftSize: number, sampleRate: number, waveformMs = 0): SpectrumSnapshot | null {
    if (!Number.isInteger(fftSize) || fftSize < 128 || fftSize > 16384 || (fftSize & (fftSize - 1)) !== 0)
      throw new RangeError('Spectrum FFT size must be a power of two from 128 to 16384');
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Invalid sample rate');
    if (!Number.isFinite(waveformMs) || waveformMs < 0 || waveformMs > MAX_WAVEFORM_MS)
      throw new RangeError('Waveform history must be 0–1000 ms');
    const count = Math.max(fftSize, Math.ceil(waveformMs * sampleRate / 1000));
    if (count > RAW_HISTORY_CAPACITY) throw new RangeError('Waveform history exceeds capture capacity');
    if (this.rings[0].length < count) return null;
    const samples = this.rings[0].latest(count);
    const analysis = analyze(samples.subarray(samples.length - fftSize), sampleRate);
    const bands = [analysis];
    for (let stage = 1; stage <= this.stages && this.rings[stage].length >= fftSize; stage++)
      bands.push(analyze(this.rings[stage].latest(fftSize), sampleRate / 2 ** stage));
    const effectiveDecimations = bands.length - 1;
    if (effectiveDecimations) {
      const frequencies: number[] = [], levels: number[] = [];
      let strongest = -120, dominant: number | null = null;
      // Disjoint frequency ranges retain the finest ready band. Higher bands
      // stay available while longer bass windows fill. Frequencies are explicit
      // because the stitched spectrum no longer has uniform bin spacing.
      for (let stage = effectiveDecimations; stage >= 0; stage--) {
        const band = bands[stage], rate = sampleRate / 2 ** stage;
        const lower = stage === effectiveDecimations ? 0 : rate * 0.2;
        const upper = stage === 0 ? Infinity : rate * 0.4;
        for (let bin = 0; bin < band.frequencies.length; bin++) {
          const f = band.frequencies[bin], level = band.spectrumDb[bin];
          if (f < lower || f >= upper) continue;
          frequencies.push(f); levels.push(level);
          if (bin > 0 && level > strongest) {
            strongest = level;
            let fraction = 0;
            if (bin > 1 && bin < band.spectrumDb.length - 1) {
              const left = band.spectrumDb[bin - 1], right = band.spectrumDb[bin + 1];
              const denominator = left - 2 * level + right;
              if (Math.abs(denominator) > 1e-12)
                fraction = Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / denominator));
            }
            dominant = (bin + fraction) * rate / fftSize;
          }
        }
      }
      analysis.frequencies = Float32Array.from(frequencies);
      analysis.spectrumDb = Float32Array.from(levels);
      analysis.dominantFrequency = dominant;
    }
    return { samples, analysis, sampleRate, effectiveDecimations,
      bassBinHz: sampleRate / (fftSize * 2 ** effectiveDecimations),
      bassWindowSeconds: fftSize * 2 ** effectiveDecimations / sampleRate };
  }
}
