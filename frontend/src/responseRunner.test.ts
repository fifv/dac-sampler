import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResponseRunner, defaultSweep, restoreSweep } from './responseRunner';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';

class FakeAudio {
  sampleRate: number | null = 48000;
  onRouteLost: ((message: string) => void) | null = null;
  settings: GeneratorSettings = { wave: 'sine', frequency: 1000, level: -30, muted: true };
  stops = 0;
  starts: GeneratorSettings[] = [];
  pending: (() => void) | null = null;
  delay = false;
  async start(settings: GeneratorSettings, _sink: string) {
    this.settings = settings; this.starts.push(settings);
    if (this.delay) await new Promise<void>(resolve => { this.pending = resolve; });
  }
  update(settings: GeneratorSettings) { this.settings = settings; }
  async stop() { this.stops++; this.settings = { ...this.settings, muted: true }; }
}
const shortSweep = { ...defaultSweep, startHz: 1000, endHz: 4000, points: 5 };
function source() {
  let first = 0;
  return (frequency: number, amplitude = .05): SamplePacket => {
    const samples = Float32Array.from({ length: 256 }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * (first + i) / 48000));
    const packet: SamplePacket = { sampleRate: 48000, channels: 2, frameCount: 256,
      sequence: first / 256, firstSampleIndex: BigInt(first), overrunCount: 0,
      format: 1, discontinuity: false, samples: [samples, samples] };
    first += 256; return packet;
  };
}

test('capture-driven sweep measures a low-pass response, normalizes, and stops output', async () => {
  const audio = new FakeAudio();
  const runner = new ResponseRunner(() => {}, audio);
  await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  assert.equal(audio.starts[0].muted, true, 'route/sample-rate checks happen before audible output');
  const packet = source();
  for (let i = 0; i < 2000 && runner.state.active; ++i) {
    const frequency = audio.settings.frequency;
    const amplitude = .05 / Math.sqrt(1 + (frequency / 2000) ** 2);
    runner.feed(packet(frequency * 1.001, amplitude));
  }
  assert.equal(runner.state.phase, 'Complete');
  assert.equal(runner.state.rows.length, 5);
  for (const row of runner.state.rows) {
    const expected = 20 * Math.log10(Math.sqrt(1 + .5 ** 2) / Math.sqrt(1 + (row.frequencyHz / 2000) ** 2));
    assert.ok(Math.abs(row.responseDb! - expected) < .02, `${row.frequencyHz}: ${row.responseDb} != ${expected}`);
  }
  assert.equal(audio.stops, 1);
  assert.equal(audio.settings.muted, true);
});

test('wrong or settling tone cannot advance the sweep; three stable windows are needed', async () => {
  const audio = new FakeAudio(); const runner = new ResponseRunner(() => {}, audio);
  await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  const packet = source();
  for (let i = 0; i < 64; ++i) runner.feed(packet(1500));
  assert.equal(runner.state.progress, 0);
  for (let i = 0; i < 47; ++i) runner.feed(packet(1000));
  assert.equal(runner.state.progress, 0);
  runner.feed(packet(1000));
  assert.equal(runner.state.progress, 1);
  runner.cancel();
});

test('reference is measured first and the first bass point is plotted without a line across unmeasured tones', async () => {
  const audio = new FakeAudio(), runner = new ResponseRunner(() => {}, audio);
  await runner.start(defaultSweep, 'headphones', 'Realtek', 48000);
  assert.equal(audio.settings.frequency, 1000);
  assert.match(runner.state.phase, /reference/);
  const packet = source();
  // The startup reference is 0.45 dB low. Its later in-order measurement
  // must replace the provisional point and renormalize the entire trace.
  for (let i = 0; i < 48; i++) runner.feed(packet(1000,.05*10**(-.45/20)));
  assert.equal(runner.state.progress, 1);
  assert.equal(runner.state.rows[0].responseDb, 0);
  assert.equal(audio.settings.frequency, 20);
  for (let i = 0; i < 384; i++) runner.feed(packet(20));
  assert.equal(runner.state.progress, 2);
  assert.equal(runner.state.rows[1].frequencyHz, 20);
  assert.ok(Math.abs(runner.state.rows[1].responseDb!-.45) < .01);
  assert.equal(runner.state.rows[0].connectToPrevious, false);
  for (let i = 0; i < 6000 && runner.state.active; i++) runner.feed(packet(audio.settings.frequency));
  assert.equal(runner.state.phase, 'Complete');
  assert.equal(runner.state.rows.filter(row => row.frequencyHz === 1000).length, 1);
  assert.equal(runner.state.rows.length, 32);
  assert.ok(runner.state.rows.every(row=>Math.abs(row.responseDb!)<.02));
  assert.ok(runner.state.rows.every(row => row.connectToPrevious && Number.isFinite(row.responseDb)));
});

test('clipping, packet loss, rate changes, and route loss invalidate an active sweep', async () => {
  for (const fault of ['clip', 'gap', 'index', 'rate', 'route'] as const) {
    const audio = new FakeAudio(); const runner = new ResponseRunner(() => {}, audio);
    await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
    const next = source(); runner.feed(next(1000));
    const packet = next(1000);
    if (fault === 'clip') packet.samples[0][0] = 1;
    if (fault === 'gap') packet.discontinuity = true;
    if (fault === 'index') packet.firstSampleIndex += 256n;
    if (fault === 'rate') packet.sampleRate = 44100;
    if (fault === 'route') audio.onRouteLost?.('Output removed'); else runner.feed(packet);
    assert.equal(runner.state.phase, 'Failed', fault);
    assert.equal(audio.settings.muted, true, fault);
    assert.equal(runner.state.rows.length, 0);
  }
});

test('capture stall and tone timeout stop output without waiting forever', async () => {
  let now = 0;
  const audio = new FakeAudio(); const runner = new ResponseRunner(() => {}, audio, () => now);
  await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  now = 1501; runner.watch();
  assert.equal(runner.state.phase, 'Failed');
  assert.match(runner.state.error, /capture stopped/i);
  await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  const next = source();
  for (let i = 0; i < 11; ++i) { now += 1000; runner.feed(next(0, 0)); runner.watch(); }
  assert.match(runner.state.error, /No stable/);
  assert.equal(audio.settings.muted, true);
});

test('cancelling pending output setup never unmutes after routing resolves', async () => {
  const audio = new FakeAudio(); audio.delay = true;
  const runner = new ResponseRunner(() => {}, audio);
  const starting = runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  runner.cancel(); audio.pending!(); await starting;
  assert.equal(runner.state.phase, 'Cancelled');
  assert.equal(audio.settings.muted, true);
});

test('settings restore safely and output Nyquist validation remains silent', async () => {
  assert.deepEqual(restoreSweep(undefined), defaultSweep);
  assert.equal(restoreSweep({ levelDbFS: NaN }).levelDbFS, -30);
  const audio = new FakeAudio(); audio.sampleRate = 8000;
  const runner = new ResponseRunner(() => {}, audio);
  await runner.start(shortSweep, 'headphones', 'Realtek', 48000);
  assert.equal(runner.state.phase, 'Failed');
  assert.equal(audio.settings.muted, true);
});
