import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeLoopback, LoopbackStream } from './loopbackStream';

function packet(sequence: number, frames = 1024, channels = 2, rate = 48000, flags = 0) {
  const data = new ArrayBuffer(20 + frames * channels * 4), v = new DataView(data);
  v.setUint32(0, 0x31504f4c, true); v.setUint32(4, rate, true); v.setUint16(8, channels, true);
  v.setUint16(10, flags, true); v.setUint32(12, frames, true); v.setUint32(16, sequence, true);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) v.setFloat32(20 + (i * channels + c) * 4,
    flags & 2 ? 0 : (c + 1) * .1 * Math.sin(2 * Math.PI * 1000 * (i + sequence * frames) / rate), true);
  return data;
}
test('loopback deinterleaves stereo and uses packet rate and digital scale', () => {
  const decoded = decodeLoopback(packet(0, 1024, 2, 96000));
  assert.equal(decoded.rate, 96000);
  assert.equal(decoded.channels, 2);
  assert.equal(decoded.samples[1][3], decoded.samples[0][3] * 2);
  const stream = new LoopbackStream(0); stream.push(packet(0));
  const left = stream.snapshot(0, 1024)!, right = stream.snapshot(1, 1024)!;
  assert.ok(Math.abs(right.analysis.rmsDb - left.analysis.rmsDb - 6.0206) < .001);
  assert.ok(Math.abs(left.analysis.dominantFrequency! - 1000) < 2);
});

test('96 kHz loopback supplies all 50 ms independently of the 4096-point FFT', () => {
  const stream = new LoopbackStream(0);
  stream.push(packet(0, 6000, 2, 96000));
  const result = stream.snapshot(0, 4096, 50)!;
  assert.equal(result.samples.length, 4800);
  assert.equal(result.analysis.fftSize, 4096);
  assert.equal(result.analysis.spectrumDb.length, 2049);
});
test('loopback resets history on gaps, discontinuities, rate changes and stop', () => {
  const stream = new LoopbackStream(3);
  stream.push(packet(0)); stream.push(packet(1)); assert.ok(stream.snapshot(0, 2048));
  stream.push(packet(3)); assert.equal(stream.snapshot(0, 2048), null);
  stream.push(packet(4)); assert.ok(stream.snapshot(0, 2048));
  stream.push(packet(5, 1024, 2, 96000)); assert.equal(stream.snapshot(0, 2048), null);
  stream.push(packet(6, 1024, 2, 96000)); assert.ok(stream.snapshot(0, 2048));
  stream.push(packet(7, 1024, 2, 96000, 1)); assert.equal(stream.snapshot(0, 2048), null);
  stream.clear(); assert.equal(stream.snapshot(0, 1024), null); assert.equal(stream.rate, 0);
});
test('mono and multichannel captures expose only available display channels', () => {
  const stream = new LoopbackStream(0); stream.push(packet(0, 1024, 1));
  assert.equal(stream.snapshot(1, 1024), null);
  stream.push(packet(1, 1024, 6)); assert.equal(stream.channels, 6); assert.ok(stream.snapshot(1, 1024)); assert.equal(stream.snapshot(2, 1024), null);
});
test('idle silence replaces old music and long bass windows can fill', () => {
  const stream = new LoopbackStream(3); stream.push(packet(0));
  for (let i = 1; i <= 40; i++) stream.push(packet(i, 1024, 2, 48000, i === 1 ? 3 : 2));
  const result = stream.snapshot(0, 4096)!;
  assert.equal(result.analysis.peak, 0); assert.equal(result.effectiveDecimations, 3);
});
test('malformed, truncated, non-finite and oversized loopback data reject', () => {
  assert.throws(() => decodeLoopback(new ArrayBuffer(10)));
  const data = packet(0); new DataView(data).setFloat32(20, NaN, true);
  assert.throws(() => decodeLoopback(data), /sample/);
  assert.throws(() => decodeLoopback(packet(0).slice(0, 100)), /format/);
  assert.throws(() => decodeLoopback(packet(0, 65537)), /format/);
  assert.throws(() => decodeLoopback(packet(0, 100, 2, 0)), /format/);
});
