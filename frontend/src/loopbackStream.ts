import { SpectrumStream } from './multirate';

export function decodeLoopback(data: ArrayBuffer) {
  const view = new DataView(data);
  if (data.byteLength < 20 || view.getUint32(0, true) !== 0x31504f4c) throw new Error('Invalid PC loopback packet');
  const rate = view.getUint32(4, true), channels = view.getUint16(8, true), flags = view.getUint16(10, true);
  const frames = view.getUint32(12, true), sequence = view.getUint32(16, true);
  if (rate < 8000 || rate > 384000 || channels < 1 || channels > 8 || frames < 1 || frames > 65536 || flags > 3 || data.byteLength !== 20 + frames * channels * 4)
    throw new Error('Unsupported PC loopback format');
  // The workbench displays the first two channels of a multichannel endpoint.
  const samples = Array.from({ length: Math.min(channels, 2) }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
    const value = view.getFloat32(20 + (i * channels + c) * 4, true);
    if (!Number.isFinite(value)) throw new Error('Invalid PC loopback sample');
    if (c < samples.length) samples[c][i] = value;
  }
  return { rate, channels, flags, sequence, samples };
}

/** Kept separate from MCU rings and measurement runners by construction. */
export class LoopbackStream {
  rate = 0;
  channels = 0;
  private sequence: number | null = null;
  private rings: SpectrumStream[];
  constructor(decimations: number) { this.rings = [new SpectrumStream(decimations), new SpectrumStream(decimations)]; }
  configure(decimations: number) { this.rings.forEach(ring => ring.configure(decimations)); }
  clear() { this.rings.forEach(ring => ring.clear()); this.rate = 0; this.channels = 0; this.sequence = null; }
  push(data: ArrayBuffer) {
    const packet = decodeLoopback(data);
    if ((packet.flags & 1) || packet.rate !== this.rate || packet.channels !== this.channels || (this.sequence !== null && packet.sequence !== ((this.sequence + 1) >>> 0))) this.clear();
    this.rate = packet.rate; this.channels = packet.channels; this.sequence = packet.sequence;
    packet.samples.forEach((samples, i) => this.rings[i].push(samples));
  }
  waveform(channel: number) {
    return this.rate && channel >= 0 && channel < Math.min(this.channels, 2) ? this.rings[channel].waveform(this.rate) : null;
  }
  snapshot(channel: number, fftSize: number, waveformMs = 0) {
    return this.rate && channel >= 0 && channel < Math.min(this.channels, 2) ? this.rings[channel].snapshot(fftSize, this.rate, waveformMs) : null;
  }
}
