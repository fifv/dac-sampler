/** Small, browser-only measurement primitives. All levels are digital dBFS. */
export const DB_FLOOR = -160;

export function amplitudeDb(value: number): number {
  return value > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(value)) : DB_FLOOR;
}

export interface Analysis {
  spectrumDb: Float32Array;
  frequencies: Float32Array;
  rms: number;
  peak: number;
  rmsDb: number;
  peakDb: number;
  dominantFrequency: number | null;
  clippedSamples: number;
  fftSize: number;
}

/**
 * Periodic Hann window; coherent-gain normalized one-sided amplitude spectrum.
 * Bin 0 displays the sample mean. Other bins use mean-removed samples so a DC
 * offset does not leak into the lowest AC bins. RMS includes DC, without window.
 * A full-scale coherent sine has a 0 dBFS spectral peak and -3.01 dBFS RMS.
 * The dominant AC tone is a windowed FFT estimate, not a calibrated frequency.
 */
export function analyze(samples: Float32Array, sampleRate: number): Analysis {
  const n = samples.length;
  if (n < 128 || n > 65536 || (n & (n - 1)) !== 0) {
    throw new RangeError('FFT sample count must be a power of two from 128 to 65536');
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Invalid sample rate');
  let sum = 0;
  let squareSum = 0;
  let peak = 0;
  let clippedSamples = 0;
  for (const value of samples) {
    if (!Number.isFinite(value)) throw new RangeError('Samples must be finite');
    sum += value;
    squareSum += value * value;
    peak = Math.max(peak, Math.abs(value));
    if (Math.abs(value) >= 1 - 1 / 8388608) clippedSamples++;
  }
  const mean = sum / n;
  const real = new Float64Array(n);
  const imaginary = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    real[i] = (samples[i]! - mean) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
  }
  fft(real, imaginary);
  const bins = n / 2 + 1;
  const spectrumDb = new Float32Array(bins);
  const frequencies = new Float32Array(bins);
  spectrumDb[0] = amplitudeDb(Math.abs(mean));
  let strongestBin = 0;
  let strongestAmplitude = 0;
  for (let bin = 1; bin < bins; bin++) {
    const scale = bin === n / 2 ? 2 / n : 4 / n;
    const magnitude = Math.hypot(real[bin]!, imaginary[bin]!);
    const amplitude = magnitude * scale;
    spectrumDb[bin] = amplitudeDb(amplitude);
    frequencies[bin] = bin * sampleRate / n;
    // Use equal weighting for peak location. Displaying a one-sided spectrum
    // doubles interior bins, which would otherwise bias a Nyquist tone's peak
    // toward the adjacent Hann side bin.
    const toneMagnitude = magnitude * 4 / n;
    if (toneMagnitude > strongestAmplitude) {
      strongestAmplitude = toneMagnitude;
      strongestBin = bin;
    }
  }
  let dominantFrequency: number | null = null;
  if (strongestAmplitude > 1e-6) {
    let fraction = 0;
    if (strongestBin > 1 && strongestBin < n / 2) {
      const left = spectrumDb[strongestBin - 1]!;
      const center = spectrumDb[strongestBin]!;
      const right = spectrumDb[strongestBin + 1]!;
      const denominator = left - 2 * center + right;
      if (Math.abs(denominator) > 1e-12) {
        fraction = Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / denominator));
      }
    }
    dominantFrequency = (strongestBin + fraction) * sampleRate / n;
  }
  const rms = Math.sqrt(squareSum / n);
  return { spectrumDb, frequencies, rms, peak, rmsDb: amplitudeDb(rms),
    peakDb: amplitudeDb(peak), dominantFrequency, clippedSamples, fftSize: n };
}

export function fft(real: Float64Array, imaginary: Float64Array): void {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j]!, real[i]!];
      [imaginary[i], imaginary[j]] = [imaginary[j]!, imaginary[i]!];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = -2 * Math.PI / size;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let weightReal = 1;
      let weightImaginary = 0;
      for (let j = 0; j < size / 2; j++) {
        const even = start + j;
        const odd = even + size / 2;
        const oddReal = real[odd]! * weightReal - imaginary[odd]! * weightImaginary;
        const oddImaginary = real[odd]! * weightImaginary + imaginary[odd]! * weightReal;
        real[odd] = real[even]! - oddReal;
        imaginary[odd] = imaginary[even]! - oddImaginary;
        real[even] = real[even]! + oddReal;
        imaginary[even] = imaginary[even]! + oddImaginary;
        const nextReal = weightReal * stepReal - weightImaginary * stepImaginary;
        weightImaginary = weightReal * stepImaginary + weightImaginary * stepReal;
        weightReal = nextReal;
      }
    }
  }
}

/** Fixed-capacity rolling samples. latest() returns a copy in chronological order. */
export class SampleRing {
  private readonly values: Float32Array;
  private next = 0;
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1048576) {
      throw new RangeError('Sample ring capacity must be 1..1048576');
    }
    this.values = new Float32Array(capacity);
  }

  get length(): number { return this.count; }
  clear(): void { this.next = 0; this.count = 0; }

  push(samples: Float32Array): void {
    // Only the final capacity samples can survive a very large input block.
    const useful = samples.subarray(Math.max(0, samples.length - this.values.length));
    const first = Math.min(useful.length, this.values.length - this.next);
    this.values.set(useful.subarray(0, first), this.next);
    this.values.set(useful.subarray(first), 0);
    this.next = (this.next + useful.length) % this.values.length;
    this.count = Math.min(this.values.length, this.count + useful.length);
  }

  latest(count: number): Float32Array {
    if (!Number.isInteger(count) || count < 0) throw new RangeError('Sample count must be nonnegative');
    const length = Math.min(count, this.count);
    const result = new Float32Array(length);
    const start = (this.next - length + this.values.length) % this.values.length;
    const first = Math.min(length, this.values.length - start);
    result.set(this.values.subarray(start, start + first));
    result.set(this.values.subarray(0, length - first), first);
    return result;
  }
}
