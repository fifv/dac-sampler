import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AudioGenerator, demoSamples } from './audio.ts';
import type { GeneratorSettings } from './audio.ts';
import { committedNumber } from './numeric.ts';
import { restoreMultiSine, sineTone } from './multiSine';

class Parameter {
  value = 0;
  targets: number[] = [];
  ramps: number[] = [];
  setTargetAtTime(value: number) { this.targets.push(value); this.value = value; }
  setValueAtTime(value: number) { this.value = value; }
  linearRampToValueAtTime(value: number) { this.ramps.push(value); this.value = value; }
  cancelScheduledValues() {}
}
class Node {
  connected = false;
  connections: { node: unknown; input: number }[] = [];
  connect(node: unknown, _output = 0, input = 0) { this.connected = true; this.connections.push({ node, input }); }
  disconnect() { this.connected = false; }
}
class Gain extends Node { gain = new Parameter(); }
class Oscillator extends Node {
  frequency = new Parameter(); type = 'sine'; started = false; stopped: number[] = [];
  onended: (() => void) | null = null;
  periodicWave: unknown = null;
  setPeriodicWave(wave: unknown) { this.periodicWave = wave; }
  start() { this.started = true; }
  stop(at = 0) { this.stopped.push(at); }
}
class BufferSource extends Oscillator { buffer: unknown; loop = false; }
class Context extends EventTarget {
  static all: Context[] = [];
  static delayResume = false;
  static routeError: Error | null = null;
  static routeMismatch = false;
  static delayRoute = false;
  state = 'suspended'; sampleRate = 48000; currentTime = 5; destination = { maxChannelCount: 2, channelCount: 2 };
  sinkId = ''; routeCalls: string[] = []; routeResolves: (() => void)[] = []; resumeCount = 0;
  gains: Gain[] = []; oscillators: Oscillator[] = []; buffers: BufferSource[] = [];
  mergers: Node[] = [];
  createChannelMerger() { const node = new Node(); this.mergers.push(node); return node; }
  resolves: (() => void)[] = [];
  constructor() { super(); Context.all.push(this); }
  async setSinkId(id: string) {
    this.routeCalls.push(id);
    if (Context.routeError) throw Context.routeError;
    if (Context.delayRoute) await new Promise<void>(resolve => this.routeResolves.push(resolve));
    this.sinkId = Context.routeMismatch ? 'default' : id;
  }
  resume() {
    this.resumeCount++;
    if (!Context.delayResume) { this.state = 'running'; return Promise.resolve(); }
    return new Promise<void>(resolve => this.resolves.push(() => { this.state = 'running'; resolve(); }));
  }
  close() { this.state = 'closed'; return Promise.resolve(); }
  createGain() { const gain = new Gain(); this.gains.push(gain); return gain; }
  createOscillator() { const oscillator = new Oscillator(); this.oscillators.push(oscillator); return oscillator; }
  createBufferSource() { const source = new BufferSource(); this.buffers.push(source); return source; }
  createPeriodicWave(real: Float32Array, imaginary: Float32Array, options: unknown) { return {real,imaginary,options}; }
  createBuffer(_channels: number, length: number) { return { getChannelData: () => new Float32Array(length) }; }
}
Object.defineProperty(globalThis, 'AudioContext', { value: Context, configurable: true });
Object.defineProperty(globalThis, 'OscillatorNode', { value: Oscillator, configurable: true });
const settings: GeneratorSettings = { wave: 'sine', frequency: 1000, level: -24, muted: false };
const headphones = 'explicit-realtek-headphones';
afterEach(() => { Context.delayResume = false; Context.routeError = null; Context.routeMismatch = false; Context.delayRoute = false; });

test('construction and preference updates do not start audio', () => {
  const before = Context.all.length;
  const engine = new AudioGenerator(); engine.update(settings);
  assert.equal(Context.all.length, before);
  assert.equal(engine.state, 'closed');
});

