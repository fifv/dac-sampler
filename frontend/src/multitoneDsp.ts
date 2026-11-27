import { amplitudeDb } from './dsp';

export interface MultitoneSettings { startHz: number; endHz: number; points: number; levelDbFS: number }
export interface MultitonePlan {
  frequencies: number[];
  phases: number[];
  /** One seamless second, normalized to a combined sample peak of one. */
  waveform: Float32Array;
  playbackRate: number;
  captureRate: number;
  captureFrames: number;
  settleFrames: number;
  /** Peak of each component in the normalized waveform, before output gain. */
  perTonePeak: number;
  peakDbFS: number;
  crestFactorDb: number;
  durationSeconds: number;
}
export interface MultitoneRow {
  frequencyHz: number;
  levelDbFS: number;
  responseDb: number | null;
  qualityDb: number;
  valid: boolean;
  reason: string;
}
export interface MultitoneResult {
  valid: boolean;
  reason: string;
  rows: MultitoneRow[];
  clockPpm: number;
  /** Total fitted AC signal / residual power; not calibrated SNR or THD+N. */
  qualityDb: number;
  peakDbFS: number;
}

const MAX_FRAMES = 524288;
const CLOCK_TOLERANCE = .005;
const MIN_TONE_QUALITY_DB = 15;

function clockAnchors(frequencies: number[]): number[] {
  return frequencies.filter((frequency, i) => {
    const gap = Math.min(i ? frequency - frequencies[i - 1] : Infinity,
      i + 1 < frequencies.length ? frequencies[i + 1] - frequency : Infinity);
    return gap > frequency * .014;
  });
}

/** Integer-Hz frequencies make a one-second buffer loop without a splice. */
export function createMultitonePlan(settings: MultitoneSettings, playbackRate: number, captureRate: number): MultitonePlan {
  const { startHz, endHz, points, levelDbFS } = settings;
  if (![playbackRate, captureRate].every(rate => Number.isInteger(rate) && rate >= 8000 && rate <= 96000))
    throw new RangeError('Multitone supports integer playback/capture rates from 8 to 96 kHz');
  if (![startHz, endHz, levelDbFS].every(Number.isFinite) || startHz < 20 || startHz > 1000 || endHz < 1000 ||
      startHz >= endHz || endHz > 20000 || endHz > .45 * Math.min(playbackRate, captureRate) ||
      !Number.isInteger(points) || points < 5 || points > 101 || levelDbFS < -90 || levelDbFS > -6)
    throw new RangeError('Use 5–101 points, −90 to −6 dBFS, and a 20 Hz–20 kHz range including 1 kHz below 45% of both sample rates');
  const candidates = Array.from({ length: points }, (_, i) => Math.round(startHz * (endHz / startHz) ** (i / (points - 1))));
  // Replace the grid's near-reference tone instead of adding a costly 1–2 Hz
  // pair around 1 kHz. The actual emitted frequency/count is shown by the UI.
  const frequencies = [...new Set([...candidates.filter(f => Math.abs(f - 1000) > 10), 1000])].sort((a, b) => a - b);
  if (frequencies.length < 3 || clockAnchors(frequencies).length < 3)
    throw new RangeError('Multitone range is too narrow/dense for reliable clock matching; widen the range or reduce Points');
  const minGap = Math.min(...frequencies.slice(1).map((f, i) => f - frequencies[i]));
  const minimumFrames = 2 ** Math.ceil(Math.log2(captureRate * Math.max(1, 4 / minGap, 8 / frequencies[0])));
  const captureFrames = minGap <= 2 && minimumFrames < MAX_FRAMES ? minimumFrames * 2 : minimumFrames;
  if (captureFrames > MAX_FRAMES) throw new RangeError('Tone spacing needs too long a capture; reduce Points');
  // Compare deterministic phase sets against a Schroeder-phase candidate.
  // Only the best actual sampled peak is used, never an assumed crest factor.
  let waveform = new Float32Array(playbackRate), phases: number[] = [];
  let bestPeak = Infinity;
  for (let trial = 0; trial < 5; trial++) {
    let seed = 0x51a7 + trial * 997;
    const candidatePhases = frequencies.map((_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return trial === 0 ? -Math.PI * i * (i - 1) / frequencies.length : 2 * Math.PI * seed / 4294967296;
    });
    const candidate = new Float64Array(playbackRate);
    frequencies.forEach((frequency, index) => {
      const angle = 2 * Math.PI * frequency / playbackRate;
      const dc = Math.cos(angle), ds = Math.sin(angle);
      let c = Math.cos(candidatePhases[index]), s = Math.sin(candidatePhases[index]);
      for (let i = 0; i < candidate.length; i++) {
        candidate[i] += s;
        const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
      }
    });
    let peak = 0;
    for (const value of candidate) peak = Math.max(peak, Math.abs(value));
    if (peak < bestPeak) {
      bestPeak = peak; phases = candidatePhases;
      waveform = Float32Array.from(candidate, sample => sample / peak);
    }
  }
  const perTonePeak = 1 / bestPeak;
  const rms = Math.sqrt(frequencies.length / 2) * perTonePeak;
  return { frequencies, phases, waveform, playbackRate, captureRate, captureFrames,
    settleFrames: Math.ceil(captureRate * .35), perTonePeak, peakDbFS: levelDbFS,
    crestFactorDb: -20 * Math.log10(rms), durationSeconds: captureFrames / captureRate };
}

