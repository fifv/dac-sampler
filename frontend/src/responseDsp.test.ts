import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logSweepFrequencies, measureTone, normalizeResponse, windowSizeForFrequency } from './responseDsp';

function tone(frequency: number, expected = frequency, amplitude = .1, dc = 0, noise = 0, rate = 48000) {
  let seed = 123;
  return Float32Array.from({ length: windowSizeForFrequency(expected, rate) }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return dc + amplitude * Math.sin(2 * Math.PI * frequency * i / rate + .43) + noise * (seed / 2147483648 - 1);
  });
}

test('log sweep preserves endpoints, strict ordering, exact reference and window requirements', () => {
  const frequencies = logSweepFrequencies();
  assert.equal(frequencies[0], 20); assert.equal(frequencies.at(-1), 20000);
  assert.equal(frequencies.filter(f => f === 1000).length, 1);
  frequencies.forEach((f, i) => {
    if (i) assert.ok(f > frequencies[i - 1]);
    const n = windowSizeForFrequency(f, 48000);
    assert.ok(n >= 4096 && n * f / 48000 >= 8 && n <= 65536);
  });
  assert.throws(() => logSweepFrequencies(20, 24000));
  assert.throws(() => logSweepFrequencies(20, 20000, 1));
  assert.throws(() => windowSizeForFrequency(1, 48000));
  assert.throws(() => windowSizeForFrequency(20, 192000));
});

test('noncoherent tones with DC and independent clocks retain their amplitude', () => {
  for (const expected of [20, 53.7, 1000, 5278.4, 20000]) for (const drift of [-.003, 0, .003]) {
    const frequency = expected * (1 + drift);
    const measured = measureTone(tone(frequency, expected, .08, .13, .0001), 48000, expected);
    assert.ok(measured.valid, `${expected}/${drift}: ${measured.reason}`);
    assert.ok(Math.abs(measured.frequencyHz - frequency) < .02, `${measured.frequencyHz} != ${frequency}`);
    assert.ok(Math.abs(measured.levelDbFS - 20 * Math.log10(.08)) < .01, `${measured.levelDbFS}`);
  }
});

test('flat gain normalizes flat and known lowpass gain produces the expected response', () => {
  const frequencies = logSweepFrequencies(20, 20000, 12);
  for (const cutoff of [Infinity, 3200]) {
    const points = frequencies.map(frequencyHz => {
      const gain = 1 / Math.sqrt(1 + (frequencyHz / cutoff) ** 2);
      const measured = measureTone(tone(frequencyHz * 1.0008, frequencyHz, .1 * gain, .02, .00001), 48000, frequencyHz);
      assert.ok(measured.valid, measured.reason);
      return { frequencyHz, levelDbFS: measured.levelDbFS };
    });
    for (const point of normalizeResponse(points)) {
      const expected = 20 * Math.log10(Math.sqrt((1 + (1000 / cutoff) ** 2) / (1 + (point.frequencyHz / cutoff) ** 2)));
      assert.ok(point.responseDb !== null && Math.abs(point.responseDb - expected) < .01, `${point.frequencyHz}: ${point.responseDb} != ${expected}`);
    }
  }
});

test('silence, clipping, wrong tone, weak tone and noise do not produce valid response points', () => {
  assert.match(measureTone(new Float32Array(4096), 48000, 1000).reason, /No measurable tone/);
  const clipped = tone(1000, 1000, 1.2).map(x => Math.max(-1, Math.min(1, x)));
  assert.match(measureTone(clipped, 48000, 1000).reason, /clipped/);
  assert.match(measureTone(tone(1100, 1000), 48000, 1000).reason, /does not match/);
  assert.match(measureTone(tone(1000, 1000, 2e-6), 48000, 1000).reason, /weak/);
  assert.match(measureTone(tone(1000, 1000, .01, 0, .025), 48000, 1000).reason, /noise/);
  assert.throws(() => measureTone(new Float32Array(4096), 48000, 20));
  assert.throws(() => measureTone(new Float32Array(4096).fill(NaN), 48000, 1000));
  assert.equal(normalizeResponse([{ frequencyHz: 500, levelDbFS: -20 }])[0].responseDb, null);
  assert.throws(() => normalizeResponse([{ frequencyHz: 1000, levelDbFS: -20 }, { frequencyHz: 2000, levelDbFS: NaN }]));
});
