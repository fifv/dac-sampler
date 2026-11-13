import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateOutputs, isExplicitOutputId, revealOutputs } from './outputDevices.ts';

function media(value: object) { Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: value }, configurable: true }); }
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
  media({ selectAudioOutput: async (options: unknown) => { passed = options; return { deviceId: 'new-headphones-id', label: 'Headphones' }; } });
  assert.deepEqual(await revealOutputs('old-headphones-id'), { deviceId: 'new-headphones-id', label: 'Headphones' });
  assert.deepEqual(passed, { deviceId: 'old-headphones-id' });
});
test('explicit discovery fallback releases every temporary microphone track', async () => {
  let stopped = 0;
  media({ getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped++; } }, { stop: () => { stopped++; } }] }) });
  assert.equal(await revealOutputs(''), null); assert.equal(stopped, 2);
});
test('chooser default alias is rejected without accepting a route', async () => {
  media({ selectAudioOutput: async () => ({ deviceId: 'default', label: 'Default' }) });
  await assert.rejects(revealOutputs(''), /named headphone endpoint/);
});
