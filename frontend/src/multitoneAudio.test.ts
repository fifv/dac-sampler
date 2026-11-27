import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { MultitoneAudio } from './multitoneAudio';

class Parameter {
  value = 0;
  ramps: Array<{ value: number; time: number }> = [];
  setValueAtTime(value: number) { this.value = value; }
  linearRampToValueAtTime(value: number, time: number) { this.ramps.push({ value, time }); this.value = value; }
  cancelScheduledValues() {}
}
class Node {
  connected = false;
  connect() { this.connected = true; }
  disconnect() { this.connected = false; }
}
class Gain extends Node { gain = new Parameter(); }
class Buffer {
  readonly data: Float32Array;
  constructor(readonly channels: number, length: number, readonly sampleRate: number) { this.data = new Float32Array(length); }
  getChannelData() { return this.data; }
}
class Source extends Node {
  static failStart = false;
  buffer: Buffer | null = null;
  loop = false;
  started = false;
  stops: number[] = [];
  onended: (() => void) | null = null;
  start() { if (Source.failStart) throw new Error('Source start failed'); this.started = true; }
  stop(time = 0) { if (!this.started) throw new Error('Source never started'); this.stops.push(time); }
}
class Context extends EventTarget {
  static all: Context[] = [];
  static delayedRoute = false;
  static delayedResume = false;
  static routeError: Error | null = null;
  static routeMismatch = false;
  state = 'suspended';
  sampleRate = 48000;
  currentTime = 10;
  sinkId = '';
  destination = {};
  resumeCount = 0;
  routeCalls: string[] = [];
  routeResolve: (() => void) | null = null;
  resumeResolve: (() => void) | null = null;
  gains: Gain[] = [];
  sources: Source[] = [];
  buffers: Buffer[] = [];
  constructor() { super(); Context.all.push(this); }
  async setSinkId(sinkId: string) {
    this.routeCalls.push(sinkId);
    if (Context.routeError) throw Context.routeError;
    if (Context.delayedRoute) await new Promise<void>(resolve => { this.routeResolve = resolve; });
    this.sinkId = Context.routeMismatch ? 'default' : sinkId;
  }
  async resume() {
    this.resumeCount++;
    if (Context.delayedResume) await new Promise<void>(resolve => { this.resumeResolve = resolve; });
    this.state = 'running';
  }
  async close() { this.state = 'closed'; }
  createGain() { const gain = new Gain(); this.gains.push(gain); return gain; }
  createBufferSource() { const source = new Source(); this.sources.push(source); return source; }
  createBuffer(channels: number, length: number, rate: number) {
    const buffer = new Buffer(channels, length, rate); this.buffers.push(buffer); return buffer;
  }
}
Object.defineProperty(globalThis, 'AudioContext', { value: Context, configurable: true });

test('multitone stops on an actual audio interruption',async()=>{
 const audio=new MultitoneAudio();const errors:string[]=[];audio.onRouteLost=message=>errors.push(message);
 await audio.prepare('explicit-headphones');const context=Context.all.at(-1)!;
 context.state='interrupted';context.dispatchEvent(new Event('statechange'));
 assert.equal(context.state,'closed');assert.match(errors[0],/interrupted or suspended/);
 assert.throws(()=>audio.play(new Float32Array(10),-24),/Prepare/);
});
afterEach(() => {
  Context.delayedRoute = false; Context.delayedResume = false;
  Context.routeError = null; Context.routeMismatch = false;
  Source.failStart = false;
});
const sink = 'explicit-realtek-headphones';
const waveform = new Float32Array([0, .5, 1, .5, 0, -.5, -1, -.5]);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('multitone uses system default when routing capability is absent', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Context.prototype, 'setSinkId')!;
  Object.defineProperty(Context.prototype, 'setSinkId', { value: undefined, configurable: true });
  const engine = new MultitoneAudio();
  try {
    await engine.prepare('default');
    const context = Context.all.at(-1)!;
    assert.deepEqual(context.routeCalls, []);
    assert.equal(context.sources.length, 0);
    engine.play(waveform, -30);
    assert.equal(context.sources[0].started, true);
    await engine.stop();
    assert.equal(context.state, 'closed');
  } finally {
    await engine.stop();
    Object.defineProperty(Context.prototype, 'setSinkId', descriptor);
  }
});

