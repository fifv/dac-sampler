// Read-only end-to-end probe through the running Go bridge (Node 22.18+).
// Usage: node tools/check-stream.mjs [seconds] [ws://127.0.0.1:18787/ws]
import { PacketDecoder } from '../frontend/src/protocol.ts';
import { SampleRing, analyze } from '../frontend/src/dsp.ts';
const frontendDecoder = new PacketDecoder();
const rings = [new SampleRing(4096), new SampleRing(4096)];
let frontendRate = 0;
const seconds = Number(process.argv[2] ?? 15);
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw Error('Invalid duration');
const ws = new WebSocket(process.argv[3] ?? 'ws://127.0.0.1:18787/ws');
ws.binaryType = 'arraybuffer';
let pending = Buffer.alloc(0), previous = null, packets = 0, frames = 0, gaps = 0, skipped = 0;
let received = 0, lastStatus, maxOverruns = 0;
const rates = new Set(), peaks = [0, 0], squares = [0, 0], minima = [Infinity, Infinity], maxima = [-Infinity, -Infinity];
let session;
ws.onmessage = ({data}) => {
  if (typeof data === 'string') {
    lastStatus = JSON.parse(data);
    if (lastStatus.sessionId !== session || lastStatus.state !== 'connected') {
      pending = Buffer.alloc(0); previous = null; session = lastStatus.sessionId;
      frontendDecoder.reset(); rings.forEach(ring => ring.clear());
    }
    return;
  }
  received += data.byteLength;
  for (const packet of frontendDecoder.push(new Uint8Array(data))) {
    frontendRate = packet.sampleRate;
    if (packet.discontinuity) rings.forEach(ring => ring.clear());
    packet.samples.forEach((samples, channel) => rings[channel].push(samples));
  }
  pending = Buffer.concat([pending, Buffer.from(data)]);
  while (pending.length >= 32) {
    if (pending.toString('ascii', 0, 4) !== 'DSMP') { pending = pending.subarray(1); skipped++; continue; }
    const format = pending[5], channels = pending[6], rate = pending.readUInt32LE(8), count = pending.readUInt32LE(24);
    if (pending[4] !== 1 || pending[7] !== 32 || ![1,2].includes(format) || ![1,2].includes(channels) || rate < 8000 || rate > 192000 || !count || count > 4096) {
      pending = pending.subarray(1); skipped++; continue;
    }
    const width = format === 1 ? 3 : 4, size = 32 + count * channels * width;
    if (pending.length < size) break;
    const seq = pending.readUInt32LE(12), first = pending.readBigUInt64LE(16), overruns = pending.readUInt32LE(28);
    if (previous && (seq !== ((previous.seq + 1) >>> 0) || first !== previous.first + BigInt(previous.count))) gaps++;
    previous = {seq, first, count};
    rates.add(rate); maxOverruns = Math.max(maxOverruns, overruns);
    for (let i = 0; i < count; ++i) for (let ch = 0; ch < channels; ++ch) {
      const raw = pending.readIntLE(32 + (i * channels + ch) * width, width);
      const sample = raw / (format === 1 ? 8388608 : 2147483648);
      peaks[ch] = Math.max(peaks[ch], Math.abs(sample)); squares[ch] += sample * sample;
      minima[ch] = Math.min(minima[ch], raw); maxima[ch] = Math.max(maxima[ch], raw);
    }
    packets++; frames += count;
    pending = pending.subarray(size);
  }
};
ws.onerror = error => { console.error('WebSocket failed:', error.message); process.exitCode = 1; };
setTimeout(() => {
  ws.close();
  const db = value => value > 0 ? 20 * Math.log10(value) : null;
  console.log(JSON.stringify({seconds, received, packets, frames, sampleRates: [...rates], gaps, skippedBytes: skipped,
    maxOverruns, peakDbFS: peaks.map(db), rmsDbFS: squares.map(x => db(Math.sqrt(x / frames))),
    minimumRaw: minima, maximumRaw: maxima, frontendDecoder: frontendDecoder.stats,
    frontendAnalysis: rings.map(ring => {
      if (ring.length < 4096) return null;
      const {rmsDb, peakDb, dominantFrequency, clippedSamples} = analyze(ring.latest(4096), frontendRate);
      return {rmsDb, peakDb, dominantFrequency, clippedSamples};
    }), lastStatus}, null, 2));
  if (!packets || gaps || skipped || !frontendDecoder.stats.packets || frontendDecoder.stats.invalidHeaders) process.exitCode = 1;
}, seconds * 1000);
