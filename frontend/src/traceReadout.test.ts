import test from 'node:test';
import assert from 'node:assert/strict';
import { spectrumReadout, waveformReadout } from './traceReadout';

const traces = [
  { label:'Left', sampleRate:1000, samples:new Float32Array([.9, .1, -.2]), frequencies:new Float32Array([100,200,300]), spectrumDb:new Float32Array([-10,-40,-70]) },
  { label:'Right', sampleRate:1000, samples:new Float32Array([.8, -.4, .5]), frequencies:new Float32Array([100,200,300]), spectrumDb:new Float32Array([-70,-30,-10]) },
];
test('spectrum hover reports both channels at one frequency, not different peak bins', () => {
  const readout = spectrumReadout(traces, 200);
  assert.equal(readout.title, '200 Hz');
  assert.deepEqual(readout.lines, ['Left · -40.00 dBFS', 'Right · -30.00 dBFS']);
});
test('waveform hover compares actual samples at the same visible time', () => {
  const readout = waveformReadout(traces, .001, 2, 1);
  assert.equal(readout.title, '1.000 ms');
  assert.match(readout.lines[0], /^Left · -0.200000 FS/);
  assert.match(readout.lines[1], /^Right · \+0.500000 FS/);
});
test('single-channel and unavailable data are not duplicated or replaced by nearby values', () => {
  assert.equal(spectrumReadout(traces.slice(0,1), 100).lines.length, 1);
  assert.match(spectrumReadout(traces, 150).lines[1], /unavailable/);
  assert.match(waveformReadout(traces, .002, 2, 1).lines[1], /unavailable/);
  assert.match(waveformReadout(traces, .001, 2, .3).lines[1], /outside vertical view/);
});
