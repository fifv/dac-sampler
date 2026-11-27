import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_PACKET_BYTES, PacketDecoder } from './protocol.ts';
import { SpectrumStream } from './multirate';

interface PacketOptions {
  format?: 1 | 2;
  channels?: 1 | 2;
  sampleRate?: number;
  sequence?: number;
  firstSampleIndex?: bigint;
  overrunCount?: number;
  values?: number[];
}

function packet(options: PacketOptions = {}): Uint8Array {
  const format = options.format ?? 1;
  const channels = options.channels ?? 2;
  const values = options.values ?? [-8388608, 8388607, -1, 0];
  const frames = values.length / channels;
  const width = format === 1 ? 3 : 4;
  const bytes = new Uint8Array(32 + values.length * width);
  const view = new DataView(bytes.buffer);
  bytes.set([0x44, 0x53, 0x4d, 0x50, 1, format, channels, 32]);
  view.setUint32(8, options.sampleRate ?? 48000, true);
  view.setUint32(12, options.sequence ?? 0, true);
  view.setBigUint64(16, options.firstSampleIndex ?? 0n, true);
  view.setUint32(24, frames, true);
  view.setUint32(28, options.overrunCount ?? 0, true);
  values.forEach((value, index) => {
    const offset = 32 + index * width;
    if (format === 2) view.setInt32(offset, value, true);
    else {
      bytes[offset] = value & 255;
      bytes[offset + 1] = (value >> 8) & 255;
      bytes[offset + 2] = (value >> 16) & 255;
    }
  });
  return bytes;
}

function concatenate(...chunks: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

test('packed signed 24-bit stereo boundaries decode in channel order', () => {
  const decoder = new PacketDecoder();
  const [decoded] = decoder.push(packet());
  assert.ok(decoded);
  assert.deepEqual(Array.from(decoded.samples[0]!), [-1, -1 / 8388608]);
  assert.deepEqual(Array.from(decoded.samples[1]!), [8388607 / 8388608, 0]);
  assert.equal(decoded.sampleRate, 48000);
  assert.equal(decoded.firstSampleIndex, 0n);
  assert.equal(decoded.discontinuity, false);
  assert.equal(decoder.bufferedBytes, 0);
});

test('signed 32-bit PCM normalization and sample indices above JS safe integers', () => {
  const decoder = new PacketDecoder();
  const [decoded] = decoder.push(packet({ format: 2, values: [-2147483648, 1073741824, -256, 0],
    firstSampleIndex: 9007199254740999n }));
  assert.ok(decoded);
  assert.deepEqual(Array.from(decoded.samples[0]!), [-1, -1 / 8388608]);
  assert.deepEqual(Array.from(decoded.samples[1]!), [0.5, 0]);
  assert.equal(decoded.firstSampleIndex, 9007199254740999n);
});

test('every packet split point works, including header/magic/sample boundaries', () => {
  const bytes = packet();
  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new PacketDecoder();
    const decoded = [...decoder.push(bytes.subarray(0, split)), ...decoder.push(bytes.subarray(split))];
    assert.equal(decoded.length, 1, `split ${split}`);
    assert.equal(decoded[0]!.samples[0]![0], -1);
    assert.equal(decoder.bufferedBytes, 0);
  }
});

test('a ported 16-bit mono ADC feeds the analyzer at its advertised 44.1 kHz rate', () => {
  const decoder = new PacketDecoder();
  const analyzer = new SpectrumStream(0);
  const rate = 44100;
  const tone = 1000;
  const frames = 127;
  let observedRate = 0;
  for (let sequence = 0; sequence < 34; sequence++) {
    const first = sequence * frames;
    const values = Array.from({ length: frames }, (_, i) =>
      Math.round(16384 * Math.sin(2 * Math.PI * tone * (first + i) / rate)) * 65536);
    const bytes = packet({ format: 2, channels: 1, sampleRate: rate, firstSampleIndex: BigInt(first), sequence, values });
    for (let pos = 0; pos < bytes.length; pos += 64) {
      for (const decoded of decoder.push(bytes.subarray(pos, pos + 64))) {
        assert.equal(decoded.samples.length, 1);
        assert.equal(decoded.discontinuity, false);
        observedRate = decoded.sampleRate;
        analyzer.push(decoded.samples[0]!);
      }
    }
  }
  assert.equal(decoder.stats.packets, 34);
  const result = analyzer.snapshot(4096, observedRate)!;
  assert.ok(Math.abs(result.analysis.dominantFrequency! - tone) < 2);
  assert.ok(Math.abs(Math.max(...result.samples) - .5) < .001);
});