test('multitone preparation routes silently and bounded playback uses a copied native-rate loop', async () => {
  const engine = new MultitoneAudio(), before = Context.all.length;
  assert.equal(Context.all.length, before);
  assert.equal(engine.sampleRate, null);
  assert.throws(() => engine.play(waveform, -30), /Prepare/);
  await engine.prepare(sink);
  const context = Context.all.at(-1)!;
  assert.deepEqual(context.routeCalls, [sink]);
  assert.equal(context.resumeCount, 1);
  assert.equal(context.sources.length, 0);
  assert.equal(context.gains.length, 0);
  assert.equal(engine.sampleRate, 48000);
  const input = waveform.slice(); engine.play(input, -30);
  const source = context.sources[0];
  assert.equal(source.started, true);
  assert.equal(source.loop, true);
  assert.equal(source.buffer!.channels, 1);
  assert.equal(source.buffer!.sampleRate, 48000);
  assert.deepEqual(source.buffer!.data, waveform);
  input.fill(0); assert.deepEqual(source.buffer!.data, waveform, 'caller mutation cannot change playing buffer');
  assert.deepEqual(context.gains[0].gain.ramps, [{ value: 10 ** (-30 / 20), time: 10.015 }]);
  assert.ok(Math.max(...source.buffer!.data.map(Math.abs)) * context.gains[0].gain.value <= 10 ** (-30 / 20));
  assert.throws(() => engine.play(waveform, -30), /already playing/);
  await engine.stop();
  assert.equal(context.gains[0].gain.value, 0);
  assert.equal(context.gains[0].connected, false);
  assert.equal(source.connected, false);
  assert.equal(source.stops.at(-1), 0);
  assert.equal(context.state, 'closed');
  assert.equal(engine.sampleRate, null);
});

test('multitone rejects default aliases before context creation and unsupported or failed routing stays silent', async () => {
  const before = Context.all.length, engine = new MultitoneAudio();
  for (const id of ['', 'default', 'communications']) await assert.rejects(engine.prepare(id), /named audio output/);
  assert.equal(Context.all.length, before);
  Context.routeError = new Error('Route denied');
  await assert.rejects(engine.prepare(sink), /Route denied/);
  let context = Context.all.at(-1)!;
  assert.equal(context.resumeCount, 0); assert.equal(context.sources.length, 0); assert.equal(context.state, 'closed');
  Context.routeError = null; Context.routeMismatch = true;
  await assert.rejects(engine.prepare(sink), /did not confirm/);
  context = Context.all.at(-1)!;
  assert.equal(context.resumeCount, 0); assert.equal(context.sources.length, 0); assert.equal(context.state, 'closed');
  Context.routeMismatch = false;
  const original = Context.prototype.setSinkId;
  Object.defineProperty(Context.prototype, 'setSinkId', { value: undefined, configurable: true, writable: true });
  try {
    await assert.rejects(engine.prepare(sink), /cannot route/);
    context = Context.all.at(-1)!;
    assert.equal(context.resumeCount, 0); assert.equal(context.sources.length, 0); assert.equal(context.state, 'closed');
  } finally { Context.prototype.setSinkId = original; }
});

