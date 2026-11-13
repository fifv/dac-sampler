import { amplitudeDb, analyze } from './dsp';

export const RESPONSE_REFERENCE_HZ = 1000;
export const MIN_TONE_SNR_DB = 12;
export const MAX_CLOCK_DIFFERENCE = 0.005;

export interface ToneMeasurement {
  valid: boolean;
  reason: string;
  /** Actual tone frequency relative to the capture sample clock. */
  frequencyHz: number;
  /** Fitted fundamental peak amplitude, not total RMS, in digital dBFS. */
  levelDbFS: number;
  rmsDbFS: number;
  peakDbFS: number;
  clippedSamples: number;
  /** Fraction of mean-removed signal power explained by the fitted sinusoid. */
  purity: number;
  /** Fundamental/residual ratio; residual includes noise AND distortion. */
  snrDb: number;
}

export interface ResponsePoint {
  /** Requested sweep frequency; measured clock-relative frequency is separate. */
  frequencyHz: number;
  levelDbFS: number;
}

function validateFrequency(frequency: number, sampleRate: number): void {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 ||
      !Number.isFinite(frequency) || frequency < 20 || frequency > sampleRate * 0.45) {
    throw new RangeError('Frequency must be at least 20 Hz and at most 45% of the sample rate');
  }
}

/** Sorted logarithmic points, including the exact 1 kHz normalization reference. */
export function logSweepFrequencies(startHz = 20, endHz = 20000, points = 31, sampleRate = 48000): number[] {
  validateFrequency(startHz, sampleRate);
  validateFrequency(endHz, sampleRate);
  if (startHz >= endHz || !Number.isInteger(points) || points < 3 || points > 121) {
    throw new RangeError('Use an increasing range and 3–121 sweep points');
  }
  const frequencies = Array.from({ length: points }, (_, i) =>
    i === 0 ? startHz : i === points - 1 ? endHz : startHz * (endHz / startHz) ** (i / (points - 1)));
  if (startHz <= RESPONSE_REFERENCE_HZ && endHz >= RESPONSE_REFERENCE_HZ) {
    // Avoid a near-duplicate point when the logarithmic grid already hits 1 kHz.
    const existing = frequencies.findIndex(frequency => Math.abs(frequency - RESPONSE_REFERENCE_HZ) < 1e-6);
    if (existing >= 0) frequencies[existing] = RESPONSE_REFERENCE_HZ;
    else frequencies.push(RESPONSE_REFERENCE_HZ);
  }
  return frequencies.sort((a, b) => a - b);
}

/** At least eight cycles and 4096 samples; no zero-padding masquerading as data. */
export function windowSizeForFrequency(frequencyHz: number, sampleRate: number): number {
  validateFrequency(frequencyHz, sampleRate);
  const count = 2 ** Math.ceil(Math.log2(Math.max(4096, 8 * sampleRate / frequencyHz)));
  if (count > 65536) throw new RangeError('Eight captured tone cycles exceed the prototype window limit');
  return count;
}

interface Fit { amplitude: number; signalPower: number; residualPower: number }

/** Least squares for sine + cosine + DC. Recurrence avoids per-sample trig calls. */
export function fitTone(samples: Float32Array, sampleRate: number, frequencyHz: number): Fit {
  const angle = 2 * Math.PI * frequencyHz / sampleRate;
  const stepC = Math.cos(angle), stepS = Math.sin(angle), n = samples.length;
  let c = 1, s = 0, sumC = 0, sumS = 0, sumCC = 0, sumSS = 0, sumCS = 0;
  let sumX = 0, sumXX = 0, sumXC = 0, sumXS = 0;
  for (let i = 0; i < n; ++i) {
    const x = samples[i];
    sumC += c; sumS += s; sumCC += c * c; sumSS += s * s; sumCS += c * s;
    sumX += x; sumXX += x * x; sumXC += x * c; sumXS += x * s;
    const nextC = c * stepC - s * stepS;
    s = s * stepC + c * stepS;
    c = nextC;
  }
  const cc = sumCC - sumC * sumC / n, ss = sumSS - sumS * sumS / n;
  const cs = sumCS - sumC * sumS / n;
  const xc = sumXC - sumX * sumC / n, xs = sumXS - sumX * sumS / n;
  const determinant = cc * ss - cs * cs;
  if (determinant <= 0) return { amplitude: 0, signalPower: 0, residualPower: 0 };
  const a = (xc * ss - xs * cs) / determinant;
  const b = (xs * cc - xc * cs) / determinant;
  const totalPower = Math.max(0, (sumXX - sumX * sumX / n) / n);
  const signalPower = Math.max(0, (a * xc + b * xs) / n);
  return { amplitude: Math.hypot(a, b), signalPower,
    residualPower: Math.max(0, totalPower - signalPower) };
}

