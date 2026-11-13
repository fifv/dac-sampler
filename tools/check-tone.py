#!/usr/bin/env python3
"""Send a short diagnostic to one explicitly named WASAPI output; inspect CDC PCM.

uv run --with numpy --with sounddevice --with websocket-client python tools/check-tone.py --output 'Headphones (2- Realtek(R) Audio)'
Does not change system/default volume or output. Never falls back to another device.
"""
import argparse
import json
import threading
import time
import struct
import numpy as np
import sounddevice as sd
import websocket

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, help='Exact WASAPI output name')
    args = parser.parse_args()
    devices = sd.query_devices()
    apis = sd.query_hostapis()
    matches = [i for i, d in enumerate(devices) if d['name'] == args.output and
               apis[d['hostapi']]['name'] == 'Windows WASAPI' and d['max_output_channels'] >= 2]
    if len(matches) != 1:
        raise RuntimeError(f'Expected exactly one WASAPI stereo output named {args.output!r}; found {matches}')
    output = matches[0]
    print(json.dumps({'output': devices[output]['name'], 'hostApi': 'Windows WASAPI',
                      'exclusive': False, 'peakDbFS': -30, 'defaultOutputUnchanged': sd.query_devices(kind='output')['name']}), flush=True)
    ws = websocket.create_connection('ws://127.0.0.1:18787/ws', timeout=1)
    stopping = threading.Event()
    chunks = []
    errors = []

    def receive():
        pending = bytearray()
        previous = None
        session = None
        while not stopping.is_set():
            try:
                message = ws.recv()
            except websocket.WebSocketTimeoutException:
                continue
            except Exception as error:
                if not stopping.is_set(): errors.append(str(error))
                return
            if isinstance(message, str):
                status = json.loads(message)
                if session != status.get('sessionId') or status.get('state') != 'connected':
                    pending.clear(); previous = None; session = status.get('sessionId')
                continue
            pending.extend(message)
            while len(pending) >= 32:
                if pending[:4] != b'DSMP': del pending[0]; continue
                _, version, fmt, channels, header_size, rate, seq, first, count, overrun = struct.unpack_from('<4sBBBBIIQII', pending)
                if (version, fmt, channels, header_size) != (1,1,2,32) or not 1 <= count <= 4096:
                    del pending[0]; continue
                size = 32 + count * 6
                if len(pending) < size: break
                if previous and (seq != (previous[0] + 1) & 0xffffffff or first != previous[1] + previous[2]):
                    errors.append('Sample gap during tone measurement')
                previous = (seq, first, count)
                raw = np.frombuffer(bytes(pending[32:size]), dtype=np.uint8).reshape(-1, 3).astype(np.int32)
                words = raw[:,0] | raw[:,1] << 8 | raw[:,2] << 16
                signed = ((words ^ 0x800000) - 0x800000).reshape(-1,2)
                chunks.append((time.monotonic(), rate, signed / 8388608.0))
                del pending[:size]

    worker = threading.Thread(target=receive, daemon=True)
    worker.start()
    windows = []
    try:
        rate = int(devices[output]['default_samplerate'])
        sd.check_output_settings(device=output, channels=2, dtype='float32', samplerate=rate,
                                 extra_settings=sd.WasapiSettings(exclusive=False))
        with sd.OutputStream(device=output, channels=2, dtype='float32', samplerate=rate,
                             extra_settings=sd.WasapiSettings(exclusive=False)) as stream:
            for name, frequencies in [('baseline', (0,0)), ('left', (1000,0)), ('right', (0,1500)), ('stereo', (1000,1500))]:
                count = rate * 2
                t = np.arange(count) / rate
                envelope = np.ones(count)
                fade = int(rate * .02)
                envelope[:fade] = np.linspace(0,1,fade)
                envelope[-fade:] = np.linspace(1,0,fade)
                audio = np.column_stack([np.sin(2*np.pi*f*t) * 10**(-30/20) * envelope if f else np.zeros(count) for f in frequencies]).astype('float32')
                start = time.monotonic()
                underflow = stream.write(audio)
                if underflow: errors.append('Playback underflow')
                windows.append((name, start + .7, time.monotonic() - .2))
            stream.write(np.zeros((int(rate*.1),2), dtype='float32'))
        time.sleep(.3)
    finally:
        stopping.set(); worker.join(timeout=2); ws.close()
    reports = []
    for name, start, end in windows:
        matching = [(r, samples) for stamp, r, samples in chunks if start <= stamp <= end]
        if not matching:
            errors.append(f'No captured samples in {name} stage'); continue
        rate = matching[0][0]
        data = np.concatenate([samples for _, samples in matching])
        channels = []
        for ch in range(2):
            values = data[:,ch]
            centered = values-values.mean()
            window = np.hanning(len(values))
            spectrum = np.abs(np.fft.rfft(centered*window))*2/window.sum()
            bins = np.fft.rfftfreq(len(values),1/rate)
            strongest = np.argmax(spectrum[1:])+1
            channels.append({'rmsDbFS': float(20*np.log10(max(1e-12,np.sqrt(np.mean(values**2))))),
                'peakDbFS': float(20*np.log10(max(1e-12,np.max(np.abs(values))))),
                'dominantHz': float(bins[strongest]),
                'tone1000DbFS': float(20*np.log10(max(1e-12,spectrum[np.abs(bins-1000)<5].max()))),
                'tone1500DbFS': float(20*np.log10(max(1e-12,spectrum[np.abs(bins-1500)<5].max()))),
                'clipped': int(np.count_nonzero(np.abs(values) >= .9999))})
        reports.append({'stage': name, 'frames': len(data), 'sampleRate': rate, 'channels': channels})
    print(json.dumps({'stages': reports, 'errors': errors}, indent=2))
    if errors or len(reports) != 4:
        raise SystemExit(1)

if __name__ == '__main__':
    main()
