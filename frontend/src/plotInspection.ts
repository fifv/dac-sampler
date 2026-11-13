export type InspectionPoint = { x: number; y: number; readout: () => { title: string; lines: string[] } };
export type InspectionModel = {
  left: number; top: number; width: number; height: number;
  points: InspectionPoint[];
  groups?: InspectionPoint[][];
};

/** One shared amplitude scale preserves the relative level of stereo traces. */
export function waveformYLimit(traces: readonly { samples: Float32Array; sampleRate: number }[], windowMs: number, zoom: number): number {
  if (zoom > 0) return 1 / zoom;
  let peak = 0;
  for (const data of traces) {
    const start = Math.max(0, data.samples.length - Math.round(windowMs * data.sampleRate / 1000));
    for (let i = start; i < data.samples.length; i++) peak = Math.max(peak, Math.abs(data.samples[i]));
  }
  if (!peak) return 1;
  const target = Math.max(1e-6, peak * 1.15);
  const scale = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].find(value => value * scale >= target)! * scale;
}

/** Pick an actual plotted point by horizontal screen distance (including log axes). */
export function inspectPoint(model: InspectionModel, x: number, y: number): InspectionPoint | null {
  if (x < model.left || x > model.left + model.width || y < model.top || y > model.top + model.height) return null;
  if (model.groups) {
    const candidates = model.groups.map(points => inspectPoint({ ...model, points, groups: undefined }, x, y))
      .filter((point): point is InspectionPoint => point !== null);
    return candidates.reduce<InspectionPoint | null>((nearest, point) => !nearest
      || Math.hypot(point.x - x, point.y - y) < Math.hypot(nearest.x - x, nearest.y - y) ? point : nearest, null);
  }
  const points = model.points;
  if (!points.length) return null;
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].x < x) lo = mid + 1; else hi = mid;
  }
  if (lo === 0) return points[0];
  if (lo === points.length) return points[lo - 1];
  return x - points[lo - 1].x <= points[lo].x - x ? points[lo - 1] : points[lo];
}

/** Keep the bin that actually supplies each rendered pixel's peak. */
export function spectrumPeakBins(levels: Float32Array, frequencies: Float32Array, width: number,
  columnOf: (hz: number) => number, minHz: number): Int32Array {
  const bins = new Int32Array(Math.ceil(width) + 1).fill(-1);
  for (let i = 0; i < Math.min(levels.length, frequencies.length); i++) {
    if (!Number.isFinite(levels[i]) || !Number.isFinite(frequencies[i]) || frequencies[i] < minHz) continue;
    const column = Math.round(columnOf(frequencies[i]));
    if (column < 0 || column >= bins.length) continue;
    if (bins[column] < 0 || levels[i] > levels[bins[column]]) bins[column] = i;
  }
  return bins;
}

/** Preserve both extrema in each screen column, in time order, without creating
 * a canvas segment and hover closure for every sample of a long waveform. */
export function waveformEnvelopeIndices(samples: Float32Array, start: number, count: number, columns: number): number[] {
  const width = Math.max(1, Math.floor(columns));
  if (count <= width * 2) return Array.from({ length: count }, (_, i) => i);
  const indices: number[] = [0];
  for (let column = 0; column < width; column++) {
    const first = Math.floor(column * count / width), end = Math.floor((column + 1) * count / width);
    let min = first, max = first;
    for (let i = first + 1; i < end; i++) {
      if (samples[start + i] < samples[start + min]) min = i;
      if (samples[start + i] > samples[start + max]) max = i;
    }
    for (const index of min <= max ? [min, max] : [max, min]) {
      if (index !== indices[indices.length - 1]) indices.push(index);
    }
  }
  if (indices[indices.length - 1] !== count - 1) indices.push(count - 1);
  return indices;
}