test('cancelling pending route or resume cannot leave a playable multitone context', async () => {
  for (const stage of ['route', 'resume']) {
    Context.delayedRoute = stage === 'route'; Context.delayedResume = stage === 'resume';
    const engine = new MultitoneAudio(), pending = engine.prepare(sink);
    await flush();
    const context = Context.all.at(-1)!;
    await engine.stop();
    context.routeResolve?.(); context.resumeResolve?.();
    await pending;
    assert.equal(engine.sampleRate, null);
    assert.equal(context.state, 'closed');
    assert.equal(context.sources.length, 0);
    assert.throws(() => engine.play(waveform, -30), /Prepare/);
  }
});

test('overlapping prepare calls only retain the newest explicitly routed context', async () => {
  Context.delayedRoute = true;
  const engine = new MultitoneAudio(), first = engine.prepare('first-headphones');
  await flush(); const old = Context.all.at(-1)!;
  const second = engine.prepare(sink);
  await flush(); const current = Context.all.at(-1)!;
  assert.notEqual(old, current);
  current.routeResolve!(); await second;
  old.routeResolve!(); await first;
  assert.equal(current.state, 'running'); assert.equal(old.state, 'closed');
  engine.play(waveform, -30);
  assert.equal(old.sources.length, 0); assert.equal(current.sources.length, 1);
  await engine.stop();
});

test('multitone route changes stop output immediately, including silent prepare state', async () => {
  for (const playing of [false, true]) {
    const engine = new MultitoneAudio(); let error = '';
    engine.onRouteLost = message => { error = message; };
    await engine.prepare(sink); const context = Context.all.at(-1)!;
    if (playing) engine.play(waveform, -30);
    context.sinkId = 'default'; context.dispatchEvent(new Event('sinkchange'));
    assert.match(error, /route changed/);
    assert.equal(engine.sampleRate, null);
    assert.equal(context.state, 'closed');
    if (playing) assert.equal(context.gains[0].gain.value, 0);
  }
});

test('multitone refuses a silently redirected route before creating sources', async () => {
  const engine = new MultitoneAudio(); await engine.prepare(sink);
  const context = Context.all.at(-1)!; context.sinkId = 'default';
  assert.throws(() => engine.play(waveform, -30), /no longer active/);
  assert.equal(context.sources.length, 0); assert.equal(context.state, 'closed');
});

test('invalid multitone buffers and levels never create an output source', async () => {
  const engine = new MultitoneAudio(); await engine.prepare(sink);
  const context = Context.all.at(-1)!;
  for (const level of [NaN, Infinity, -91, -5, 0]) assert.throws(() => engine.play(waveform, level), RangeError);
  for (const samples of [new Float32Array(), new Float32Array([1]), new Float32Array([0, 0]),
    new Float32Array([NaN, 0]), new Float32Array([Infinity, 0]), new Float32Array([1.01, 0]),
    new Float32Array(48000 * 16 + 1)]) assert.throws(() => engine.play(samples, -30), RangeError);
  assert.equal(context.sources.length, 0); assert.equal(context.buffers.length, 0);
  engine.play(waveform, -6);
  assert.equal(context.gains[0].gain.value, 10 ** (-6 / 20));
  await engine.stop();
});

test('restarting during a faded stop never closes the new prepared context', async () => {
  const engine = new MultitoneAudio(); await engine.prepare(sink); engine.play(waveform, -30);
  const old = Context.all.at(-1)!; const stopping = engine.stop(false);
  await engine.prepare(sink); const current = Context.all.at(-1)!;
  await stopping;
  assert.equal(old.state, 'closed'); assert.equal(current.state, 'running');
  engine.play(waveform, -30); assert.equal(current.sources[0].started, true);
  await engine.stop();
});

test('a source-start failure closes the context even when stopping an unstarted source throws', async () => {
  const engine = new MultitoneAudio(); await engine.prepare(sink);
  const context = Context.all.at(-1)!; Source.failStart = true;
  assert.throws(() => engine.play(waveform, -30), /Source start failed/);
  assert.equal(engine.sampleRate, null);
  assert.equal(context.state, 'closed');
  assert.equal(context.sources[0].connected, false);
  assert.equal(context.gains[0].connected, false);
});