test('a real audio suspension stops output, while intentional stop does not report interruption',async()=>{
 const engine=new AudioGenerator();const errors:string[]=[];engine.onRouteLost=message=>errors.push(message);
 await engine.start(settings,headphones);const context=Context.all.at(-1)!;
 context.state='suspended';context.dispatchEvent(new Event('statechange'));
 assert.equal(engine.state,'closed');assert.equal(errors.length,1);assert.match(errors[0],/interrupted or suspended/);
 await engine.start(settings,headphones);const next=Context.all.at(-1)!;
 await engine.stop(true);next.dispatchEvent(new Event('statechange'));
 assert.equal(errors.length,1);
});

test('multi-sine edits preserve running oscillators, bound channels and replace only a changed phase', async () => {
  const engine = new AudioGenerator(), multiSine = restoreMultiSine({});
  multiSine.tones = [{...sineTone(123.45),channel:'left'}, {...sineTone(987.65),channel:'right'}];
  const state: GeneratorSettings = {...settings,wave:'multi-sine',multiSine};
  await engine.start(state,headphones);
  const context = Context.all.at(-1)!;
  assert.equal(context.oscillators.length,2);
  assert.equal(context.oscillators[0].frequency.value,123.45);
  const left = context.oscillators[0].connections[0].node as Gain;
  const right = context.oscillators[0].connections[1].node as Gain;
  assert.equal(left.gain.value,1); assert.equal(right.gain.value,0);
  const master = left.connections[0].node as Gain;
  assert.equal(master.gain.value,10**(settings.level/20));
  multiSine.tones[0] = {...multiSine.tones[0],frequency:234.56,levelDb:-6,channel:'both'};
  engine.update(state);
  assert.equal(context.oscillators.length,2);
  assert.equal(context.oscillators[0].frequency.value,234.56);
  assert.equal(left.gain.value,right.gain.value);
  assert.ok(left.gain.value<.5);
  engine.update({...state,muted:true}); assert.equal(master.gain.value,0);
  multiSine.tones[0] = {...multiSine.tones[0],phase:90};
  engine.update(state);
  assert.equal(context.oscillators.length,3);
  assert.equal(context.oscillators[0].stopped.length,1);
  const wave = context.oscillators[2].periodicWave as {real:Float32Array;imaginary:Float32Array};
  assert.equal(wave.real[1],1); assert.ok(Math.abs(wave.imaginary[1])<1e-6);
  multiSine.tones = []; engine.update(state);
  assert.ok(context.oscillators[1].stopped.length>0);
  await engine.stop(true); assert.equal(context.state,'closed'); assert.equal(master.connected,false);
});

test('switching multi-sine back to a single tone uses the current master level', async () => {
  const engine = new AudioGenerator();
  await engine.start({...settings,level:-6},headphones);
  const context = Context.all.at(-1)!;
  engine.update({...settings,wave:'multi-sine',level:-30,multiSine:restoreMultiSine({})});
  assert.equal(context.gains[0].gain.value,10**(-30/20));
  engine.update({...settings,level:-30});
  assert.equal(context.gains[0].gain.value,10**(-30/20));
  await engine.stop(true);
});

test('multi-sine rejects an unplayable frequency and closes the silent context', async () => {
  class LowRateContext extends Context { constructor() { super(); this.sampleRate = 8000; } }
  Object.defineProperty(globalThis, 'AudioContext', {value:LowRateContext,configurable:true});
  const engine = new AudioGenerator();
  try {
    await assert.rejects(engine.start({...settings,wave:'multi-sine',multiSine:restoreMultiSine({})},headphones),/Nyquist/);
    assert.equal(Context.all.at(-1)!.state,'closed');
    assert.equal(Context.all.at(-1)!.oscillators.length,0);
  } finally { await engine.stop(true); Object.defineProperty(globalThis,'AudioContext',{value:Context,configurable:true}); }
});

