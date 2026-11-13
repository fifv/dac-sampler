import test from 'node:test';
import assert from 'node:assert/strict';
import { MultitoneRunner } from './multitoneRunner';
import type { MultitonePlan, MultitoneResult } from './multitoneDsp';
import type { MultitoneProcessor } from './multitoneWorkerClient';
import type { SamplePacket } from './protocol';
import type { SweepState } from './responseRunner';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settings = { startHz: 20, endHz: 3000, points: 5, levelDbFS: -30, channel: 0 };
const plan: MultitonePlan = {
  frequencies: [20, 70, 245, 1000, 3000], phases: [0, .4, 1, 2, 3],
  waveform: new Float32Array([0, 1, 0, -1]), playbackRate: 48000, captureRate: 48000,
  captureFrames: 1024, settleFrames: 17111, perTonePeak: .1, peakDbFS: -30,
  crestFactorDb: 8, durationSeconds: 1024 / 48000,
};
const goodResult = (): MultitoneResult => ({
  valid: true, reason: '', clockPpm: 23, qualityDb: 60, peakDbFS: -24,
  rows: plan.frequencies.map(frequencyHz => ({ frequencyHz, levelDbFS: -40,
    responseDb: 0, qualityDb: 60, valid: true, reason: '' })),
});
class FakeAudio {
  sampleRate: number | null = 48000;
  onRouteLost: ((message: string) => void) | null = null;
  preparation: ReturnType<typeof deferred<void>> | null = null;
  stopping: ReturnType<typeof deferred<void>> | null = null;
  playing = false;
  playCount = 0;
  stops = 0;
  requestedSink = '';
  constructor(private events: string[]) {}
  async prepare(sink: string) {
    this.requestedSink = sink; this.events.push('route');
    if (this.preparation) await this.preparation.promise;
  }
  play(samples: Float32Array, level: number) {
    assert.equal(samples, plan.waveform); assert.equal(level, settings.levelDbFS);
    this.events.push('play'); this.playCount++; this.playing = true;
  }
  async stop(immediate?: boolean) {
    assert.equal(immediate, true); this.events.push('stop'); this.stops++; this.playing = false;
    if (this.stopping) await this.stopping.promise;
  }
}
class FakeProcessor implements MultitoneProcessor {
  preparation: ReturnType<typeof deferred<MultitonePlan>> | null = null;
  analysis: ReturnType<typeof deferred<MultitoneResult>> | null = null;
  result = goodResult();
  prepared = 0;
  analyzed = 0;
  disposed = 0;
  captured: Float32Array | null = null;
  constructor(private events: string[], private audio: FakeAudio) {}
  async prepare(actual: typeof settings, playbackRate: number, captureRate: number) {
    assert.deepEqual(actual, settings); assert.equal(playbackRate, 48000); assert.equal(captureRate, 48000);
    assert.equal(this.audio.playing, false, 'worker planning must happen before stimulus starts');
    this.prepared++; this.events.push('plan');
    return this.preparation ? await this.preparation.promise : plan;
  }
  async analyze(samples: Float32Array) {
    assert.equal(this.audio.playing, false, 'stimulus must stop before worker analysis');
    this.analyzed++; this.events.push('analyze'); this.captured = samples.slice();
    return this.analysis ? await this.analysis.promise : this.result;
  }
  dispose() { this.disposed++; this.events.push('dispose'); }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function harness() {
  const events: string[] = [], states: SweepState[] = [];
  const audio = new FakeAudio(events), processor = new FakeProcessor(events, audio);
  let now = 0, index = 0;
  const runner = new MultitoneRunner(state => states.push(state), audio, () => processor, () => now);
  const packet = (count = 256): SamplePacket => {
    const input = Float32Array.from({ length: count }, (_, offset) => ((index + offset) % 101) / 1000);
    const value: SamplePacket = { sampleRate: 48000, channels: 2, frameCount: count, sequence: 0,
      firstSampleIndex: BigInt(index), overrunCount: 0, format: 1, discontinuity: false, samples: [input, input] };
    index += count; now += count / 48; return value;
  };
  const feedCapture = () => {
    const total = plan.settleFrames + plan.captureFrames;
    for (let sent = 0; sent < total; sent += 256) runner.feed(packet(Math.min(256, total - sent)));
  };
  return { runner, audio, processor, events, states, packet, feedCapture,
    advance: (milliseconds: number) => { now += milliseconds; } };
}
const start = (h: ReturnType<typeof harness>) => h.runner.start(settings, 'explicit-topping-dac', 'TOPPING', 48000);

test('multitone routes and plans silently, discards exact settling samples, and stops before analysis', async () => {
  const h = harness(); await start(h);
  assert.deepEqual(h.events, ['route', 'plan', 'play']);
  assert.equal(h.audio.requestedSink, 'explicit-topping-dac');
  assert.equal(h.runner.state.phase, 'Settling');
  assert.equal(h.runner.state.total, plan.frequencies.length);
  h.feedCapture(); await flush();
  assert.equal(h.runner.state.phase, 'Complete');
  assert.equal(h.runner.state.active, false);
  assert.equal(h.runner.state.progress, plan.frequencies.length);
  assert.equal(h.processor.analyzed, 1);
  assert.equal(h.processor.captured!.length, plan.captureFrames);
  assert.deepEqual(h.processor.captured, Float32Array.from({ length: plan.captureFrames }, (_, i) => ((plan.settleFrames + i) % 101) / 1000));
  assert.ok(h.events.indexOf('stop') < h.events.indexOf('analyze'));
  assert.equal(h.processor.disposed, 1);
  assert.equal(h.audio.playing, false);
  assert.equal(h.runner.state.captureProgress, plan.captureFrames / 48000);
  assert.ok(h.states.some(state => (state.captureProgress ?? 0) > 0 && state.captureProgress! < plan.captureFrames / 48000),
    'capture progress must update before the complete record arrives');
  assert.match(h.runner.state.resultLabel, /TOPPING.*combined peak.*23 ppm/);
  assert.ok(h.states.some(state => state.phase === 'Capturing all tones'));
  assert.ok(h.states.some(state => state.phase === 'Analyzing all tones'));
  assert.deepEqual(h.runner.state.rows, goodResult().rows);
});

test('multitone invalidates clipping, non-finite samples, gaps, index jumps, rate changes and missing channels', async () => {
  for (const fault of ['clip', 'nonfinite', 'gap', 'index', 'rate', 'channel', 'route']) {
    const h = harness(); await start(h);
    h.runner.feed(h.packet()); const packet = h.packet();
    if (fault === 'clip') packet.samples[0][0] = 1;
    if (fault === 'nonfinite') packet.samples[0][0] = NaN;
    if (fault === 'gap') packet.discontinuity = true;
    if (fault === 'index') packet.firstSampleIndex++;
    if (fault === 'rate') packet.sampleRate = 44100;
    if (fault === 'channel') packet.samples = [];
    if (fault === 'route') h.audio.onRouteLost?.('Selected output removed'); else h.runner.feed(packet);
    assert.equal(h.runner.state.phase, 'Failed', fault);
    assert.equal(h.runner.state.active, false, fault);
    assert.equal(h.audio.playing, false, fault);
    assert.equal(h.processor.disposed, 1, fault);
    assert.equal(h.processor.analyzed, 0, fault);
    assert.deepEqual(h.runner.state.rows, [], fault);
  }
});

test('missing packets time out and total measurement timeout remains bounded with a live stream', async () => {
  const stalled = harness(); await start(stalled); stalled.advance(1501); stalled.runner.watch();
  assert.equal(stalled.runner.state.phase, 'Failed');
  assert.match(stalled.runner.state.error, /capture stopped/i);
  assert.equal(stalled.audio.playing, false);
  const planning = harness(); planning.processor.preparation = deferred<MultitonePlan>();
  const starting = start(planning); await flush();
  for (let second = 0; second < 31; second++) {
    planning.advance(1000); planning.runner.feed(planning.packet()); planning.runner.watch();
  }
  assert.equal(planning.runner.state.phase, 'Failed');
  assert.match(planning.runner.state.error, /timed out/);
  planning.processor.preparation.resolve(plan); await starting;
  assert.equal(planning.audio.playCount, 0);
});

test('cancellation during route preparation or worker planning cannot start playback later', async () => {
  for (const phase of ['route', 'plan']) {
    const h = harness();
    if (phase === 'route') h.audio.preparation = deferred<void>();
    else h.processor.preparation = deferred<MultitonePlan>();
    const starting = start(h); await flush(); h.runner.cancel();
    h.audio.preparation?.resolve(); h.processor.preparation?.resolve(plan); await starting;
    assert.equal(h.runner.state.phase, 'Cancelled', phase);
    assert.equal(h.audio.playCount, 0, phase);
    assert.equal(h.processor.analyzed, 0, phase);
    assert.deepEqual(h.runner.state.rows, [], phase);
  }
});

test('cancellation while stopping or analyzing ignores later worker results', async () => {
  for (const phase of ['stop', 'analyze']) {
    const h = harness(); await start(h);
    if (phase === 'stop') h.audio.stopping = deferred<void>();
    else h.processor.analysis = deferred<MultitoneResult>();
    h.feedCapture(); await flush();
    assert.equal(h.runner.state.phase, 'Analyzing all tones');
    h.runner.cancel();
    h.audio.stopping?.resolve(); h.processor.analysis?.resolve(goodResult()); await flush();
    assert.equal(h.runner.state.phase, 'Cancelled', phase);
    assert.deepEqual(h.runner.state.rows, [], phase);
    assert.equal(h.audio.playing, false, phase);
    assert.equal(h.processor.disposed, 1, phase);
    if (phase === 'stop') assert.equal(h.processor.analyzed, 0);
  }
});

test('failed quality results and worker exceptions never publish a completed FR curve', async () => {
  for (const failure of ['quality', 'worker']) {
    const h = harness();
    h.processor.result = { ...goodResult(), valid: false, reason: 'Reference tone is too weak' };
    if (failure === 'worker') h.processor.analysis = deferred<MultitoneResult>();
    await start(h); h.feedCapture(); await flush();
    if (failure === 'worker') { h.processor.analysis!.reject(new Error('Worker failed')); await flush(); }
    assert.equal(h.runner.state.phase, 'Failed');
    assert.match(h.runner.state.error, failure === 'quality' ? /too weak/ : /Worker failed/);
    assert.deepEqual(h.runner.state.rows, []);
    assert.equal(h.processor.disposed, 1);
    assert.equal(h.audio.playing, false);
  }
});

test('invalid settings and output Nyquist checks never play a waveform', async () => {
  const invalid = harness(); await invalid.runner.start({ ...settings, levelDbFS: 0 }, 'explicit-topping-dac', 'TOPPING', 48000);
  assert.equal(invalid.runner.state.phase, 'Failed'); assert.deepEqual(invalid.events, ['stop']);
  const lowRate = harness(); lowRate.audio.sampleRate = 4000; await start(lowRate);
  assert.equal(lowRate.runner.state.phase, 'Failed');
  assert.match(lowRate.runner.state.error, /45%/);
  assert.equal(lowRate.audio.playCount, 0); assert.equal(lowRate.processor.prepared, 0);
  const busy = harness(); await start(busy);
  await assert.rejects(start(busy), /already running/);
  busy.runner.dispose(); assert.equal(busy.audio.playing, false);
});
