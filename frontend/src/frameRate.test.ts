import assert from 'node:assert/strict';
import test from 'node:test';
import { frameGate, restoreSpectrumFps, restoreWaveformFps, GRAPH_FPS } from './frameRate';
import { SpectrumStream } from './multirate';

test('waveform refresh preference defaults to 30 and restores only supported rates', () => {
  for (const fps of GRAPH_FPS) assert.equal(restoreWaveformFps(fps), fps);
  for (const value of [undefined, null, '20', 0, 60, NaN]) assert.equal(restoreWaveformFps(value), 30);
});

test('spectrum preference preserves the existing 10 FPS default and restores supported rates', () => {
  for (const fps of GRAPH_FPS) assert.equal(restoreSpectrumFps(fps), fps);
  for (const value of [undefined, null, '20', 0, 60, NaN]) assert.equal(restoreSpectrumFps(value), 10);
});

test('display callbacks are capped to the selected FPS at different display rates', () => {
  for (const displayHz of [60, 120, 144]) for (const fps of GRAPH_FPS) {
    const due = frameGate(fps);
    let frames = 0;
    for (let i = 0; i < displayHz * 10; i++) if (due(i * 1000 / displayHz)) frames++;
    assert.ok(Math.abs(frames - fps * 10) <= 1, `${displayHz} Hz / ${fps} FPS: ${frames}`);
  }
});

test('a long stall renders the latest frame once without a catch-up burst', () => {
  const due = frameGate(30);
  assert.equal(due(0), true);
  assert.equal(due(16), false);
  assert.equal(due(10007), true);
  assert.equal(due(10007), false);
  assert.equal(due(10008), false);
  assert.equal(due(10034), true);
});

test('raw waveform refresh works before an FFT window fills and leaves analysis unchanged', () => {
  const stream = new SpectrumStream(0);
  stream.push(new Float32Array([.1, .2, .3]));
  assert.deepEqual(stream.waveform(96000)?.samples, new Float32Array([.1, .2, .3]));
  assert.equal(stream.snapshot(4096, 96000), null);
  const input = Float32Array.from({ length: 100000 }, (_, i) => Math.sin(i * .1));
  stream.push(input);
  const spectrum = stream.snapshot(4096, 96000);
  for (let frame = 0; frame < 30; frame++) {
    const waveform = stream.waveform(96000)!;
    assert.equal(waveform.samples.length, 96000);
    assert.equal(waveform.samples[0], input[4000]);
    assert.equal(waveform.samples.at(-1), input.at(-1));
  }
  assert.deepEqual(stream.snapshot(4096, 96000), spectrum);
  stream.clear();
  assert.equal(stream.waveform(96000), null);
});
