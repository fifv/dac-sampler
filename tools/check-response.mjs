// Hardware verification of the actual frontend controller/DSP. Output alone is
// supplied by a named WASAPI test adapter, because it does not require browser UI.
// Run: frontend/node_modules/.bin/tsx tools/check-response.mjs "Headphones (2- Realtek(R) Audio)"
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { ResponseRunner, defaultSweep } from '../frontend/src/responseRunner.ts';
import { PacketDecoder } from '../frontend/src/protocol.ts';
import { SampleRing, amplitudeDb } from '../frontend/src/dsp.ts';
import { windowSizeForFrequency } from '../frontend/src/responseDsp.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  rate: { type: 'string' }, exclusive: { type: 'boolean' }, 'auto-convert': { type: 'boolean' },
  level: { type: 'string' }, channel: { type: 'string' },
} });
const output = positionals[0];
if (!output) throw Error('An exact named WASAPI output is required');
const settings = { ...defaultSweep, levelDbFS: Number(values.level ?? defaultSweep.levelDbFS), channel: Number(values.channel ?? 0) };
const outputArgs = ['--output', output];
if (values.rate) outputArgs.push('--rate', values.rate);
if (values.exclusive) outputArgs.push('--exclusive');
if (values['auto-convert']) outputArgs.push('--auto-convert');
const sampleRings = [new SampleRing(65536), new SampleRing(65536)];
const rmsChecks = [];
let outputMetadata;
let child, watchdog, finished, latestPacket, lastProgress = -1;
const socket = new WebSocket('ws://127.0.0.1:18787/ws');
socket.binaryType = 'arraybuffer';
const decoder = new PacketDecoder();
const audio = {
  sampleRate: null, onRouteLost: null,
  async start(settings) {
    child = spawn('uv', ['run','--with','numpy','--with','sounddevice','python','tools/sweep-output.py',...outputArgs], { stdio:['pipe','pipe','inherit'] });
    child.stdin.on('error', error => this.onRouteLost?.(error.message));
    await new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.once('line', line => {
        const ready = JSON.parse(line); outputMetadata = ready; this.sampleRate = ready.sampleRate;
        console.error(JSON.stringify(ready)); resolve();
      });
      child.once('error', reject);
      child.once('exit', code => {
        if (code) reject(Error(`Output helper exited ${code}`));
        this.onRouteLost?.('Output helper exited');
      });
    });
    this.update(settings);
  },
  update(settings) { if (child?.stdin.writable) child.stdin.write(JSON.stringify(settings)+'\n'); },
  async stop() { if (child?.stdin.writable && !child.stdin.writableEnded) child.stdin.end(JSON.stringify({stop:true})+'\n'); },
};
const runner = new ResponseRunner(state => {
  if (state.progress !== lastProgress) {
    lastProgress = state.progress; console.error(`${state.phase}: ${state.progress}/${state.total}, ${state.currentHz} Hz`);
    if (state.progress && latestPacket) {
      const n = windowSizeForFrequency(state.currentHz, latestPacket.sampleRate);
      const channels = sampleRings.slice(0, latestPacket.channels).map(ring => {
        const samples = ring.latest(n);
        let sum = 0, squares = 0, peak = 0;
        for (const value of samples) { sum += value; squares += value * value; peak = Math.max(peak, Math.abs(value)); }
        const acPower = Math.max(0, squares / samples.length - (sum / samples.length) ** 2);
        return { acPeakEquivalentDbFS: amplitudeDb(Math.sqrt(2 * acPower)), rmsDbFS: amplitudeDb(Math.sqrt(squares / samples.length)), peakDbFS: amplitudeDb(peak) };
      });
      rmsChecks.push({ frequencyHz: state.currentHz, frames: n, channels });
    }
  }
  if (!state.active && state.phase !== 'Ready') finished?.(state);
}, audio);
let session;
socket.onmessage = ({data}) => {
  if (typeof data === 'string') {
    const status = JSON.parse(data);
    if (session !== status.sessionId || status.state !== 'connected') {
      decoder.reset(); runner.fail('CDC session changed during sweep'); session = status.sessionId;
    }
    return;
  }
  for (const packet of decoder.push(new Uint8Array(data))) {
    latestPacket = packet;
    if (packet.discontinuity) sampleRings.forEach(ring => ring.clear());
    packet.samples.forEach((samples, index) => sampleRings[index].push(samples));
    runner.feed(packet);
  }
};
socket.onerror = () => runner.fail('WebSocket failed');
try {
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (latestPacket) { clearInterval(timer); resolve(); }
      else if (Date.now()-start>5000) { clearInterval(timer); reject(Error('No live capture')); }
    },50);
  });
  const done = new Promise(resolve => { finished = resolve; });
  watchdog = setInterval(() => runner.watch(), 200);
  await runner.start(settings, 'native-test-explicit-endpoint', output, latestPacket.sampleRate);
  const result = await done;
  const reference = rmsChecks.find(row => row.frequencyHz === 1000);
  console.log(JSON.stringify({ ...result, decoder: decoder.stats, outputMetadata,
    rmsChecks: rmsChecks.map(row => ({ ...row, channels: row.channels.map((ch, i) => ({ ...ch,
      responseDb: reference ? ch.acPeakEquivalentDbFS - reference.channels[i].acPeakEquivalentDbFS : null })) })),
    outputAdapter: 'native WASAPI (Web Audio routing not exercised)' },null,2));
  if (result.phase !== 'Complete') process.exitCode = 1;
} finally {
  clearInterval(watchdog); runner.cancel(); await audio.stop(); socket.close();
}
