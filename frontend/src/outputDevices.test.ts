import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_OUTPUT, playbackOutput, playbackOutputs, enumerateOutputs, isExplicitOutputId, revealOutputs } from './outputDevices.ts';

function media(value: object) { Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: value }, configurable: true }); }
test('unsupported routing uses default output even without mediaDevices and preserves saved named route', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  Object.defineProperty(globalThis, 'AudioContext', { value: class {}, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  try {
    const saved = { deviceId: 'named-headphones', label: 'Headphones' };
    assert.deepEqual(playbackOutput(saved), DEFAULT_OUTPUT);
    assert.deepEqual(await playbackOutputs(), [DEFAULT_OUTPUT]);
    assert.equal(saved.deviceId, 'named-headphones');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'AudioContext', descriptor);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  }
});
test('enumeration keeps concrete audio outputs and excludes default aliases and inputs', async () => {
  media({ enumerateDevices: async () => [
    { kind: 'audiooutput', deviceId: 'default', label: 'Default JC DAC' },
    { kind: 'audiooutput', deviceId: 'communications', label: 'Communications' },
    { kind: 'audioinput', deviceId: 'microphone', label: 'Microphone' },
    { kind: 'audiooutput', deviceId: 'headphones', label: 'Headphones (Realtek)' },
    { kind: 'audiooutput', deviceId: 'jc', label: 'Speakers (JC USB Audio)' },
  ] });
  assert.deepEqual(await enumerateOutputs(), [
    { deviceId: 'headphones', label: 'Headphones (Realtek)' },
    { deviceId: 'jc', label: 'Speakers (JC USB Audio)' },
  ]);
  assert.equal(isExplicitOutputId(''), false);
});
test('browser chooser reauthorizes stored ID and accepts a rotated explicit ID', async () => {
  let passed: unknown;
  media({ selectAudioOutput: async (options: unknown) => { passed = options; return { deviceId: 'new-headphones-id', label: 'Headphones' }; },enumerateDevices:async()=>[] });
  assert.deepEqual(await revealOutputs('old-headphones-id'), { chosen:{ deviceId: 'new-headphones-id', label: 'Headphones' },outputs:[{ deviceId: 'new-headphones-id', label: 'Headphones' }] });
  assert.deepEqual(passed, { deviceId: 'old-headphones-id' });
});
test('explicit discovery fallback releases every temporary microphone track', async () => {
  let stopped = 0;
  media({ getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped++; } }, { stop: () => { stopped++; } }] }),enumerateDevices:async()=>[] });
  assert.deepEqual(await revealOutputs(''), {chosen:null,outputs:[]}); assert.equal(stopped, 2);
});
test('permission is reported independently of selection and enumeration happens before tracks stop',async()=>{
 let active=false,granted=false;
 media({getUserMedia:async()=>{active=true;return{getTracks:()=>[{stop:()=>{active=false;}}]};},
  enumerateDevices:async()=>active?[{kind:'audiooutput',deviceId:'dac',label:'DAC'}]:[]});
 const result=await revealOutputs('',()=>{granted=true;});
 assert.equal(granted,true);assert.equal(active,false);
 assert.deepEqual(result,{chosen:null,outputs:[{deviceId:'dac',label:'DAC'}]});
});
test('enumeration failure still releases the microphone and preserves the permission-success signal',async()=>{
 let stopped=false,granted=false;
 media({getUserMedia:async()=>({getTracks:()=>[{stop:()=>{stopped=true;}}]}),enumerateDevices:async()=>{throw new Error('Enumeration failed');}});
 await assert.rejects(revealOutputs('',()=>{granted=true;}),/Enumeration failed/);
 assert.equal(stopped,true);assert.equal(granted,true);
});
test('chooser default alias is rejected without accepting a route', async () => {
  media({ selectAudioOutput: async () => ({ deviceId: 'default', label: 'Default' }) });
  await assert.rejects(revealOutputs(''), /named headphone endpoint/);
});
