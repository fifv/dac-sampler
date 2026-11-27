import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMultitone, createMultitonePlan } from './multitoneDsp';
import type { MultitonePlan } from './multitoneDsp';

const defaults = { startHz: 20, endHz: 20000, points: 31, levelDbFS: -30 };
function capture(plan: MultitonePlan, options: {
  drift?: number; gain?: (frequency: number) => number; amplitude?: number;
  noise?: number; dc?: number; omit?: number; offset?: number;
} = {}): Float32Array {
  const result = new Float64Array(plan.captureFrames);
  plan.frequencies.forEach((frequency, index) => {
    if (frequency === options.omit) return;
    const amplitude = (options.amplitude ?? .004) * (options.gain?.(frequency) ?? 1);
    const angle = 2 * Math.PI * frequency * (1 + (options.drift ?? 0)) / plan.captureRate;
    const stepC = Math.cos(angle), stepS = Math.sin(angle);
    // An unknown capture offset and arbitrary DUT phase must not affect gain.
    const phase = index * .731 + (options.offset ?? .375) * frequency;
    let c = Math.cos(phase), s = Math.sin(phase);
    for (let i = 0; i < result.length; i++) {
      result[i] += amplitude * s;
      const next = c * stepC - s * stepS; s = s * stepC + c * stepS; c = next;
    }
  });
  let seed = 871;
  return Float32Array.from(result, value => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return value + (options.dc ?? .01) + (options.noise ?? .0001) * (seed / 2147483648 - 1);
  });
}

test('plan generates bounded equal-amplitude tones with exact reference and no near-duplicate', () => {
  const plan = createMultitonePlan(defaults, 48000, 48000);
  assert.equal(plan.frequencies.filter(f => f === 1000).length, 1);
  assert.ok(plan.frequencies.every(f => f === 1000 || Math.abs(f - 1000) > 10));
  assert.equal(plan.frequencies[0], 20);
  assert.equal(plan.frequencies.at(-1), 20000);
  assert.equal(plan.captureFrames, 65536);
  assert.equal(plan.waveform.length, 48000);
  assert.ok(plan.waveform.every(sample => Math.abs(sample) <= 1));
  let square = 0;
  for (const sample of plan.waveform) square += sample * sample / plan.waveform.length;
  const expectedRms = Math.sqrt(plan.frequencies.length / 2) * plan.perTonePeak;
  assert.ok(Math.abs(Math.sqrt(square) - expectedRms) < 1e-7);
  assert.ok(plan.crestFactorDb > 0 && plan.crestFactorDb < 15);
  assert.deepEqual(createMultitonePlan(defaults, 48000, 48000).waveform, plan.waveform);
  // Sum the analytic sinusoid across the loop boundary rather than requiring
  // the last sample to equal the first (which would duplicate a sample).
  let first = 0, next = 0;
  plan.frequencies.forEach((f, i) => {
    first += Math.sin(plan.phases[i]) * plan.perTonePeak;
    next += Math.sin(2 * Math.PI * f + plan.phases[i]) * plan.perTonePeak;
  });
  assert.ok(Math.abs(first - next) < 1e-10);
});

test('flat response retains calibrated amplitudes despite unknown phase, DC, noise and independent clocks', () => {
  const plan = createMultitonePlan(defaults, 48000, 48000);
  for (const drift of [-.0045, 0, .0045]) {
    const result = analyzeMultitone(capture(plan, { drift }), plan);
    assert.ok(result.valid, `${drift}: ${result.reason}`);
    assert.ok(Math.abs(result.clockPpm - drift * 1e6) < 1, `${result.clockPpm}`);
    for (const row of result.rows) {
      assert.ok(Math.abs(row.levelDbFS - 20 * Math.log10(.004)) < .02, `${row.frequencyHz}: ${row.levelDbFS}`);
      assert.ok(row.responseDb !== null && Math.abs(row.responseDb) < .02);
    }
  }
});

