import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from './dsp';
import { restoreDecimations, SpectrumStream } from './multirate';

const rate = 48000, size = 4096;
function signal(count: number, tones: [number, number][]): Float32Array {
  return Float32Array.from({ length: count }, (_, i) => tones.reduce((sum, [frequency, amplitude]) =>
    sum + amplitude * Math.sin(2 * Math.PI * frequency * i / rate + .37), 0));
}
function at(result: NonNullable<ReturnType<SpectrumStream['snapshot']>>, frequency: number): number {
  const bin = result.analysis.frequencies.findIndex(f => Math.abs(f - frequency) < .001);
  assert.ok(bin >= 0, `Missing bin at ${frequency} Hz`);
  return result.analysis.spectrumDb[bin];
}

test('zero decimations preserves the original FFT, levels and sample chronology', () => {
  const stream = new SpectrumStream(0), input = signal(size, [[1000, .1]]);
  stream.push(input);
  const result = stream.snapshot(size, rate)!;
  assert.deepEqual(result.analysis, analyze(input, rate));
  assert.deepEqual(result.samples, input);
  assert.equal(result.effectiveDecimations, 0);
  assert.equal(result.bassBinHz, rate / size);
});

test('50 ms waveform is independent of FFT size at ADC and high loopback rates', () => {
  for (const sampleRate of [48000, 96000, 192000, 384000]) for (const fftSize of [1024, 4096, 16384]) {
    const stream = new SpectrumStream(0);
    const input = Float32Array.from({ length: 40000 }, (_, i) => .1 * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
    stream.push(input);
    const result = stream.snapshot(fftSize, sampleRate, 50)!;
    assert.ok(result.samples.length >= Math.ceil(sampleRate * .05));
    assert.deepEqual(result.samples, input.slice(-Math.max(fftSize, Math.ceil(sampleRate * .05))));
    assert.deepEqual(result.analysis, analyze(input.slice(-fftSize), sampleRate));
  }
});

test('waveform waits for its full span after a reset instead of plotting a short trace', () => {
  const stream = new SpectrumStream(0);
  stream.push(new Float32Array(4096));
  assert.equal(stream.snapshot(4096, 96000, 50), null);
  stream.push(new Float32Array(704));
  assert.equal(stream.snapshot(4096, 96000, 50)!.samples.length, 4800);
  stream.clear();
  assert.equal(stream.snapshot(4096, 96000, 50), null);
});

test('long waveform spans retain raw history with an unchanged FFT through 384 kHz', () => {
  for (const sampleRate of [48000, 96000, 192000, 384000]) {
    const stream = new SpectrumStream(0);
    const input = Float32Array.from({ length: sampleRate + 123 }, (_, i) => .1 * Math.sin(2 * Math.PI * 997 * i / sampleRate));
    // Feed packets to exercise rolling capture rather than a single snapshot.
    for (let i = 0; i < input.length; i += 1024) stream.push(input.subarray(i, i + 1024));
    const expectedAnalysis = analyze(input.slice(-4096), sampleRate);
    for (const span of [100, 200, 500, 1000]) {
      const result = stream.snapshot(4096, sampleRate, span)!;
      assert.deepEqual(result.samples, input.slice(-Math.max(4096, Math.ceil(span * sampleRate / 1000))));
      assert.deepEqual(result.analysis, expectedAnalysis);
    }
  }
});

test('multirate bass resolves close tones while preserving treble and raw level metrics', () => {
  const stream = new SpectrumStream(3), binHz = rate / (size * 8);
  const input = signal(size * 8 + 2048, [[40 * binHz, .2], [44 * binHz, .15], [12000, .1]]);
  stream.push(input);
  const result = stream.snapshot(size, rate)!;
  assert.equal(result.effectiveDecimations, 3);
  assert.equal(result.bassBinHz, binHz);
  assert.equal(result.bassWindowSeconds, size * 8 / rate);
  for (const [f, amplitude] of [[40 * binHz, .2], [44 * binHz, .15], [12000, .1]])
    assert.ok(Math.abs(at(result, f) - 20 * Math.log10(amplitude)) < .02);
  assert.ok(at(result, 42 * binHz) < -65, 'Two bass peaks must have a resolved valley');
  const raw = analyze(input.slice(-size), rate);
  assert.equal(result.analysis.rms, raw.rms);
  assert.equal(result.analysis.peak, raw.peak);
  assert.ok(Math.abs(result.analysis.dominantFrequency! - 40 * binHz) < .02);
  assert.equal(result.analysis.frequencies.at(-1), rate / 2);
  result.analysis.frequencies.forEach((f, i, array) => { if (i) assert.ok(f > array[i - 1]); });
});

test('anti-alias filters suppress tones that would fold into bass at each stage', () => {
  const bass = 40 * rate / (size * 8);
  for (const divisor of [2, 4, 8]) {
    const stream = new SpectrumStream(3);
    stream.push(signal(size * 8 + 2048, [[rate / divisor - bass, .5]]));
    const result = stream.snapshot(size, rate)!;
    assert.ok(at(result, bass) < -85, `Aliased tone from /${divisor}: ${at(result, bass)} dBFS`);
  }
});

test('band joins preserve tone gain without applying a bass boost', () => {
  for (const edge of [2400, 4800, 9600]) for (const side of [-1, 1]) {
    const frequency = (Math.round(edge * size / rate) + side) * rate / size;
    const stream = new SpectrumStream(3);
    stream.push(signal(size * 8 + 2048, [[frequency, .1]]));
    assert.ok(Math.abs(at(stream.snapshot(size, rate)!, frequency) + 20) < .03, `${frequency} Hz gain`);
  }
});

test('packet fragmentation does not change filter phase, spectra or samples', () => {
  const input = signal(40000, [[53, .1], [11000, .03]]);
  const whole = new SpectrumStream(3), split = new SpectrumStream(3);
  whole.push(input);
  for (let offset = 0; offset < input.length;) {
    const count = Math.min(1 + offset % 517, input.length - offset);
    split.push(input.subarray(offset, offset + count)); offset += count;
  }
  assert.deepEqual(split.snapshot(size, rate), whole.snapshot(size, rate));
});

test('warming, gap reset and changing stages never reuse old filtered history', () => {
  const stream = new SpectrumStream(3);
  stream.push(signal(size - 1, [[1000, .1]]));
  assert.equal(stream.snapshot(size, rate), null);
  stream.push(new Float32Array([0]));
  assert.equal(stream.snapshot(size, rate)!.effectiveDecimations, 0);
  stream.push(new Float32Array(40000));
  assert.equal(stream.snapshot(size, rate)!.effectiveDecimations, 3);
  stream.clear();
  assert.equal(stream.snapshot(size, rate), null);
  stream.push(new Float32Array(40000));
  assert.ok(stream.snapshot(size, rate)!.analysis.spectrumDb.every(value => value === -160));
  stream.configure(5);
  assert.equal(stream.snapshot(1024, rate), null);
  stream.push(signal(36000, [[46.875, .1]]));
  assert.equal(stream.snapshot(1024, rate)!.effectiveDecimations, 5);
  stream.configure(0);
  stream.push(signal(size, [[1000, .1]]));
  assert.equal(stream.snapshot(size, rate)!.effectiveDecimations, 0);
});

test('decimation settings preserve zero, restore defaults and reject invalid runtime sizes', () => {
  assert.equal(restoreDecimations(0), 0);
  assert.equal(restoreDecimations(5), 5);
  for (const invalid of [null, undefined, -1, 6, 2.5, '3', NaN]) assert.equal(restoreDecimations(invalid), 3);
  const stream = new SpectrumStream(0);
  assert.throws(() => stream.configure(6));
  assert.throws(() => stream.snapshot(65536, rate));
  assert.throws(() => stream.snapshot(1000, rate));
  assert.throws(() => stream.snapshot(size, 0));
});
