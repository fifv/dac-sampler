import { fft } from './dsp';

export type NoiseColor = 'white' | 'pink';
export interface NoiseSettings {
  noiseColor: NoiseColor;
  noiseLowHz: number;
  noiseHighHz: number;
}
export function restoreNoise(value: { noiseColor?: unknown; noiseLowHz?: unknown; noiseHighHz?: unknown }): NoiseSettings {
  const frequency = (v: unknown, fallback: number) => typeof v === 'number' && Number.isFinite(v)
    ? Math.max(20, Math.min(20000, Math.round(v))) : fallback;
  const low = frequency(value.noiseLowHz, 20), high = frequency(value.noiseHighHz, 20000);
  return { noiseColor: value.noiseColor === 'pink' ? 'pink' : 'white',
    noiseLowHz: low < high ? low : 20, noiseHighHz: low < high ? high : 20000 };
}

/** Periodic random-phase noise. White has equal power per Hz; pink has 1/f
 * power. Constructing conjugate FFT bins gives a seamless loop with no DC and
 * no bins outside the chosen band. Normalize sample peak, not RMS. */
export function noiseSamples(sampleRate: number, settings: NoiseSettings, random = Math.random): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000)
    throw new RangeError('Unsupported noise sample rate');
  const { noiseColor, noiseLowHz, noiseHighHz } = restoreNoise(settings);
  const n = 2 ** Math.ceil(Math.log2(sampleRate * 2));
  const real = new Float64Array(n), imaginary = new Float64Array(n);
  const first = Math.max(1, Math.ceil(noiseLowHz * n / sampleRate));
  const last = Math.min(n / 2 - 1, Math.floor(noiseHighHz * n / sampleRate));
  if (first > last) throw new RangeError('Noise range is above the playback Nyquist frequency');
  for (let bin = first; bin <= last; bin++) {
    const hz = bin * sampleRate / n;
    const amplitude = noiseColor === 'pink' ? 1 / Math.sqrt(hz) : 1;
    const phase = 2 * Math.PI * random();
    real[bin] = real[n - bin] = amplitude * Math.cos(phase);
    imaginary[bin] = -amplitude * Math.sin(phase);
    imaginary[n - bin] = -imaginary[bin];
  }
  // FFT of the conjugate spectrum is the real inverse, apart from scale.
  // Peak normalization below also supplies the inverse's 1/N scale.
  fft(real, imaginary);
  let peak = 0;
  for (const value of real) peak = Math.max(peak, Math.abs(value));
  return Float32Array.from(real, value => value / peak);
}