/**
 * Match the tone in captured samples, independently of USB delivery timing.
 * FFT selects the observed peak; a bounded frequency fit removes noncoherent
 * window/scalloping bias and tolerates independent DAC/ADC clocks. This is
 * magnitude-only estimation; no phase, voltage, or calibrated SNR is implied.
 */
export function measureTone(samples: Float32Array, sampleRate: number, expectedHz: number): ToneMeasurement {
  const needed = windowSizeForFrequency(expectedHz, sampleRate);
  if (samples.length < needed || samples.length > 65536 || (samples.length & (samples.length - 1)) !== 0) {
    throw new RangeError(`Tone measurement requires a power-of-two window of at least ${needed} captured samples`);
  }
  const spectrum = analyze(samples, sampleRate);
  const result: ToneMeasurement = { valid: false, reason: '', frequencyHz: spectrum.dominantFrequency ?? 0,
    levelDbFS: -160, rmsDbFS: spectrum.rmsDb, peakDbFS: spectrum.peakDb,
    clippedSamples: spectrum.clippedSamples, purity: 0, snrDb: -160 };
  if (spectrum.clippedSamples) return { ...result, reason: 'Capture clipped' };
  if (spectrum.dominantFrequency === null) return { ...result, reason: 'No measurable tone' };
  const binHz = sampleRate / samples.length;
  // FFT's interpolated frequency may have ~0.02-bin bias. Allow that only for
  // the initial candidate; apply the clock tolerance after accurate refinement.
  if (Math.abs(spectrum.dominantFrequency - expectedHz) > expectedHz * MAX_CLOCK_DIFFERENCE + binHz * 0.1) {
    return { ...result, reason: 'Captured tone does not match the sweep frequency' };
  }
  let low = Math.max(1, spectrum.dominantFrequency - binHz * 0.6);
  let high = Math.min(sampleRate / 2 - 1, spectrum.dominantFrequency + binHz * 0.6);
  const ratio = (Math.sqrt(5) - 1) / 2;
  let left = high - ratio * (high - low), right = low + ratio * (high - low);
  let leftFit = fitTone(samples, sampleRate, left), rightFit = fitTone(samples, sampleRate, right);
  for (let iteration = 0; iteration < 25; ++iteration) {
    if (leftFit.residualPower < rightFit.residualPower) {
      high = right; right = left; rightFit = leftFit;
      left = high - ratio * (high - low); leftFit = fitTone(samples, sampleRate, left);
    } else {
      low = left; left = right; leftFit = rightFit;
      right = low + ratio * (high - low); rightFit = fitTone(samples, sampleRate, right);
    }
  }
  result.frequencyHz = (low + high) / 2;
  const fit = fitTone(samples, sampleRate, result.frequencyHz);
  result.levelDbFS = amplitudeDb(fit.amplitude);
  result.purity = fit.signalPower / Math.max(1e-30, fit.signalPower + fit.residualPower);
  result.snrDb = Math.max(-160, Math.min(160, 10 * Math.log10(Math.max(1e-30, fit.signalPower) / Math.max(1e-30, fit.residualPower))));
  if (Math.abs(result.frequencyHz - expectedHz) > expectedHz * MAX_CLOCK_DIFFERENCE) result.reason = 'Captured tone does not match the sweep frequency';
  else if (result.levelDbFS < -100) result.reason = 'Captured tone is too weak';
  else if (result.snrDb < MIN_TONE_SNR_DB) result.reason = 'Tone is not sufficiently above noise/distortion';
  else result.valid = true;
  return result;
}

/** Preserve point metadata; normalize measured amplitudes to the exact reference. */
export function normalizeResponse<T extends ResponsePoint>(points: readonly T[], referenceHz = RESPONSE_REFERENCE_HZ): Array<T & { responseDb: number | null }> {
  const reference = points.find(point => Math.abs(point.frequencyHz - referenceHz) < 1e-6);
  if (reference && !Number.isFinite(reference.levelDbFS)) throw new Error('A valid measured reference point is required');
  return points.map(point => {
    if (!Number.isFinite(point.levelDbFS)) throw new Error('Cannot normalize an invalid measured level');
    return { ...point, responseDb: reference ? point.levelDbFS - reference.levelDbFS : null };
  });
}
