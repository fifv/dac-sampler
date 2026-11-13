import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPoint, spectrumPeakBins, waveformEnvelopeIndices } from "./plotInspection";
import type { InspectionModel } from "./plotInspection";

test('inspection snaps in screen space on a logarithmic axis, including sparse results', () => {
  const frequencies = [20, 100, 1000];
  const model: InspectionModel = { left: 44, top: 14, width: 600, height: 200,
    points: frequencies.map(hz => ({ x: 44 + Math.log(hz / 20) / Math.log(50) * 600, y: 114,
      readout: () => ({ title: `${hz} Hz`, lines: [] }) })) };
  const at = (hz: number) => inspectPoint(model, 44 + Math.log(hz / 20) / Math.log(50) * 600, 100)?.readout().title;
  assert.equal(at(40), '20 Hz');
  assert.equal(at(60), '100 Hz');
  assert.equal(at(300), '100 Hz');
  assert.equal(at(400), '1000 Hz');
  assert.equal(inspectPoint(model, 44, 14), model.points[0]);
  assert.equal(inspectPoint(model, 644, 214), model.points[2]);
  assert.equal(inspectPoint(model, 43, 100), null);
  assert.equal(inspectPoint(model, 200, 215), null);
  assert.equal(inspectPoint({ ...model, points: [] }, 200, 100), null);
});

test('spectrum inspection retains the rendered peak bin with nonuniform decimated frequencies', () => {
  const frequencies = new Float32Array([0, 10, 20, 20.5, 21, 40, 80, 160, NaN]);
  const levels = new Float32Array([-90, -30, -80, -35, -70, -60, -45, NaN, -10]);
  const bins = spectrumPeakBins(levels, frequencies, 20, hz => Math.log2(Math.max(20, hz) / 20) * 5, 20);
  assert.equal(bins[0], 3); // 20, 20.5 and 21 Hz share a pixel; 20.5 Hz supplies its peak.
  assert.equal(bins[5], 5);
  assert.equal(bins[10], 6);
  assert.equal(bins[15], -1);
  const linear = spectrumPeakBins(levels, frequencies, 8, hz => hz / 10, 0);
  assert.equal(linear[0], 0); // DC remains inspectable on the linear axis.
  assert.equal(linear[1], 1);
});

test('overlaid curves can be inspected independently at the same frequency', () => {
  const a = { x: 100, y: 30, readout: () => ({ title: 'A', lines: [] }) };
  const b = { x: 100, y: 90, readout: () => ({ title: 'B', lines: [] }) };
  const model = { left: 0, top: 0, width: 200, height: 100, points: [], groups: [[a], [b], []] };
  assert.equal(inspectPoint(model, 102, 25), a);
  assert.equal(inspectPoint(model, 102, 85), b);
  assert.equal(inspectPoint({ ...model, groups: [[], []] }, 102, 85), null);
});

test('long waveforms preserve positive and negative transients with bounded drawing points', () => {
  const samples = new Float32Array(96000);
  samples[50001] = .8; samples[50002] = -.9;
  const indices = waveformEnvelopeIndices(samples, 0, samples.length, 400);
  assert.ok(indices.includes(50001)); assert.ok(indices.includes(50002));
  assert.equal(indices[0], 0); assert.equal(indices.at(-1), 95999);
  assert.ok(indices.length <= 802);
  assert.ok(indices.every((index, i) => !i || index > indices[i - 1]));
  const offset = waveformEnvelopeIndices(samples, 49000, 2000, 50);
  assert.ok(offset.includes(1001)); assert.ok(offset.includes(1002));
  assert.deepEqual(waveformEnvelopeIndices(samples, 100, 4, 50), [0, 1, 2, 3]);
});