/** Radix-2 FFT with a Hann window; returns coherent-gain-normalized amplitudes. */
function spectrum(samples: Float32Array | Float64Array): Float64Array {
  const n = samples.length, re = new Float64Array(n), im = new Float64Array(n);
  let mean = 0;
  for (const value of samples) mean += value / n;
  for (let i = 0; i < n; i++) re[i] = (samples[i] - mean) * (.5 - .5 * Math.cos(2 * Math.PI * i / n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = -2 * Math.PI / size, dc = Math.cos(angle), ds = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let c = 1, s = 0;
      for (let j = 0; j < size / 2; j++) {
        const a = start + j, b = a + size / 2;
        const r = re[b] * c - im[b] * s, q = re[b] * s + im[b] * c;
        re[b] = re[a] - r; im[b] = im[a] - q; re[a] += r; im[a] += q;
        const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
      }
    }
  }
  return Float64Array.from({ length: n / 2 + 1 }, (_, bin) => bin === 0 ? Math.abs(mean)
    : Math.hypot(re[bin], im[bin]) * (bin === n / 2 ? 2 : 4) / n);
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

/** Hann-weighted tone magnitude, used only for isolated clock anchors. */
function correlation(samples: Float64Array, angle: number): number {
  const dc = Math.cos(angle), ds = Math.sin(angle);
  let c = 1, s = 0, real = 0, imaginary = 0;
  for (const value of samples) {
    real += value * c; imaginary += value * s;
    const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
  }
  return real * real + imaginary * imaginary;
}

function estimateClock(samples: Float32Array, amplitudes: Float64Array, frequencies: number[], rate: number): number | null {
  const n = samples.length, binHz = rate / n;
  let strongest = 0;
  for (const amplitude of amplitudes) strongest = Math.max(strongest, amplitude);
  const anchors = clockAnchors(frequencies).map(frequency => {
    const low = Math.max(2, Math.floor(frequency * (1 - CLOCK_TOLERANCE) / binHz) - 1);
    const high = Math.min(amplitudes.length - 2, Math.ceil(frequency * (1 + CLOCK_TOLERANCE) / binHz) + 1);
    let peak = low;
    for (let bin = low + 1; bin <= high; bin++) if (amplitudes[bin] > amplitudes[peak]) peak = bin;
    return { frequency, bin: peak, amplitude: amplitudes[peak] };
  }).filter(anchor => anchor.amplitude > Math.max(1e-6, strongest / 100))
    .sort((a, b) => b.frequency * b.amplitude - a.frequency * a.amplitude).slice(0, 5);
  if (anchors.length < 3) return null;
  const weighted = Float64Array.from(samples, (x, i) => x * (.5 - .5 * Math.cos(2 * Math.PI * i / n)));
  const estimates = anchors.map(anchor => {
    let low = (anchor.bin - 1) * binHz, high = (anchor.bin + 1) * binHz;
    const golden = (Math.sqrt(5) - 1) / 2;
    let left = high - golden * (high - low), right = low + golden * (high - low);
    let leftScore = correlation(weighted, 2 * Math.PI * left / rate), rightScore = correlation(weighted, 2 * Math.PI * right / rate);
    for (let iteration = 0; iteration < 23; iteration++) {
      if (leftScore > rightScore) {
        high = right; right = left; rightScore = leftScore;
        left = high - golden * (high - low); leftScore = correlation(weighted, 2 * Math.PI * left / rate);
      } else {
        low = left; left = right; leftScore = rightScore;
        right = low + golden * (high - low); rightScore = correlation(weighted, 2 * Math.PI * right / rate);
      }
    }
    return { ratio: (low + high) / (2 * anchor.frequency), weight: (anchor.frequency * anchor.amplitude) ** 2,
      tolerance: binHz * .15 / anchor.frequency };
  });
  const center = median(estimates.map(estimate => estimate.ratio));
  const consistent = estimates.filter(estimate => Math.abs(estimate.ratio - center) < Math.max(estimate.tolerance, .00001));
  if (consistent.length < 3) return null;
  const ratio = consistent.reduce((sum, item) => sum + item.ratio * item.weight, 0) / consistent.reduce((sum, item) => sum + item.weight, 0);
  return Math.abs(ratio - 1) <= CLOCK_TOLERANCE ? ratio : null;
}

function trigSum(angle: number, n: number): [number, number] {
  if (Math.abs(angle) < 1e-14) return [n, 0];
  const factor = Math.sin(n * angle / 2) / Math.sin(angle / 2);
  return [factor * Math.cos((n - 1) * angle / 2), factor * Math.sin((n - 1) * angle / 2)];
}

/** Cholesky solve of the positive-definite mean-removed sinusoidal Gram matrix. */
function solve(matrix: Float64Array, rhs: Float64Array): Float64Array {
  const n = rhs.length, lower = new Float64Array(matrix.length), output = new Float64Array(n);
  for (let row = 0; row < n; row++) for (let column = 0; column <= row; column++) {
    let value = matrix[row * n + column];
    for (let k = 0; k < column; k++) value -= lower[row * n + k] * lower[column * n + k];
    if (row === column) {
      if (value < 1e-8) throw new Error('Multitone fit is ill-conditioned; reduce Points');
      lower[row * n + column] = Math.sqrt(value);
    } else lower[row * n + column] = value / lower[column * n + column];
  }
  for (let row = 0; row < n; row++) {
    let value = rhs[row];
    for (let column = 0; column < row; column++) value -= lower[row * n + column] * output[column];
    output[row] = value / lower[row * n + row];
  }
  for (let row = n - 1; row >= 0; row--) {
    let value = output[row];
    for (let column = row + 1; column < n; column++) value -= lower[column * n + row] * output[column];
    output[row] = value / lower[row * n + row];
  }
  return output;
}

/** Analyze a fixed live capture; generation's waveform buffer may be transferred/detached. */
export function analyzeMultitone(samples: Float32Array, plan: MultitonePlan): MultitoneResult {
  if (samples.length !== plan.captureFrames || samples.length > MAX_FRAMES || (samples.length & (samples.length - 1)))
    throw new RangeError('Multitone capture length does not match the plan');
  const failed = (reason: string, peak = 0): MultitoneResult => ({ valid: false, reason, rows: [], clockPpm: 0, qualityDb: -160, peakDbFS: amplitudeDb(peak) });
  let peak = 0;
  for (const value of samples) {
    if (!Number.isFinite(value)) return failed('Capture contains non-finite samples');
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak >= .9999) return failed('ADC clipping detected. Reduce the combined output level.', peak);
  if (peak < 1e-6) return failed('Capture is silent or too weak', peak);
  const n = samples.length, k = plan.frequencies.length, width = k * 2, rate = plan.captureRate;
  const amplitudes = spectrum(samples);
  const ratio = estimateClock(samples, amplitudes, plan.frequencies, rate);
  if (ratio === null) return failed('Could not match the multitone clock. Check output route, level and cable.', peak);
  const angles = plan.frequencies.map(frequency => 2 * Math.PI * frequency * ratio / rate);
  // Taper the joint least-squares fit to suppress leakage from unmodelled
  // off-frequency signals. Apply the same weights to the data, DC and Gram matrix.
  const binAngle = 2 * Math.PI / n;
  const weightSum = n / 2;
  const weighted = Float64Array.from(samples, (x, i) => x * (.5 - .5 * Math.cos(binAngle * i)));
  let sum = 0;
  for (const x of weighted) sum += x;
  function weightedSum(angle: number): [number, number] {
    const center = trigSum(angle, n), left = trigSum(angle - binAngle, n), right = trigSum(angle + binAngle, n);
    return [.5 * center[0] - .25 * (left[0] + right[0]), .5 * center[1] - .25 * (left[1] + right[1])];
  }
  const means = new Float64Array(width), rhs = new Float64Array(width), gram = new Float64Array(width * width);
  angles.forEach((angle, index) => {
    const [cSum, sSum] = weightedSum(angle);
    means[index * 2] = cSum; means[index * 2 + 1] = sSum;
    const dc = Math.cos(angle), ds = Math.sin(angle);
    let c = 1, s = 0, xc = 0, xs = 0;
    for (const value of weighted) {
      xc += value * c; xs += value * s;
      const next = c * dc - s * ds; s = s * dc + c * ds; c = next;
    }
    rhs[index * 2] = xc - sum * cSum / weightSum; rhs[index * 2 + 1] = xs - sum * sSum / weightSum;
  });
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
    const [cd, sd] = weightedSum(angles[i] - angles[j]), [cs, ss] = weightedSum(angles[i] + angles[j]);
    gram[(2 * i) * width + 2 * j] = (cd + cs) / 2;
    gram[(2 * i + 1) * width + 2 * j + 1] = (cd - cs) / 2;
    gram[(2 * i) * width + 2 * j + 1] = (ss - sd) / 2;
    gram[(2 * i + 1) * width + 2 * j] = (ss + sd) / 2;
  }
  for (let i = 0; i < width; i++) for (let j = 0; j < width; j++) gram[i * width + j] -= means[i] * means[j] / weightSum;
  const coefficients = solve(gram, rhs);
  let dc = sum / weightSum;
  for (let i = 0; i < width; i++) dc -= coefficients[i] * means[i] / weightSum;
  const residual = Float64Array.from(samples, value => value - dc);
  angles.forEach((angle, index) => {
    const stepC = Math.cos(angle), stepS = Math.sin(angle);
    const a = coefficients[2 * index], b = coefficients[2 * index + 1];
    let c = 1, s = 0;
    for (let i = 0; i < n; i++) {
      residual[i] -= a * c + b * s;
      const next = c * stepC - s * stepS; s = s * stepC + c * stepS; c = next;
    }
  });
  let residualPower = 0, explainedPower = 0;
  for (let i = 0; i < n; i++) {
    residualPower += residual[i] ** 2 / n;
    explainedPower += (samples[i] - dc - residual[i]) ** 2 / n;
  }
  const noise = spectrum(residual);
  const rows: MultitoneRow[] = plan.frequencies.map((frequencyHz, index) => {
    const amplitude = Math.hypot(coefficients[index * 2], coefficients[index * 2 + 1]);
    const bin = Math.round(frequencyHz * ratio * n / rate), neighbors: number[] = [];
    for (let offset = -30; offset <= 30; offset++) {
      if (Math.abs(offset) < 4 || bin + offset <= 0 || bin + offset >= noise.length) continue;
      neighbors.push(noise[bin + offset]);
    }
    const noiseAmplitude = Math.max(1e-12, median(neighbors));
    const levelDbFS = amplitudeDb(amplitude), qualityDb = Math.min(160, 20 * Math.log10(Math.max(amplitude, 1e-12) / noiseAmplitude));
    const valid = levelDbFS > -110 && qualityDb >= MIN_TONE_QUALITY_DB;
    return { frequencyHz, levelDbFS, responseDb: null, qualityDb, valid,
      reason: valid ? '' : 'Tone is missing or too close to the local residual noise floor' };
  });
  const reference = rows.find(row => row.frequencyHz === 1000)!;
  if (reference.valid) for (const row of rows) if (row.valid) row.responseDb = row.levelDbFS - reference.levelDbFS;
  const invalid = rows.filter(row => !row.valid);
  return { valid: invalid.length === 0, reason: invalid.length ? `${invalid.length} tone(s) failed quality checks${reference.valid ? '' : '; 1 kHz reference is invalid'}` : '',
    rows, clockPpm: (ratio - 1) * 1e6,
    qualityDb: Math.max(-160, Math.min(160, 10 * Math.log10(Math.max(1e-30, explainedPower) / Math.max(1e-30, residualPower)))),
    peakDbFS: amplitudeDb(peak) };
}
