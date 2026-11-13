#!/usr/bin/env python3
"""Test-only named WASAPI oscillator, controlled by JSON lines on stdin.
Used by check-response.mjs. Never selects a default endpoint or changes OS settings.
"""
import argparse
import json
import sys
import numpy as np
import sounddevice as sd

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True)
parser.add_argument('--rate', type=int, help='Requested stream rate; defaults to endpoint mix rate')
parser.add_argument('--exclusive', action='store_true', help='Use only this endpoint in WASAPI exclusive mode')
parser.add_argument('--auto-convert', action='store_true', help='Allow Windows shared-mode sample-rate conversion')
args = parser.parse_args()
devices, apis = sd.query_devices(), sd.query_hostapis()
matches = [i for i, d in enumerate(devices) if d['name'] == args.output and
           apis[d['hostapi']]['name'] == 'Windows WASAPI' and d['max_output_channels'] >= 2]
if len(matches) != 1:
    raise RuntimeError('Exactly one matching named stereo WASAPI endpoint is required')
device = matches[0]
rate = args.rate or int(devices[device]['default_samplerate'])
if not 8000 <= rate <= 192000 or (args.exclusive and args.auto_convert):
    raise ValueError('Invalid rate or incompatible exclusive/auto-convert settings')
wasapi = sd.WasapiSettings(exclusive=args.exclusive, auto_convert=args.auto_convert)
sd.check_output_settings(device=device, samplerate=rate, channels=2, dtype='float32', extra_settings=wasapi)
settings = (1000.0, 0.0)
phase = 0.0
amplitude = 0.0

def callback(out, frames, timing, status):
    global phase, amplitude
    frequency, target = settings
    if status:
        print(f'WASAPI callback: {status}', file=sys.stderr, flush=True)
    # Smooth amplitude transitions; preserve oscillator phase on frequency changes.
    fade = min(frames, int(rate*.01))
    envelope = np.full(frames, target)
    envelope[:fade] = np.linspace(amplitude, target, fade)
    wave = np.sin(phase + 2*np.pi*frequency*np.arange(frames)/rate) * envelope
    phase = (phase + 2*np.pi*frequency*frames/rate) % (2*np.pi)
    amplitude = target
    out[:,0] = wave
    out[:,1] = wave

with sd.OutputStream(device=device, samplerate=rate, channels=2, dtype='float32',
                     extra_settings=wasapi, callback=callback) as stream:
    print(json.dumps({'sampleRate': rate, 'output': devices[device]['name'],
                      'streamRate': stream.samplerate, 'mixRate': devices[device]['default_samplerate'],
                      'exclusive': args.exclusive, 'autoConvert': args.auto_convert,
                      'defaultOutput': sd.query_devices(kind='output')['name']}), flush=True)
    for line in sys.stdin:
        command = json.loads(line)
        if command.get('stop'): break
        frequency = float(command['frequency'])
        level = float(command['level'])
        if not 20 <= frequency <= min(20000, rate*.45) or not -90 <= level <= -6:
            raise ValueError('Tone parameters out of bounds')
        settings = (frequency, 0.0 if command.get('muted') else 10**(level/20))
