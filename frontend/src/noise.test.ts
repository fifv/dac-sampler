import assert from 'node:assert/strict';
import test from 'node:test';
import { fft } from './dsp';
import { noiseSamples, restoreNoise } from './noise';

function random() {
  let state = 123456;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
}
function powers(samples: Float32Array) {
  const r = Float64Array.from(samples), i = new Float64Array(samples.length);
  fft(r, i);
  return r.subarray(0, r.length / 2).map((v, bin) => v * v + i[bin] * i[bin]);
}
function band(p: Float64Array, rate: number, low: number, high: number) {
  let sum = 0;
  for (let bin = Math.ceil(low * p.length * 2 / rate); bin < Math.ceil(high * p.length * 2 / rate); bin++) sum += p[bin];
  return sum;
}
test('noise settings restore old preferences and reject reversed or invalid ranges', () => {
  assert.deepEqual(restoreNoise({}), { noiseColor: 'white', noiseLowHz: 20, noiseHighHz: 20000 });
  assert.deepEqual(restoreNoise({noiseColor: 'pink', noiseLowHz: 100, noiseHighHz: 5000}),
    { noiseColor: 'pink', noiseLowHz: 100, noiseHighHz: 5000 });
  for (const range of [{noiseLowHz: 5000, noiseHighHz: 100}, {noiseLowHz: NaN, noiseHighHz: Infinity}, {noiseLowHz: 100, noiseHighHz: 100}])
    assert.deepEqual(restoreNoise(range), restoreNoise({}));
});
test('white noise has equal power per Hz; pink has equal power per octave', () => {
  for (const noiseColor of ['white', 'pink'] as const) {
    const samples = noiseSamples(48000, { noiseColor, noiseLowHz: 100, noiseHighHz: 10000 }, random());
    const p = powers(samples);
    const ratio = band(p, 48000, 2000, 4000) / band(p, 48000, 1000, 2000);
    assert.ok(Math.abs(ratio - (noiseColor === 'white' ? 2 : 1)) < .003, `${noiseColor}: ${ratio}`);
    assert.ok(Math.abs(samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0) - 1) < 1e-6);
    assert.ok(Math.abs(samples.reduce((sum, value) => sum + value, 0) / samples.length) < 1e-8);
    const outside = band(p, 48000, 0, 90) + band(p, 48000, 10100, 24000);
    assert.ok(outside / band(p, 48000, 100, 10000) < 1e-12);
  }
});
test('noise honors a bass-only or treble-only band at different playback rates', () => {
  for (const rate of [44100, 96000]) for (const [low, high] of [[20, 200], [8000, 20000]]) {
    const samples = noiseSamples(rate, {noiseColor: 'pink', noiseLowHz: low, noiseHighHz: high}, random());
    const p = powers(samples), inside = band(p, rate, low, high);
    const total = p.reduce((sum, value) => sum + value, 0);
    assert.ok(inside / total > .999);
    assert.ok(samples.length / rate >= 2);
  }
  assert.throws(() => noiseSamples(8000, {noiseColor: 'white', noiseLowHz: 8000, noiseHighHz: 20000}), /Nyquist/);
});