test('browsers without routing play tones and noise on default output without device permission', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Context.prototype, 'setSinkId')!;
  Object.defineProperty(Context.prototype, 'setSinkId', { value: undefined, configurable: true });
  const engine = new AudioGenerator();
  try {
    await engine.start(settings, 'default');
    const context = Context.all.at(-1)!;
    assert.equal(context.resumeCount, 1);
    assert.deepEqual(context.routeCalls, []);
    assert.equal(context.oscillators[0].started, true);
    engine.update({ ...settings, wave: 'noise', noiseColor: 'pink' });
    assert.equal(context.buffers[0].started, true);
    engine.update({ ...settings, wave: 'noise', muted: true });
    assert.equal(context.gains[0].gain.value, 0);
    await engine.stop(true);
    assert.equal(context.state, 'closed');
    await assert.rejects(engine.start(settings, headphones), /cannot route/);
  } finally {
    await engine.stop(true);
    Object.defineProperty(Context.prototype, 'setSinkId', descriptor);
  }
});

test('noise color and band changes rebuild the loop; level and mute reuse it', async () => {
  const engine = new AudioGenerator();
  const noise = { ...settings, wave: 'noise' as const, noiseColor: 'pink' as const, noiseLowHz: 100, noiseHighHz: 5000 };
  await engine.start(noise, headphones);
  const context = Context.all.at(-1)!;
  assert.equal(context.buffers.length, 1);
  assert.equal(context.buffers[0].loop, true);
  engine.update({ ...noise, level: -30, muted: true });
  assert.equal(context.buffers.length, 1);
  engine.update({ ...noise, noiseColor: 'white' });
  assert.equal(context.buffers.length, 2);
  assert.equal(context.buffers[0].stopped.length, 1);
  engine.update({ ...noise, noiseColor: 'white', noiseHighHz: 1000 });
  assert.equal(context.buffers.length, 3);
  assert.equal(context.buffers[1].stopped.length, 1);
  await engine.stop(true);
  assert.equal(context.state, 'closed');
});

test('separation output drives exactly one discrete stereo input and switches without mono upmix', async () => {
  const engine = new AudioGenerator(); await engine.start({ ...settings, outputChannel: 'left' }, headphones);
  const context = Context.all.at(-1)!;
  assert.equal(context.mergers.length, 1);
  assert.equal(context.gains[1].gain.value, 1);
  assert.equal(context.gains[2].gain.value, 0);
  assert.deepEqual(context.gains[1].connections[0], { node: context.mergers[0], input: 0 });
  assert.deepEqual(context.gains[2].connections[0], { node: context.mergers[0], input: 1 });
  engine.update({ ...settings, outputChannel: 'right' });
  assert.equal(context.gains[1].gain.value, 0);
  assert.equal(context.gains[2].gain.value, 1);
  engine.update({ ...settings, outputChannel: 'right', polarity: -1 });
  assert.ok(Math.abs(context.gains[0].gain.value + 10 ** (settings.level / 20)) < 1e-12);
  assert.equal(context.gains[1].gain.value, 0);
  assert.equal(context.gains[2].gain.value, 1);
  await engine.stop(true); assert.equal(context.state, 'closed');
});

test('generator switches both/left/right without restarting or changing per-channel level', async () => {
  const engine = new AudioGenerator();
  const noise = { ...settings, wave: 'noise' as const, outputChannel: 'both' as const };
  await engine.start(noise, headphones);
  const context = Context.all.at(-1)!;
  for (const [channel, left, right] of [['both', 1, 1], ['left', 1, 0], ['right', 0, 1], ['both', 1, 1]] as const) {
    engine.update({ ...noise, outputChannel: channel });
    assert.equal(context.gains[1].gain.value, left);
    assert.equal(context.gains[2].gain.value, right);
    assert.equal(context.gains[0].gain.value, 10 ** (settings.level / 20));
    assert.equal(context.buffers.length, 1);
    assert.equal(context.buffers[0].stopped.length, 0);
  }
  await engine.stop(true);
});

