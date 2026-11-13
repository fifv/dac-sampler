#!/usr/bin/env python3
"""Compare generated tones with the same named endpoint's digital WASAPI loopback.

Test-only diagnostic. Does not use a default output/input or change OS settings.
Run with uv --with numpy --with sounddevice --with PyAudioWPatch.
"""
import argparse
from collections import deque
import json
import time
import numpy as np
import sounddevice as sd
import pyaudiowpatch as pa

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, help='Exact WASAPI output name')
args = parser.parse_args()
devices, apis = sd.query_devices(), sd.query_hostapis()
matches = [i for i, d in enumerate(devices) if d['name'] == args.output and
           apis[d['hostapi']]['name'] == 'Windows WASAPI' and d['max_output_channels'] >= 2]
if len(matches) != 1:
    raise RuntimeError('Exactly one matching named stereo WASAPI output is required')
device = matches[0]
rate = int(devices[device]['default_samplerate'])
frequency, phase, amplitude = 1000.0, 0.0, 0.0
level = -30
blocks = deque(maxlen=500)
statuses = []

def render(out, frames, timing, status):
    global phase, amplitude
    if status:
        statuses.append(str(status))
    target = 10 ** (level / 20)
    fade = min(frames, int(rate * .01))
    envelope = np.full(frames, target)
    envelope[:fade] = np.linspace(amplitude, target, fade)
    wave = np.sin(phase + 2 * np.pi * frequency * np.arange(frames) / rate) * envelope
    phase = (phase + 2 * np.pi * frequency * frames / rate) % (2 * np.pi)
    amplitude = target
    out[:, 0] = out[:, 1] = wave

with pa.PyAudio() as p:
    loops = [d for d in p.get_loopback_device_info_generator()
             if d['name'] == args.output + ' [Loopback]']
    if len(loops) != 1:
        raise RuntimeError('Exactly one matching named loopback is required')
    loop = loops[0]
    if int(loop['defaultSampleRate']) != rate:
        raise RuntimeError('Output and loopback mix rates differ')
    channels = loop['maxInputChannels']

    def capture(data, frames, timing, status):
        if status:
            statuses.append(f'Loopback status: {status}')
        blocks.append(np.frombuffer(data, dtype=np.float32).reshape(-1, channels).copy())
        return None, pa.paContinue

    rows = []
    with sd.OutputStream(device=device, samplerate=rate, channels=2, dtype='float32',
                         extra_settings=sd.WasapiSettings(exclusive=False), callback=render):
        with p.open(format=pa.paFloat32, channels=channels, rate=rate, input=True,
                    input_device_index=loop['index'], stream_callback=capture, frames_per_buffer=1024):
            for frequency in (1000, 3000, 5000, 10000, 16000, 20000):
                time.sleep(1.5)
                samples = np.concatenate(list(blocks), axis=0)[-rate // 2:]
                if len(samples) != rate // 2:
                    raise RuntimeError('Insufficient loopback samples')
                ac = samples.astype(np.float64) - samples.mean(axis=0, dtype=np.float64)
                levels = 20 * np.log10(np.sqrt(2 * np.mean(ac * ac, axis=0)))
                rows.append({'frequencyHz': frequency, 'peakEquivalentDbFS': levels.tolist()})
    reference = np.array(rows[0]['peakEquivalentDbFS'])
    for row in rows:
        row['responseDb'] = (np.array(row['peakEquivalentDbFS']) - reference).tolist()
    print(json.dumps({'output': args.output, 'loopback': loop['name'], 'sampleRate': rate,
                      'outputLevelDbFS': level, 'statuses': statuses, 'rows': rows}, indent=2))
