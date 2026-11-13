import test from 'node:test';
import assert from 'node:assert/strict';
import { captureSessionChanged } from './bridgeSession';

test('another client dropping bytes or reconnecting does not reset this capture', () => {
  const previous = { state: 'connected', sessionId: 7, droppedBytes: 0, clients: 2 };
  for (const clients of [1, 2, 3]) {
    const next = { ...previous, clients, droppedBytes: 32768 };
    assert.equal(captureSessionChanged(previous, next), false);
  }
});
test('new connections and real CDC changes still invalidate capture', () => {
  const previous = { state: 'connected', sessionId: 7 };
  assert.equal(captureSessionChanged(null, previous), true);
  assert.equal(captureSessionChanged(previous, { ...previous, sessionId: 8 }), true);
  for (const state of ['disconnected', 'connecting', 'scanning', 'error'])
    assert.equal(captureSessionChanged(previous, { ...previous, state }), true);
});
