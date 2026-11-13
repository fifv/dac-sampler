#!/usr/bin/env python3
"""Plot the saved 2026-11-10 playback isolation measurements (no audio output)."""
import json
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import ScalarFormatter

root = Path(__file__).resolve().parents[1]
folder = root / 'docs' / 'measurements'
def load(name):
    return json.loads((folder / f'2026-11-10-topping-{name}.json').read_text())

shared = load('shared-48k')
exclusive48 = load('exclusive-48k')
exclusive96 = load('exclusive-96k')
loopback = load('digital-loopback-48k')
fig, axes = plt.subplots(2, 1, figsize=(10, 7.4), constrained_layout=True)
for data, label, color in [(shared, 'Shared 48 kHz', '#c66318'),
                            (exclusive48, 'Exclusive 48 kHz', '#3975b9'),
                            (exclusive96, 'Exclusive 96 kHz', '#228366')]:
    rows = sorted(data['rows'], key=lambda r: r['frequencyHz'])
    axes[0].semilogx([r['frequencyHz'] for r in rows], [r['responseDb'] for r in rows],
                    marker='.', markersize=5, linewidth=1.7, label=label, color=color)
axes[0].set(title='TOPPING → PCM1808: changing only the playback path',
            ylabel='Response relative to 1 kHz (dB)', xlim=(20, 20000), ylim=(-2.6, 1.25))
axes[0].legend(loc='lower left', framealpha=.95)
axes[0].text(.02, .96, 'ADC fixed at 48 kHz · −30 dBFS tones · slow roll-off DAC filter',
             transform=axes[0].transAxes, va='top', fontsize=9, color='#555555')
exclusive_by_hz = {r['frequencyHz']: r['responseDb'] for r in exclusive48['rows']}
rows = sorted(shared['rows'], key=lambda r: r['frequencyHz'])
axes[1].semilogx([r['frequencyHz'] for r in rows],
                [r['responseDb'] - exclusive_by_hz[r['frequencyHz']] for r in rows],
                color='#6b4c9a', linewidth=1.7, label='Analog capture: shared − exclusive (both 48 kHz)')
axes[1].semilogx([r['frequencyHz'] for r in loopback['rows']],
                [r['responseDb'][0] for r in loopback['rows']], 'o', color='#b94453',
                markersize=6, label='Windows digital loopback: independent RMS')
axes[1].set(title='The boost is present in digital playback before the analog chain',
            ylabel='Added response relative to 1 kHz (dB)', xlabel='Frequency (Hz)',
            xlim=(20, 20000), ylim=(-.15, 1.2))
axes[1].legend(loc='upper left', fontsize=9, framealpha=.95)
for ax in axes:
    ax.set_xticks([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000])
    ax.xaxis.set_major_formatter(ScalarFormatter())
    ax.grid(True, which='major', alpha=.25)
    ax.axhline(0, color='#555555', linewidth=.7)
    ax.tick_params(labelsize=9)
    ax.spines[['top', 'right']].set_visible(False)
fig.savefig(folder / '2026-11-10-topping-playback-isolation.png', dpi=160)
fig.savefig(folder / '2026-11-10-topping-playback-isolation.svg')
