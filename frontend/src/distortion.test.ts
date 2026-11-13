import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureDistortionBlock, summarizeDistortion } from './distortionDsp';
import { DistortionRunner, defaultDistortion, restoreDistortion } from './distortionRunner';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';

function signal(hz: number, h2 = 0, h3 = 0, noise = 0, length = 65536, start = 0) {
  let seed = 7632;
  return Float32Array.from({ length }, (_, i) => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    const phase = 2 * Math.PI * hz * (i + start) / 48000;
    return .2 * (Math.sin(phase + .37) + h2 * Math.sin(2 * phase + 1.2) + h3 * Math.cos(3 * phase - .1)) + noise * (seed / 2 ** 32 - .5) + .017;
  });
}
test('noncoherent clock-offset capture recovers known H2, H3 and RSS THD', () => {
  const result = summarizeDistortion([measureDistortionBlock(signal(1001.23, .01, .002), 48000, 1000)]);
  assert.ok(Math.abs(result.frequencyHz - 1001.23) < .0001);
  assert.ok(Math.abs(result.harmonics[0].relativeDb + 40) < .015);
  assert.ok(Math.abs(result.harmonics[1].relativeDb - 20 * Math.log10(.002)) < .015);
  assert.ok(Math.abs(result.thdPercent - 100 * Math.hypot(.01, .002)) < .001);
  assert.equal(result.resolved, true);
});
test('bass non-integer cycles do not leak a pure fundamental into apparent harmonics', () => {
  const r = summarizeDistortion([measureDistortionBlock(signal(20.057), 48000, 20)]);
  assert.ok(r.thdDb < -105, `${r.thdDb} dB`);
});
test('weak harmonics below local noise are unresolved', () => {
  const r = summarizeDistortion([measureDistortionBlock(signal(997, 1e-7, 0, .001), 48000, 997)]);
  assert.equal(r.resolved, false);
  assert.ok(r.harmonics.every(h => !h.resolved));
});
test('harmonic bandwidth excludes ultrasonic orders and rejects clipping and wrong tones', () => {
  const r = summarizeDistortion([measureDistortionBlock(signal(4999.3, .005), 48000, 5000)]);
  assert.deepEqual(r.harmonics.map(h => h.order), [2, 3, 4]);
  const clipped = signal(1000); clipped[100] = 1;
  assert.throws(() => measureDistortionBlock(clipped, 48000, 1000), /unclipped/);
  assert.throws(() => measureDistortionBlock(signal(1200), 48000, 1000), /match/);
});

class FakeAudio {
  sampleRate: number | null = 48000;
  onRouteLost: ((message: string) => void) | null = null;
  settings: GeneratorSettings = { wave: 'sine', frequency: 1000, level: -14, muted: true };
  starts: GeneratorSettings[] = [];
  pending: (() => void) | null = null;
  delay = false;
  async start(settings: GeneratorSettings, _sink: string) {
    this.settings = settings; this.starts.push(settings);
    if (this.delay) await new Promise<void>(resolve => { this.pending = resolve; });
  }
  update(settings: GeneratorSettings) { this.settings = settings; }
  async stop() { this.settings = { ...this.settings, muted: true }; }
}
function packetSource(hz = 1000, h2 = .001) {
  let first = 0;
  return (): SamplePacket => {
    const samples = signal(hz, h2, 0, 0, 256, first);
    const packet: SamplePacket = { sampleRate: 48000, channels: 2, frameCount: 256, sequence: first / 256,
      firstSampleIndex: BigInt(first), overrunCount: 0, format: 1, discontinuity: false, samples: [new Float32Array(256), samples] };
    first += 256; return packet;
  };
}
test('runner selects ADC and playback channels, averages blocks, stops and records result', async () => {
  const audio = new FakeAudio(), runner = new DistortionRunner(() => {}, audio);
  await runner.start({ ...defaultDistortion, channel: 1, outputChannel: 'right', blocks: 2 }, 'named', 'Test output', 48000);
  assert.equal(audio.starts[0].muted, true);
  assert.equal(audio.settings.outputChannel, 'right');
  const packet = packetSource();
  for (let i = 0; i < 1000 && runner.state.active; i++) runner.feed(packet());
  assert.equal(runner.state.phase, 'Complete');
  assert.equal(runner.state.result?.blocks, 2);
  assert.ok(Math.abs(runner.state.result!.thdPercent - .1) < .001);
  assert.equal(audio.settings.muted, true);
});
test('runner rejects gaps, malformed channels, clipping, rate changes and route loss', async () => {
  for (const fault of ['gap', 'index', 'channel', 'clip', 'rate', 'route']) {
    const audio = new FakeAudio(), runner = new DistortionRunner(() => {}, audio);
    await runner.start({ ...defaultDistortion, channel: 1 }, 'named', 'Test', 48000);
    const next = packetSource(); runner.feed(next()); const p = next();
    if (fault === 'gap') p.discontinuity = true;
    if (fault === 'index') p.firstSampleIndex += 1n;
    if (fault === 'channel') p.channels = 1;
    if (fault === 'clip') p.samples[1][0] = 1;
    if (fault === 'rate') p.sampleRate = 44100;
    if (fault === 'route') audio.onRouteLost?.('Disconnected'); else runner.feed(p);
    assert.equal(runner.state.phase, 'Failed', fault);
    assert.equal(audio.settings.muted, true);
    assert.equal(runner.state.result, null);
  }
});
test('timeouts and cancellation during routing remain silent', async () => {
  let now = 0;
  const audio = new FakeAudio(), runner = new DistortionRunner(() => {}, audio, () => now);
  await runner.start(defaultDistortion, 'named', 'Test', 48000);
  now = 1501; runner.watch(); assert.equal(runner.state.phase, 'Failed');
  audio.delay = true;
  const pending = runner.start(defaultDistortion, 'named', 'Test', 48000);
  runner.cancel(); audio.pending!(); await pending;
  assert.equal(audio.settings.muted, true);
  assert.equal(runner.state.phase, 'Cancelled');
  assert.deepEqual(restoreDistortion(undefined), defaultDistortion);
  assert.equal(restoreDistortion({ frequencyHz: NaN }).frequencyHz, 1000);
});

test('invalid configuration and insufficient capture bandwidth never unmute', async () => {
  for (const [settings, rate] of [
    [{ ...defaultDistortion, blocks: 3 }, 48000],
    [{ ...defaultDistortion, frequencyHz: 5000 }, 8000],
  ] as const) {
    const audio = new FakeAudio(), runner = new DistortionRunner(() => {}, audio);
    await runner.start(settings, 'named', 'Test', rate);
    assert.equal(runner.state.phase, 'Failed');
    assert.equal(audio.settings.muted, true);
  }
});
test('a live stream with the wrong tone times out without publishing a result', async () => {
  let now = 0;
  const audio = new FakeAudio(), runner = new DistortionRunner(() => {}, audio, () => now);
  await runner.start({ ...defaultDistortion, channel: 1, blocks: 2 }, 'named', 'Test', 48000);
  const next = packetSource(1500);
  for (let i = 0; i < 2000 && runner.state.active; i++) {
    now += 20; runner.feed(next()); runner.watch();
  }
  assert.equal(runner.state.phase, 'Failed');
  assert.match(runner.state.error, /No stable measurement/);
  assert.equal(runner.state.result, null);
  assert.equal(audio.settings.muted, true);
});
