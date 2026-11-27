import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeResponseLibrary, emptyLibrary, responseId, snapshotResponse } from './responseLibrary';

const measurement = () => snapshotResponse({ id: 'one', name: 'DX1 · slow filter', color: '#7eb9f2',
  savedAt: '2026-11-10T12:00:00.000Z', startHz: 20, endHz: 20000,
  rows: [{ frequencyHz: 20, levelDbFS: -34, responseDb: -2 },
    { frequencyHz: 1000, levelDbFS: -32, responseDb: 0, connectToPrevious: false }],
  recorded: 'Stepped sine · TOPPING · ADC 1 · -24 dBFS output · 48000 Hz capture',
  detail: '', phase: 'Stopped', progress: 2, total: 96 });

test('saving creates an independent snapshot and preserves sparse sweep gaps', () => {
  const original = measurement();
  const saved = snapshotResponse(original);
  original.rows[0].responseDb = 99;
  original.rows.push({ frequencyHz: 40, levelDbFS: -33, responseDb: -1 });
  assert.equal(saved.rows[0].responseDb, -2);
  assert.equal(saved.rows.length, 2);
  assert.equal(saved.rows[1].connectToPrevious, false);
});

test('library round trip preserves naming, visibility, metadata, ranges and measurement precision', () => {
  const trace = measurement();
  trace.visible = false;
  trace.rows[0].responseDb = -0.0123456789;
  const library = { traces: [trace], showCurrent: false };
  assert.deepEqual(decodeResponseLibrary(JSON.stringify(library)), library);
  assert.deepEqual(decodeResponseLibrary(null), emptyLibrary());
});

test('malformed libraries fail explicitly instead of silently losing saved measurements', () => {
  assert.throws(() => decodeResponseLibrary('{'));
  assert.throws(() => decodeResponseLibrary('{}'));
  const trace = measurement();
  assert.throws(() => decodeResponseLibrary(JSON.stringify({ traces: [trace, trace], showCurrent: true })));
  trace.rows[0].responseDb = Infinity;
  trace.rows[0].frequencyHz = -1;
  assert.throws(() => decodeResponseLibrary(JSON.stringify({ traces: [trace], showCurrent: true })));
});

test('HTTP LAN measurement saves work without randomUUID and survive reload', () => {
  const source = { getRandomValues: (bytes: Uint8Array) => { bytes.fill(42); return bytes; } };
  const first = {...measurement(),id:responseId([],source)};
  const second = {...measurement(),id:responseId([first.id],source)};
  assert.notEqual(first.id,second.id);
  const library = { traces:[first,second], showCurrent:true };
  assert.deepEqual(decodeResponseLibrary(JSON.stringify(library)),library);
});
test('record IDs also work with missing or failing crypto capabilities', () => {
  assert.equal(responseId([],{randomUUID:()=>'native-id'}),'native-id');
  const first = responseId([],{}), second = responseId([first],{});
  assert.notEqual(first,second);
  assert.ok(responseId([], {randomUUID:()=>{throw new Error('Unavailable');}}));
});
