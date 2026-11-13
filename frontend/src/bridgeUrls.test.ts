import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeUrls } from './bridgeUrls';

test('Vite development bypasses Vite for HTTP and WebSocket traffic', () => {
  for (const host of ['localhost', '127.0.0.1', '192.168.1.20', '[::1]', 'workbench.local']) {
    const urls = bridgeUrls(`http://${host}:5161`, true);
    assert.equal(urls.api('/api/config'), `http://${host}:18787/api/config`);
    assert.equal(urls.socket, `ws://${host}:18787/ws`);
  }
});
test('built deployments use their origin and HTTPS maps to WSS', () => {
  const urls = bridgeUrls('https://localhost:18787', false);
  assert.equal(urls.api('/api/ports'), 'https://localhost:18787/api/ports');
  assert.equal(urls.socket, 'wss://localhost:18787/ws');
});
test('explicit backend origin overrides development and production defaults', () => {
  for (const dev of [true, false]) {
    assert.equal(bridgeUrls('http://localhost:5177', dev, 'http://localhost:19000').socket, 'ws://localhost:19000/ws');
  }
  for (const origin of ['ws://localhost', 'http://user:pass@localhost', 'http://localhost/path', 'http://localhost?x=1']) {
    assert.throws(() => bridgeUrls('http://localhost:5177', true, origin));
  }
});
