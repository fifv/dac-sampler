import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzerChannels, channelTrace, restoreAnalyzerChannel } from './analyzerChannels';
import { SpectrumStream } from './multirate';
import { inspectPoint, waveformYLimit } from './plotInspection';

test('both-channel preference restores and mono input never invents a right trace', () => {
  assert.equal(restoreAnalyzerChannel(2), 2);
  assert.equal(restoreAnalyzerChannel(1), 1);
  assert.equal(restoreAnalyzerChannel(undefined), 0);
  assert.equal(restoreAnalyzerChannel(3), 0);
  assert.deepEqual(analyzerChannels(2, 2), [0, 1]);
  assert.deepEqual(analyzerChannels(2, 1), [0]);
  assert.deepEqual(analyzerChannels(1, 1), []);
  assert.deepEqual(analyzerChannels(2, 0), []);
  assert.notEqual(channelTrace(0).color, channelTrace(1).color);
});

test('stereo analysis keeps independent frequencies and levels instead of mixing channels', () => {
  const rate = 48000, size = 4096;
  const streams = [new SpectrumStream(0), new SpectrumStream(0)];
  streams.forEach((stream, channel) => stream.push(Float32Array.from({length:size}, (_, i) =>
    (channel ? .1 : .5) * Math.sin(2 * Math.PI * (channel ? 128 : 32) * i / size))));
  const snapshots = analyzerChannels(2, 2).map(channel => streams[channel].snapshot(size, rate)!);
  assert.ok(Math.abs(snapshots[0].analysis.dominantFrequency! - 375) < .1);
  assert.ok(Math.abs(snapshots[1].analysis.dominantFrequency! - 1500) < .1);
  assert.ok(Math.abs(snapshots[0].analysis.peak / snapshots[1].analysis.peak - 5) < .001);
});

test('waveform auto-fit uses both channels and only the visible time span', () => {
  const left = { samples: new Float32Array([.9, .01, -.01]), sampleRate: 1000 };
  const right = { samples: new Float32Array([.9, .2, -.2]), sampleRate: 1000 };
  assert.equal(waveformYLimit([left, right], 2, 0), .5);
  assert.equal(waveformYLimit([left], 2, 0), .02);
  assert.equal(waveformYLimit([left, right], 3, 0), 2);
  assert.equal(waveformYLimit([left, right], 2, 50), .02);
});

test('stereo hover chooses the nearest channel and identifies its value', () => {
  const point = (y: number, label: string) => ({x:50, y, readout:()=>({title:'1 kHz',lines:[label]})});
  const left = point(20, 'Left'), right = point(80, 'Right');
  const model = {left:0,top:0,width:100,height:100,points:[],groups:[[left],[right]]};
  assert.equal(inspectPoint(model,50,25)?.readout().lines[0], 'Left');
  assert.equal(inspectPoint(model,50,75)?.readout().lines[0], 'Right');
});