test('one-byte chunks and multiple packets in one chunk retain continuity', () => {
  const bytes = concatenate(packet(), packet({ sequence: 1, firstSampleIndex: 2n }));
  for (const chunkSize of [1, 7, bytes.length]) {
    const decoder = new PacketDecoder();
    const output = [];
    for (let i = 0; i < bytes.length; i += chunkSize) output.push(...decoder.push(bytes.subarray(i, i + chunkSize)));
    assert.equal(output.length, 2);
    assert.equal(output[1]!.discontinuity, false);
    assert.equal(decoder.stats.sequenceGaps, 0);
  }
});

test('invalid fields are rejected and decoder resynchronizes', () => {
  for (const field of ['version', 'format', 'channels', 'headerLength', 'rate', 'frames']) {
    const invalid = packet();
    const view = new DataView(invalid.buffer);
    if (field === 'version') invalid[4] = 2;
    if (field === 'format') invalid[5] = 8;
    if (field === 'channels') invalid[6] = 3;
    if (field === 'headerLength') invalid[7] = 20;
    if (field === 'rate') view.setUint32(8, 1000000, true);
    if (field === 'frames') view.setUint32(24, 0xffffffff, true);
    const decoder = new PacketDecoder();
    const output = decoder.push(concatenate(new Uint8Array([1, 2, 3]), invalid, packet()));
    assert.equal(output.length, 1, field);
    assert.equal(decoder.stats.invalidHeaders, 1, field);
    assert.equal(output[0]!.discontinuity, true);
    assert.equal(decoder.stats.discardedBytes, 3 + invalid.length);
  }
});

test('long junk and maximum-size packets never enlarge the partial buffer', () => {
  const decoder = new PacketDecoder();
  decoder.push(new Uint8Array(2_000_000).fill(0x44));
  assert.ok(decoder.bufferedBytes <= 3);
  const bytes = packet({ format: 2, values: Array.from({ length: 8192 }, (_, i) => i * 256) });
  assert.equal(bytes.length, MAX_PACKET_BYTES);
  assert.equal(decoder.push(bytes.subarray(0, bytes.length - 1)).length, 0);
  assert.ok(decoder.bufferedBytes < MAX_PACKET_BYTES);
  const [decoded] = decoder.push(bytes.subarray(bytes.length - 1));
  assert.ok(decoded);
  assert.equal(decoded.frameCount, 4096);
  assert.equal(decoded.samples[1]![4095], 8191 / 8388608);
  assert.equal(decoder.bufferedBytes, 0);
});

test('sequence, sample-index, overrun and format discontinuities are observable', () => {
  const decoder = new PacketDecoder();
  decoder.push(packet());
  const [decoded] = decoder.push(packet({ sequence: 3, firstSampleIndex: 10n, overrunCount: 2, sampleRate: 96000 }));
  assert.ok(decoded?.discontinuity);
  assert.equal(decoder.stats.sequenceGaps, 1);
  assert.equal(decoder.stats.sampleIndexGaps, 1);
  assert.equal(decoder.stats.overruns, 2);
  assert.equal(decoder.stats.formatChanges, 1);
});

test('unsigned sequence/index/counter wrapping remains continuous', () => {
  const decoder = new PacketDecoder();
  decoder.push(packet({ channels: 1, values: [1], sequence: 0xffffffff,
    firstSampleIndex: (1n << 64n) - 1n, overrunCount: 0xffffffff }));
  const [decoded] = decoder.push(packet({ channels: 1, values: [1], sequence: 0,
    firstSampleIndex: 0n, overrunCount: 0 }));
  assert.ok(decoded);
  assert.equal(decoder.stats.sequenceGaps, 0);
  assert.equal(decoder.stats.sampleIndexGaps, 0);
  assert.equal(decoder.stats.overruns, 0x100000000);
  assert.equal(decoded.discontinuity, true); // one new MCU overrun, wrapping counter
});

test('reset drops partial packet and continuity/statistics from prior session', () => {
  const decoder = new PacketDecoder();
  decoder.push(packet({ sequence: 9 }));
  decoder.push(packet().subarray(0, 35));
  decoder.reset();
  assert.equal(decoder.bufferedBytes, 0);
  assert.equal(decoder.stats.packets, 0);
  const [decoded] = decoder.push(packet());
  assert.ok(decoded);
  assert.equal(decoded.discontinuity, false);
});