test('mono outputs allow Both but cannot promise isolated Left or Right', async () => {
  class MonoContext extends Context { constructor() { super(); this.destination.maxChannelCount = 1; } }
  Object.defineProperty(globalThis, 'AudioContext', { value: MonoContext, configurable: true });
  const engine = new AudioGenerator();
  try {
    await engine.start({ ...settings, outputChannel: 'both' }, headphones);
    assert.equal(Context.all.at(-1)!.mergers.length, 0);
    assert.throws(() => engine.update({ ...settings, outputChannel: 'left' }), /stereo output/);
    await engine.stop(true);
    await assert.rejects(engine.start({ ...settings, outputChannel: 'right' }, headphones), /stereo output/);
    assert.equal(Context.all.at(-1)!.state, 'closed');
  } finally {
    await engine.stop(true);
    Object.defineProperty(globalThis, 'AudioContext', { value: Context, configurable: true });
  }
});

test('explicit start uses requested output gain; mute and shape updates keep one active source', async () => {
  Context.delayResume = false;
  const engine = new AudioGenerator(); await engine.start(settings, headphones);
  const context = Context.all.at(-1)!;
  assert.equal(context.oscillators.length, 1);
  assert.deepEqual(context.routeCalls, [headphones]);
  assert.equal(context.oscillators[0].started, true);
  assert.equal(context.oscillators[0].frequency.value, 1000);
  assert.ok(Math.abs(context.gains[0].gain.value - 10 ** (-24 / 20)) < 1e-12);
  engine.update({ ...settings, muted: true });
  assert.equal(context.gains[0].gain.value, 0);
  engine.update({ ...settings, wave: 'noise' });
  assert.equal(context.oscillators[0].stopped.length, 1);
  assert.ok(context.oscillators[0].stopped[0] > context.currentTime);
  assert.equal(context.buffers.length, 1);
  assert.equal(context.buffers[0].loop, true);
  assert.equal(context.buffers[0].started, true);
  assert.ok(context.gains[3].gain.ramps.includes(0), 'old shape fades down before disposal');
  await engine.stop(); assert.equal(context.state, 'closed'); assert.equal(engine.state, 'closed');
});

test('stop during pending resume cannot resurrect output', async () => {
  Context.delayResume = true;
  const engine = new AudioGenerator();
  const start = engine.start(settings, headphones); const context = Context.all.at(-1)!;
  await new Promise(resolve => setTimeout(resolve, 0));
  const stop = engine.stop(); context.resolves.forEach(resolve => resolve());
  await Promise.all([start, stop]);
  assert.equal(context.oscillators.length, 0);
  assert.equal(context.gains.length, 0);
  assert.equal(context.state, 'closed');
});

test('overlapping start calls use only latest settings', async () => {
  Context.delayResume = true;
  const engine = new AudioGenerator();
  const first = engine.start(settings, headphones);
  const second = engine.start({ ...settings, frequency: 2000 }, headphones);
  const context = Context.all.at(-1)!;
  await new Promise(resolve => setTimeout(resolve, 0));
  context.resolves.forEach(resolve => resolve()); await Promise.all([first, second]);
  assert.equal(context.oscillators.length, 1);
  assert.equal(context.oscillators[0].frequency.value, 2000);
  await engine.stop();
});

test('restart while previous stop closes only the old context', async () => {
  Context.delayResume = false;
  const engine = new AudioGenerator(); await engine.start(settings, headphones);
  const old = Context.all.at(-1)!; const stopping = engine.stop();
  await engine.start(settings, headphones); const next = Context.all.at(-1)!;
  await stopping;
  assert.notEqual(old, next); assert.equal(old.state, 'closed'); assert.equal(next.state, 'running');
  assert.equal(next.oscillators[0].started, true); await engine.stop();
});

test('empty and incomplete numeric edits never issue a full-scale gain change', () => {
  for (const value of ['', ' ', '-', '.', '1e', 'NaN', 'Infinity']) assert.equal(committedNumber(value, -90, 0), null);
  assert.equal(committedNumber('-24', -90, 0), -24);
  assert.equal(committedNumber('-24.5', -90, 0), -24.5);
  assert.equal(committedNumber('0', -90, 0), 0);
});

