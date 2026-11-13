#!/usr/bin/env python3
"""Exercise physical CDC backpressure/reopen, restoring the bridge configuration.

Run with: uv run --with pyserial python tools/check-cdc.py
The bridge must be running and connected. Briefly pauses its serial connection.
"""
import json
import struct
import time
import urllib.request
import serial

BASE = 'http://127.0.0.1:18787'

def api(path, data=None):
    request = urllib.request.Request(BASE + path,
        data=None if data is None else json.dumps(data).encode(),
        headers={'Content-Type': 'application/json'},
        method='GET' if data is None else 'PUT')
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)

def wait_state(state):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        status = api('/api/status')
        if status['state'] == state:
            return status
        time.sleep(.1)
    raise RuntimeError(f'Timed out waiting for {state}: {status}')

def main():
    config = api('/api/config')
    status = api('/api/status')
    if status['state'] != 'connected':
        raise RuntimeError('Connect the sampler in the bridge before running this test')
    port = status['port']
    device = next(p for p in api('/api/ports')['ports'] if p['path'] == port)
    if (device['vid'].upper(), device['pid'].upper()) != ('0483', '5740'):
        raise RuntimeError(f'Refusing to test a non-sampler identity: {device}')
    paused = {**config, 'autoConnect': False}
    try:
        api('/api/config', paused)
        wait_state('disconnected')
        with serial.Serial(port, config['baudRate'], timeout=.1) as connection:
            connection.dtr = True
            # Let the device stream without consuming it. Its finite USB/packet
            # queues must eventually fill and report loss, rather than corrupt data.
            time.sleep(3)
            received = bytearray()
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                received.extend(connection.read(8192))
        headers = []
        position = 0
        while position + 32 <= len(received):
            position = received.find(b'DSMP', position)
            if position < 0 or position + 32 > len(received):
                break
            magic, version, fmt, channels, size, rate, seq, first, count, overruns = struct.unpack_from('<4sBBBBIIQII', received, position)
            if (version, fmt, channels, size) != (1, 1, 2, 32) or not 1 <= count <= 4096:
                position += 1
                continue
            total = 32 + count * channels * 3
            if position + total > len(received):
                break
            headers.append((seq, first, count, overruns, rate))
            position += total
        if not headers:
            raise RuntimeError('No complete sample packets after direct CDC open')
        gaps = 0
        for previous, current in zip(headers, headers[1:]):
            if current[0] != (previous[0]+1) & 0xffffffff or current[1] != previous[1]+previous[2]:
                gaps += 1
                if current[3] <= previous[3]:
                    raise RuntimeError('Unreported discontinuity under backpressure')
        print(json.dumps({'port': port, 'packets': len(headers), 'sampleRates': sorted(set(h[4] for h in headers)),
            'reportedGaps': gaps, 'firstOverruns': headers[0][3], 'lastOverruns': headers[-1][3]}, indent=2))
        if not gaps or headers[-1][3] <= headers[0][3]:
            raise RuntimeError('Host buffers absorbed the stall; backpressure was not established')
    finally:
        if api('/api/config') == paused:
            api('/api/config', config)
        else:
            print('Bridge settings changed during the test; leaving the newer settings intact')
    restored = wait_state('connected')
    if restored['sessionId'] <= status['sessionId']:
        raise RuntimeError('Expected a new serial session after reopening')
    print(json.dumps({'reconnected': restored['port'], 'sessionId': restored['sessionId']}))

if __name__ == '__main__':
    main()
