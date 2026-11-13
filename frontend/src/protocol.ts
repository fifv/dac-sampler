/** DSMP v1 byte-stream decoder. See docs/protocol.md; no DSP belongs in Go. */
export interface SamplePacket {
  sampleRate: number;
  channels: number;
  frameCount: number;
  sequence: number;
  firstSampleIndex: bigint;
  overrunCount: number;
  format: 1 | 2;
  samples: Float32Array[];
  discontinuity: boolean;
}

export interface DecoderStats {
  packets: number;
  discardedBytes: number;
  invalidHeaders: number;
  sequenceGaps: number;
  sampleIndexGaps: number;
  overruns: number;
  formatChanges: number;
}

export const MAX_PACKET_BYTES = 32 + 4096 * 2 * 4;
const MAGIC = [0x44, 0x53, 0x4d, 0x50];
const U64_MASK = (1n << 64n) - 1n;

function newStats(): DecoderStats {
  return { packets: 0, discardedBytes: 0, invalidHeaders: 0, sequenceGaps: 0,
    sampleIndexGaps: 0, overruns: 0, formatChanges: 0 };
}

/** Owns a bounded partial packet; returned packets own their sample arrays. */
export class PacketDecoder {
  private readonly buffer = new Uint8Array(MAX_PACKET_BYTES);
  private used = 0;
  private counters = newStats();
  private previous: Omit<SamplePacket, 'samples' | 'discontinuity'> | null = null;
  private resyncPending = false;

  get stats(): Readonly<DecoderStats> { return { ...this.counters }; }
  get bufferedBytes(): number { return this.used; }

  /** Call on transport/session loss; partial bytes and continuity are invalid. */
  reset(): void {
    this.used = 0;
    this.counters = newStats();
    this.previous = null;
    this.resyncPending = false;
  }

  push(chunk: Uint8Array): SamplePacket[] {
    const packets: SamplePacket[] = [];
    // Never concatenate an unbounded WebSocket message into the partial buffer.
    for (let position = 0; position < chunk.length;) {
      const count = Math.min(chunk.length - position, this.buffer.length - this.used);
      this.buffer.set(chunk.subarray(position, position + count), this.used);
      this.used += count;
      position += count;
      this.drain(packets);
    }
    return packets;
  }

  private drain(packets: SamplePacket[]): void {
    let offset = 0;
    while (this.used - offset >= 4) {
      if (!MAGIC.every((byte, index) => this.buffer[offset + index] === byte)) {
        offset++;
        this.counters.discardedBytes++;
        this.resyncPending = true;
        continue;
      }
      if (this.used - offset < 32) break;
      const view = new DataView(this.buffer.buffer, offset, this.used - offset);
      const format = view.getUint8(5);
      const channels = view.getUint8(6);
      const sampleRate = view.getUint32(8, true);
      const frameCount = view.getUint32(24, true);
      if (view.getUint8(4) !== 1 || view.getUint8(7) !== 32
          || (format !== 1 && format !== 2) || (channels !== 1 && channels !== 2)
          || sampleRate < 8000 || sampleRate > 192000 || frameCount < 1 || frameCount > 4096) {
        offset++;
        this.counters.invalidHeaders++;
        this.counters.discardedBytes++;
        this.resyncPending = true;
        continue;
      }
      const bytesPerSample = format === 1 ? 3 : 4;
      const packetLength = 32 + frameCount * channels * bytesPerSample;
      if (view.byteLength < packetLength) break;
      const header = {
        sampleRate, channels, frameCount, format,
        sequence: view.getUint32(12, true),
        firstSampleIndex: view.getBigUint64(16, true),
        overrunCount: view.getUint32(28, true),
      } as const;
      let discontinuity = this.resyncPending;
      this.resyncPending = false;
      if (this.previous) {
        const previous = this.previous;
        if (header.sequence !== ((previous.sequence + 1) >>> 0)) {
          this.counters.sequenceGaps++;
          discontinuity = true;
        }
        if (header.firstSampleIndex !== ((previous.firstSampleIndex + BigInt(previous.frameCount)) & U64_MASK)) {
          this.counters.sampleIndexGaps++;
          discontinuity = true;
        }
        if (header.sampleRate !== previous.sampleRate || header.channels !== previous.channels
            || header.format !== previous.format) {
          this.counters.formatChanges++;
          discontinuity = true;
        }
        const overruns = (header.overrunCount - previous.overrunCount) >>> 0;
        this.counters.overruns += overruns;
        discontinuity ||= overruns !== 0;
      } else {
        this.counters.overruns += header.overrunCount;
        discontinuity ||= header.overrunCount !== 0;
      }
      const samples = Array.from({ length: channels }, () => new Float32Array(frameCount));
      let cursor = 32;
      for (let frame = 0; frame < frameCount; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          let value: number;
          if (format === 1) {
            // Shift through int32 to sign extend a packed little-endian int24.
            value = ((view.getUint8(cursor) | view.getUint8(cursor + 1) << 8
              | view.getUint8(cursor + 2) << 16) << 8) >> 8;
            samples[channel]![frame] = value / 8388608;
          } else {
            samples[channel]![frame] = view.getInt32(cursor, true) / 2147483648;
          }
          cursor += bytesPerSample;
        }
      }
      packets.push({ ...header, samples, discontinuity });
      this.previous = header;
      this.counters.packets++;
      offset += packetLength;
    }
    if (offset) {
      this.buffer.copyWithin(0, offset, this.used);
      this.used -= offset;
    }
  }
}