test('demo is an explicit generated reference independent of playback mute', () => {
  const samples = demoSamples(48, 48000, settings, 0);
  const muted = demoSamples(48, 48000, { ...settings, muted: true }, 0);
  assert.deepEqual(samples, muted);
  assert.ok(Math.abs(Math.max(...samples) - 10 ** (-24 / 20)) < 1e-7);
  assert.ok(Math.abs(samples[0]) < 1e-7);
});

test('empty, default, and communications routes reject before creating an AudioContext', async () => {
  const before = Context.all.length;
  const engine = new AudioGenerator();
  for (const id of ['', 'default', 'communications']) await assert.rejects(engine.start(settings, id), /named audio output/);
  assert.equal(Context.all.length, before);
});

test('routing permission failure closes silent context and never resumes or starts a source', async () => {
  Context.routeError = new Error('Permission denied');
  const engine = new AudioGenerator();
  await assert.rejects(engine.start(settings, headphones), /Permission denied/);
  const context = Context.all.at(-1)!;
  assert.equal(context.resumeCount, 0); assert.equal(context.oscillators.length, 0);
  assert.equal(context.state, 'closed'); assert.equal(engine.state, 'closed');
});

test('unsupported output routing closes context without starting default audio', async () => {
  const original = Context.prototype.setSinkId;
  Object.defineProperty(Context.prototype, 'setSinkId', { value: undefined, configurable: true, writable: true });
  try {
    const engine = new AudioGenerator();
    await assert.rejects(engine.start(settings, headphones), /cannot route Web Audio/);
    const context = Context.all.at(-1)!;
    assert.equal(context.resumeCount, 0);
    assert.equal(context.oscillators.length, 0);
    assert.equal(context.state, 'closed');
  } finally {
    Context.prototype.setSinkId = original;
  }
});

test('browser route mismatch cannot silently fall back to its default sink', async () => {
  Context.routeMismatch = true;
  const engine = new AudioGenerator();
  await assert.rejects(engine.start(settings, headphones), /did not confirm/);
  const context = Context.all.at(-1)!;
  assert.equal(context.resumeCount, 0); assert.equal(context.oscillators.length, 0); assert.equal(context.state, 'closed');
});

test('stop during pending setSinkId prevents source creation after route resolves', async () => {
  Context.delayRoute = true;
  const engine = new AudioGenerator(); const starting = engine.start(settings, headphones);
  const context = Context.all.at(-1)!;
  await engine.stop(true); context.routeResolves.forEach(resolve => resolve()); await starting;
  assert.equal(context.resumeCount, 0); assert.equal(context.oscillators.length, 0); assert.equal(engine.state, 'closed');
});

test('unexpected sinkchange immediately silences playback and reports route loss', async () => {
  const engine = new AudioGenerator(); let error = ''; engine.onRouteLost = message => { error = message; };
  await engine.start(settings, headphones); const context = Context.all.at(-1)!;
  context.sinkId = 'default'; context.dispatchEvent(new Event('sinkchange'));
  assert.match(error, /route changed/); assert.equal(engine.state, 'closed');
  assert.equal(context.gains[0].gain.value, 0); assert.equal(context.gains[0].connected, false);
  assert.equal(context.oscillators[0].stopped.at(-1), 0); assert.equal(context.state, 'closed');
});

test('device disappearance stops output and device return never restarts it', async () => {
  const engine = new AudioGenerator(); await engine.start(settings, headphones);
  const context = Context.all.at(-1)!;
  engine.outputUnavailable();
  const count = Context.all.length;
  context.sinkId = headphones; context.dispatchEvent(new Event('sinkchange'));
  engine.update(settings);
  assert.equal(engine.state, 'closed'); assert.equal(Context.all.length, count);
  assert.equal(context.oscillators.length, 1); assert.equal(context.gains[0].connected, false);
});
