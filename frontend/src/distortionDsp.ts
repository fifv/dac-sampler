import { measureTone } from './responseDsp';

export interface HarmonicReading {
  order: number; frequencyHz: number; levelDbFS: number; relativeDb: number;
  floorDb: number; resolved: boolean;
}
export interface DistortionResult {
  frequencyHz: number; fundamentalDbFS: number; harmonics: HarmonicReading[];
  thdPercent: number; thdDb: number; floorDb: number; resolved: boolean;
  seconds: number; blocks: number; bandwidthHz: number;
}
export interface DistortionBlock {
  frequencyHz: number; fundamental: number; amplitudes: number[]; floors: number[];
  seconds: number; bandwidthHz: number;
}
const db = (x: number) => 20 * Math.log10(Math.max(1e-15, x));

/** Hann-weighted sine/cosine/DC fit. Coefficients also permit subtraction before
 * probing tiny harmonics; an FFT-bin magnitude would include fundamental leakage. */
function fit(x: Float64Array, weights: Float64Array, rate: number, hz: number) {
  const angle = 2 * Math.PI * hz / rate, dc = Math.cos(angle), ds = Math.sin(angle);
  let c = 1, s = 0, w = 0, xc = 0, xs = 0, xx = 0, sum = 0, cc = 0, ss = 0, cs = 0, wc = 0, ws = 0;
  for (let i = 0; i < x.length; i++) {
    const wi = weights[i], v = x[i];
    w += wi; sum += wi * v; xx += wi * v * v; xc += wi * v * c; xs += wi * v * s;
    cc += wi * c * c; ss += wi * s * s; cs += wi * c * s; wc += wi * c; ws += wi * s;
    const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
  }
  cc -= wc * wc / w; ss -= ws * ws / w; cs -= wc * ws / w;
  xc -= sum * wc / w; xs -= sum * ws / w;
  const det = cc * ss - cs * cs;
  const real = (xc * ss - xs * cs) / det, imag = (xs * cc - xc * cs) / det;
  return { real, imag, mean: (sum - real * wc - imag * ws) / w,
    amplitude: Math.hypot(real, imag), cost: Math.max(0, xx - sum * sum / w - real * xc - imag * xs) };
}
function subtract(x: Float64Array, rate: number, hz: number, real: number, imag: number, mean = 0) {
  const angle = 2 * Math.PI * hz / rate, dc = Math.cos(angle), ds = Math.sin(angle);
  let c = 1, s = 0;
  for (let i = 0; i < x.length; i++) {
    x[i] -= real * c + imag * s + mean;
    const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
  }
}

export function measureDistortionBlock(samples: Float32Array, rate: number, expectedHz: number): DistortionBlock {
  if (samples.length !== 65536 || samples.some(x => !Number.isFinite(x) || Math.abs(x) >= .9999))
    throw new Error('A finite, unclipped 65536-sample capture is required.');
  const tone = measureTone(samples, rate, expectedHz);
  if (!tone.valid) throw new Error(tone.reason.replace('sweep frequency', 'test frequency'));
  const x = Float64Array.from(samples), weights = Float64Array.from(samples, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (samples.length - 1)));
  const bin = rate / samples.length;
  // Refine against a Hann window so other harmonics have negligible influence
  // on the estimated fundamental frequency even for non-integer cycle counts.
  let lo = tone.frequencyHz - bin * .1, hi = tone.frequencyHz + bin * .1;
  const g = (Math.sqrt(5) - 1) / 2;
  let a = hi - g * (hi - lo), b = lo + g * (hi - lo);
  let fa = fit(x, weights, rate, a).cost, fb = fit(x, weights, rate, b).cost;
  for (let i = 0; i < 26; i++) {
    if (fa < fb) { hi = b; b = a; fb = fa; a = hi - g * (hi - lo); fa = fit(x, weights, rate, a).cost; }
    else { lo = a; a = b; fa = fb; b = lo + g * (hi - lo); fb = fit(x, weights, rate, b).cost; }
  }
  const hz = (lo + hi) / 2, bandwidthHz = Math.min(20000, rate * .45);
  const maxOrder = Math.min(10, Math.floor(bandwidthHz / hz));
  if (maxOrder < 2) throw new Error('No harmonic fits within the capture bandwidth. Lower the tone frequency.');
  const main = fit(x, weights, rate, hz);
  subtract(x, rate, hz, main.real, main.imag, main.mean);
  const amplitudes: number[] = [];
  for (let order = 2; order <= maxOrder; order++) {
    const harmonic = fit(x, weights, rate, hz * order);
    amplitudes.push(harmonic.amplitude);
    subtract(x, rate, hz * order, harmonic.real, harmonic.imag);
  }
  const floors = amplitudes.map((_, index) => {
    const center = hz * (index + 2);
    const nearby = [-8, -6, -4, 4, 6, 8].map(offset => center + offset * bin)
      .filter(f => f > 0 && f < rate / 2);
    const power = nearby.reduce((sum, f) => sum + fit(x, weights, rate, f).amplitude ** 2, 0) / nearby.length;
    // Conservative local spectral threshold, not a calibrated confidence bound.
    // No sqrt(block count) reduction: averaging powers retains the noise bias.
    return Math.max(1e-10, 6 * Math.sqrt(power));
  });
  return { frequencyHz: hz, fundamental: main.amplitude, amplitudes, floors, seconds: samples.length / rate, bandwidthHz };
}

export function summarizeDistortion(blocks: readonly DistortionBlock[]): DistortionResult {
  if (!blocks.length) throw new Error('No distortion captures.');
  const rms = (values: number[]) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
  const frequencyHz = blocks.reduce((sum, b) => sum + b.frequencyHz, 0) / blocks.length;
  const fundamental = rms(blocks.map(b => b.fundamental));
  const count = Math.min(...blocks.map(b => b.amplitudes.length));
  const amplitudes = Array.from({ length: count }, (_, i) => rms(blocks.map(b => b.amplitudes[i])));
  const floors = Array.from({ length: count }, (_, i) => rms(blocks.map(b => b.floors[i])));
  const ratio = Math.hypot(...amplitudes) / fundamental, floor = Math.hypot(...floors) / fundamental;
  return { frequencyHz, fundamentalDbFS: db(fundamental),
    harmonics: amplitudes.map((amplitude, i) => ({ order: i + 2, frequencyHz: frequencyHz * (i + 2),
      levelDbFS: db(amplitude), relativeDb: db(amplitude / fundamental), floorDb: db(floors[i] / fundamental), resolved: amplitude > floors[i] })),
    thdPercent: ratio * 100, thdDb: db(ratio), floorDb: db(floor), resolved: ratio > floor,
    seconds: blocks.reduce((sum, b) => sum + b.seconds, 0), blocks: blocks.length, bandwidthHz: blocks[0].bandwidthHz };
}
