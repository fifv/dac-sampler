import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze, DB_FLOOR, SampleRing } from './dsp.ts';

function close(actual: number, expected: number, tolerance = 1e-5): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected} +/- ${tolerance}`);
}

test('coherent sine has correctly normalized amplitude spectrum and RMS', () => {
  const count = 4096;
  const rate = 48000;
  const bin = 128;
  const input = Float32Array.from({ length: count }, (_, i) => 0.5 * Math.sin(2 * Math.PI * bin * i / count));
  const result = analyze(input, rate);
  close(result.spectrumDb[bin]!, -6.020599913);
  close(result.rmsDb, -9.030899870);
  close(result.peakDb, -6.020599913);
  close(result.dominantFrequency!, 1500, 0.001);
  assert.equal(result.spectrumDb.length, count / 2 + 1);
  assert.equal(result.frequencies[count / 2], rate / 2);
  assert.equal(result.clippedSamples, 0);
});

test('off-bin tone estimate is within one tenth of a bin', () => {
  const count = 4096;
  const rate = 48000;
  const input = Float32Array.from({ length: count }, (_, i) => 0.1 * Math.sin(2 * Math.PI * 1000 * i / rate));
  const result = analyze(input, rate);
  close(result.dominantFrequency!, 1000, rate / count / 10);
});

test('DC is reported without creating a false AC tone', () => {
  const input = new Float32Array(1024).fill(0.25);
  const result = analyze(input, 48000);
  close(result.spectrumDb[0]!, 20 * Math.log10(0.25));
  close(result.rms, 0.25);
  close(result.peak, 0.25);
  assert.equal(result.dominantFrequency, null);
  assert.ok(result.spectrumDb.subarray(1).every(value => value === DB_FLOOR));
});

test('DC offset does not hide a lower-amplitude AC tone', () => {
  const input = Float32Array.from({ length: 4096 }, (_, i) => 0.5 + 0.001 * Math.sin(2 * Math.PI * 85 * i / 4096));
  const result = analyze(input, 48000);
  close(result.spectrumDb[85]!, -60, 0.001);
  close(result.dominantFrequency!, 85 * 48000 / 4096, 0.01);
});

test('silence yields finite display floor and no frequency', () => {
  const result = analyze(new Float32Array(2048), 96000);
  assert.equal(result.rmsDb, DB_FLOOR);
  assert.equal(result.peakDb, DB_FLOOR);
  assert.equal(result.dominantFrequency, null);
  assert.ok(result.spectrumDb.every(value => value === DB_FLOOR));
});

test('Nyquist bin is not doubled and clipping count observes signed rails', () => {
  const input = Float32Array.from({ length: 512 }, (_, i) => i % 2 ? -1 : 1);
  const result = analyze(input, 48000);
  close(result.spectrumDb[256]!, 0);
  close(result.rmsDb, 0);
  assert.equal(result.dominantFrequency, 24000);
  assert.equal(result.clippedSamples, 512);
});

test('invalid analysis sizes, rates, and samples reject explicitly', () => {
  assert.throws(() => analyze(new Float32Array(1000), 48000), RangeError);
  assert.throws(() => analyze(new Float32Array(64), 48000), RangeError);
  assert.throws(() => analyze(new Float32Array(1024), 0), RangeError);
  assert.throws(() => analyze(new Float32Array(1024).fill(Number.NaN), 48000), RangeError);
});

test('sample ring preserves chronology across wrap and oversized writes', () => {
  const ring = new SampleRing(4);
  ring.push(new Float32Array([1, 2, 3]));
  assert.deepEqual(Array.from(ring.latest(10)), [1, 2, 3]);
  ring.push(new Float32Array([4, 5]));
  assert.deepEqual(Array.from(ring.latest(4)), [2, 3, 4, 5]);
  assert.deepEqual(Array.from(ring.latest(2)), [4, 5]);
  ring.push(new Float32Array([6, 7, 8, 9, 10, 11]));
  assert.deepEqual(Array.from(ring.latest(4)), [8, 9, 10, 11]);
  assert.equal(ring.length, 4);
  ring.clear();
  assert.equal(ring.length, 0);
  assert.equal(ring.latest(4).length, 0);
  assert.throws(() => ring.latest(-1), RangeError);
  assert.throws(() => new SampleRing(0), RangeError);
});