test('known lowpass response is recovered with different playback/capture rates', () => {
  const plan = createMultitonePlan({ ...defaults, endHz: 19000 }, 44100, 48000);
  const gain = (f: number) => 1 / Math.sqrt(1 + (f / 4000) ** 2);
  const result = analyzeMultitone(capture(plan, { drift: .00173, gain, offset: .917 }), plan);
  assert.ok(result.valid, result.reason);
  for (const row of result.rows) {
    const expected = 20 * Math.log10(gain(row.frequencyHz) / gain(1000));
    assert.ok(row.responseDb !== null && Math.abs(row.responseDb - expected) < .025,
      `${row.frequencyHz}: ${row.responseDb} != ${expected}`);
  }
});

test('dense multitone resolves close bass tones and remains bounded', () => {
  const plan = createMultitonePlan({ ...defaults, points: 101 }, 48000, 48000);
  assert.equal(plan.captureFrames, 524288);
  const gain = (f: number) => f < 100 ? .4 + .3 * Math.cos(f / 7) : 1;
  const result = analyzeMultitone(capture(plan, { drift: -.0037, gain, noise: .00001 }), plan);
  assert.ok(result.valid, result.reason);
  for (const row of result.rows)
    assert.ok(row.responseDb !== null && Math.abs(row.responseDb - 20 * Math.log10(gain(row.frequencyHz))) < .015,
      `${row.frequencyHz}: ${row.responseDb}`);
});

test('silence, clipping, missing tones, noise-only captures and out-of-range clocks reject', () => {
  const plan = createMultitonePlan(defaults, 48000, 48000);
  assert.match(analyzeMultitone(new Float32Array(plan.captureFrames), plan).reason, /silent/);
  const clipped = capture(plan); clipped[17] = 1;
  assert.match(analyzeMultitone(clipped, plan).reason, /clipping/);
  const missing = analyzeMultitone(capture(plan, { omit: 1000 }), plan);
  assert.equal(missing.valid, false);
  assert.match(missing.reason, /reference is invalid/);
  assert.ok(missing.rows.every(row => row.responseDb === null));
  const otherMissing = analyzeMultitone(capture(plan, { omit: 20 }), plan);
  assert.equal(otherMissing.valid, false);
  assert.equal(otherMissing.rows.find(row => row.frequencyHz === 20)?.responseDb, null);
  const noise = analyzeMultitone(capture(plan, { amplitude: 0, noise: .01 }), plan);
  assert.equal(noise.valid, false);
  assert.equal(analyzeMultitone(capture(plan, { drift: .008 }), plan).valid, false);
});

test('bass repeatability with a nearby asynchronous interference tone', () => {
  const plan = createMultitonePlan({...defaults,points:100},48000,48000);
  const neighbor = plan.frequencies.reduce((best,f)=>Math.abs(f-50)<Math.abs(best-50)?f:best,20);
  for (const phase of [0,1.9,3.8]) {
    const samples=capture(plan,{offset:phase,noise:.0001});
    for(let i=0;i<samples.length;i++)
      samples[i] += .002*Math.sin(2*Math.PI*(neighbor+.72)*i/plan.captureRate+phase);
    const result=analyzeMultitone(samples,plan);
    assert.ok(result.valid,result.reason);
    const error=Math.max(...result.rows.filter(r=>r.frequencyHz<=200).map(r=>Math.abs(r.responseDb!)));
    assert.ok(error<.025,`Bass error ${error} dB at phase ${phase}`);
  }
});

test('analysis does not depend on transferred waveform, and invalid plans are rejected', () => {
  const plan = createMultitonePlan(defaults, 48000, 48000);
  const samples = capture(plan);
  plan.waveform = new Float32Array(0);
  assert.equal(analyzeMultitone(samples, plan).valid, true);
  assert.throws(() => createMultitonePlan(defaults, 44100, 48000), /45%/);
  assert.throws(() => createMultitonePlan({ ...defaults, startHz: 900, endHz: 1100, points: 101 }, 48000, 48000), /narrow/);
  assert.throws(() => createMultitonePlan({ ...defaults, levelDbFS: 0 }, 48000, 48000));
  assert.throws(() => analyzeMultitone(new Float32Array(1024), plan), /capture length/);
});
