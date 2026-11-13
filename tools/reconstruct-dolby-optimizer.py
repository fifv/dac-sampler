"""Reconstruct and verify the installed Dolby VLDP filter-bank topology.

Run: uv run --with numpy --with matplotlib python tools/reconstruct-dolby-optimizer.py

Loads only the hash-identified installed DLL, calls isolated numeric routines on
synthetic arrays, and extracts their read-only coefficient tables. No endpoint
creation, playback, configuration changes, patching, or process injection.
The independent NumPy model implements analysis and rendering, not the limiter
or other Dolby features. The limiter is exercised separately at low levels.
"""
import ctypes as C
import hashlib
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'build/dolby-analysis'
OUT.mkdir(parents=True, exist_ok=True)
PATH = Path('C:/Windows/System32/DriverStore/FileRepository/dax3_swc_aposvc.inf_amd64_53c4ecf8d0cb8069/DolbyAPOvlldp.dll')
SHA = '25b8bc3d72b73e9f862580cf2104b30eb28424644842c25806bf7d3572163ca8'
if hashlib.sha256(PATH.read_bytes()).hexdigest() != SHA:
    raise RuntimeError('DLL differs from the version whose internal entrypoints were traced.')
lib = C.CDLL(str(PATH))
base = lib._handle
P, U, F = C.c_void_p, C.c_uint, C.c_float


def fn(rva, result, *args):
    return C.CFUNCTYPE(result, *args)(base + rva)


def pointer(address):
    return P.from_address(address).value


def floatdata(address, n):
    return np.asarray((F * n).from_address(address)).copy()


def uintdata(address, n):
    return np.asarray((U * n).from_address(address)).copy()


def aligned(n):
    memory = np.zeros(n + 8, dtype=np.float32)
    start = (-memory.ctypes.data) % 32 // 4
    return memory[start:start + n]


def complexdata(address, n):
    # Native coefficient layout: four real parts, then four imaginary parts.
    v = floatdata(address, 2 * n).reshape(-1, 8)
    return (v[:, :4] + 1j * v[:, 4:]).reshape(-1).astype(np.complex128)


choose = fn(0x65f0, P, U, U)
initialize = fn(0x6820, P, P, P)
analyze = fn(0x6a80, None, P, P, P, P, F, P)
render = fn(0x72a0, C.c_int, P, P, P, P, P)


def read_config(block):
    bank = pointer(choose(block, 48000))
    dimensions = uintdata(bank, 12)
    B, W, N = map(int, dimensions[:3])
    partitions, bands = map(int, dimensions[8:10])
    modulation = complexdata(pointer(bank + 16), N)
    window = floatdata(pointer(bank + 24), W)
    starts, lengths, coefficients = (pointer(bank + offset) for offset in (80, 88, 96))
    kernels = np.zeros((partitions, bands, N), dtype=np.complex128)
    for part in range(partitions):
        s = uintdata(pointer(starts + part * 8), bands)
        n = uintdata(pointer(lengths + part * 8), bands)
        data = complexdata(pointer(coefficients + part * 8), int(n.sum()))
        offset = 0
        for band in range(bands):
            count = int(n[band])
            kernels[part, band, int(s[band]):int(s[band]) + count] = data[offset:offset + count]
            offset += count
    return dict(B=B, W=W, N=N, partitions=partitions, bands=bands,
                modulation=modulation, window=window, kernels=kernels)


def native(block, gains, signal, with_limiter=False):
    config = choose(block, 48000)
    bank = pointer(config)
    memory = C.create_string_buffer(65536)
    state = initialize(bank, memory)
    scratch, frame, output, statistics, g = [aligned(n) for n in (8192, block, block, 32, 20)]
    g[:] = gains[0] if np.ndim(gains) == 2 else gains
    factor = F.from_address(config + 24).value
    if with_limiter:
        limiter_memory = C.create_string_buffer(4096)
        limiter = fn(0x6670, P, U, U, P)(2, 12, limiter_memory)
        limit = fn(0x8220, F, P, P, P, P, P, U, U)
        right = aligned(block)
        channels = (P * 2)(output.ctypes.data, right.ctypes.data)
        exponents = (C.c_int * 2)(0, 0)
    result = []
    for pos in range(-block * 10, len(signal), block):
        frame[:] = 0
        if pos >= 0:
            frame[:min(block, len(signal) - pos)] = signal[pos:pos + block]
        if np.ndim(gains) == 2:
            g[:] = gains[max(0, pos // block)]
        analyze(state, bank, frame.ctypes.data, statistics.ctypes.data, factor, scratch.ctypes.data)
        exponent = render(state, bank, g.ctypes.data, output.ctypes.data, scratch.ctypes.data)
        assert exponent == 0, 'This floating-point renderer test expects zero scaling exponents.'
        if with_limiter:
            right[:] = 0
            exponents[0] = exponent
            limit(limiter, pointer(config + 8), channels, exponents, scratch.ctypes.data, 2, block)
        if pos >= 0:
            result.extend(output)
    return np.asarray(result, dtype=np.float64)[:len(signal)]


def reconstructed(cfg, gains, signal):
    """Independent float64 block model using recovered float32 coefficient tables."""
    B, W, N, parts = (cfg[k] for k in ('B', 'W', 'N', 'partitions'))
    order = np.ravel(np.column_stack((np.arange(N // 2), N - 1 - np.arange(N // 2))))
    history = np.zeros((parts, N), complex)
    gain_history = np.ones((parts, 20))
    previous = np.zeros(W)
    carry = np.zeros(2 * N - B)
    result = []
    for index, pos in enumerate(range(0, len(signal), B)):
        current = np.zeros(B)
        chunk = signal[pos:pos + B]
        current[:len(chunk)] = chunk
        x = np.zeros(N)
        x[:W] = previous * cfg['window']
        x[W:B] = current[:B - W]
        x[B:B + W] = current[B - W:] * cfg['window'][::-1]
        previous = current[B - W:].copy()
        history[1:] = history[:-1].copy()
        gain_history[1:] = gain_history[:-1].copy()
        history[0] = (np.fft.fft(x * cfg['modulation']) / N)[order]
        gain_history[0] = gains[index] if np.ndim(gains) == 2 else gains
        weighted_kernels = np.einsum('pb,pbn->pn', gain_history, cfg['kernels'])
        z = np.conj(np.sum(history * weighted_kernels, axis=0))
        unfolded = np.zeros(N, complex)
        unfolded[order] = z
        complex_output = np.fft.fft(unfolded) * cfg['modulation']
        y = np.concatenate((complex_output.real, complex_output.imag))
        y[:len(carry)] += carry
        result.extend(y[:B])
        carry = y[B:]
    return np.asarray(result)[:len(signal)]


def optimizer_gains():
    raw = np.array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 4, 6, 8, 10, 12, 12, 14, 16], np.float32)
    x = raw * np.float32(1 / 2080) * np.float32(21.5927734375)
    n = np.floor(x)
    t = x - n
    return 2**n * (1 + .686279296875*t + .25482177734375*t*t + .05889892578125*t*t*t)


def response(h, frequencies):
    h = np.asarray(h, dtype=np.float64)
    n = np.arange(len(h))
    spectrum = np.exp(-2j*np.pi*np.asarray(frequencies)[:, None]*n/48000)
    H = spectrum @ h
    group_delay = np.real((spectrum @ (h*n)) / H)
    phase = np.angle(H * np.exp(2j*np.pi*np.asarray(frequencies)*36/48000))*180/np.pi
    return 20*np.log10(abs(H)), phase, group_delay


def main():
    gains = optimizer_gains()
    report = {'binary': str(PATH), 'sha256': SHA, 'sample_rate': 48000,
              'scope': 'Isolated filter bank, plus low-level limiter delay test; not Windows endpoint latency.', 'blocks': {}}
    artifacts = {}
    frequencies = np.geomspace(20, 20000, 1800)
    for B in (48, 64):
        cfg = read_config(B)
        for key in ('modulation', 'window', 'kernels'):
            artifacts[f'b{B}_{key}'] = cfg[key]
        rng = np.random.default_rng(1808)
        signal = rng.normal(0, .02, 4096)
        errors = {}
        for label, g in [('flat', np.ones(20)), ('optimizer', gains),
                         ('random_static', rng.uniform(.5, 1.5, 20)),
                         ('changing_each_block', rng.uniform(.5, 1.5, ((len(signal)+B-1)//B, 20)))]:
            errors[label] = float(np.max(abs(native(B, g, signal) - reconstructed(cfg, g, signal))))
        assert max(errors.values()) < 1e-6
        impulse = np.zeros(1024)
        impulse[0] = .125
        h = native(B, gains, impulse) / .125
        flat = native(B, np.ones(20), impulse) / .125
        limited = native(B, gains, impulse, with_limiter=True) / .125
        assert np.argmax(abs(flat)) == 36
        assert np.argmax(abs(limited)) == 48
        limiter_error = float(np.max(abs(limited[12:] - h[:-12])))
        assert limiter_error < 1e-6
        positions = []
        for offset in range(B):
            shifted = np.zeros_like(impulse)
            shifted[offset] = .125
            y = native(B, gains, shifted) / .125
            aligned_h = np.zeros_like(h)
            aligned_h[:len(y)-offset] = y[offset:]
            positions.append(aligned_h)
        position_error = float(np.max(abs(np.asarray(positions) - h)))
        assert position_error < 1e-5
        grid = np.fft.rfftfreq(32768, 1/48000)
        passband = (grid >= 20) & (grid <= 20000)
        H_positions = np.fft.rfft(np.asarray(positions), 32768, axis=-1)
        relative_positions = H_positions[:,passband] / H_positions[0,passband]
        position_phase = float(np.max(abs(np.angle(relative_positions)*180/np.pi)))
        position_magnitude = float(np.max(abs(20*np.log10(abs(relative_positions)))))
        # Test each band's contribution and superposition, not just the supplied table.
        basis = np.array([native(B, np.eye(20)[i], impulse)/.125 for i in range(20)])
        superposition_error = float(np.max(abs(gains @ basis - h)))
        assert superposition_error < 1e-6
        mag, phase, gd = response(h, frequencies)
        selected = np.array([20, 100, 1000, 3000, 5000, 10000, 16000, 20000])
        sm, sp, sg = response(h, selected)
        report['blocks'][str(B)] = {
            'complex_fft_size': cfg['N'], 'partitions': cfg['partitions'], 'bands': 20,
            'analysis_overlap_samples': 4, 'synthesis_carry_samples': 2*cfg['N']-B,
            'model_errors': errors, 'superposition_error': superposition_error,
            'all_block_positions_max_impulse_difference': position_error,
            'all_block_positions_max_phase_difference_deg': position_phase,
            'all_block_positions_max_magnitude_difference_db': position_magnitude,
            'bank_peak_samples': 36, 'limiter_additional_samples': 12,
            'bank_plus_limiter_peak_samples': 48, 'bank_plus_limiter_peak_ms': 1,
            'limiter_pure_delay_error_at_test_level': limiter_error,
            'max_abs_phase_relative_to_36_sample_delay_deg': float(max(abs(phase))),
            'group_delay_samples_min': float(min(gd)), 'group_delay_samples_max': float(max(gd)),
            'symmetry_error_about_sample_36': float(max(abs(h[:73]-h[:73][::-1]))),
            'peak_tail_after_sample_72': float(max(abs(h[73:]))),
            'samples': [dict(hz=int(f), gain_db=float(m), residual_phase_deg=float(p), group_delay_samples=float(d)) for f,m,p,d in zip(selected,sm,sp,sg)]}
        for key, value in [('impulse',h),('flat',flat),('with_limiter',limited),('basis',basis),('positions',positions),('magnitude_db',mag),('residual_phase_deg',phase),('group_delay_samples',gd)]:
            artifacts[f'b{B}_{key}'] = value
        print('block', B, json.dumps(report['blocks'][str(B)], indent=2))
    artifacts['frequencies'] = frequencies
    artifacts['linear_gains'] = gains
    np.savez_compressed(OUT/'optimizer-reconstruction.npz', **artifacts)
    destination = ROOT/'docs/measurements/2026-11-10-dolby-optimizer-reconstruction.json'
    destination.write_text(json.dumps(report, indent=2)+'\n')
    plot(artifacts)


def plot(data):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(2, 2, figsize=(11, 7), constrained_layout=True)
    for B, color in [(48,'#147d92'),(64,'#bd691d')]:
        label=f'{B}-sample blocks'
        f=data['frequencies']
        axes[0,0].semilogx(f,data[f'b{B}_magnitude_db'],label=label,color=color)
        axes[0,1].semilogx(f,data[f'b{B}_residual_phase_deg'],label=label,color=color)
        axes[1,0].semilogx(f,data[f'b{B}_group_delay_samples'],label=label,color=color)
        h=data[f'b{B}_impulse']
        # Show the small FIR component after removing the dominant tap.
        tail=h.copy();tail[36]=0
        axes[1,1].plot(np.arange(180),tail[:180],label=label,color=color)
    axes[0,0].set(title='Stored optimizer table: magnitude',ylabel='dB',xlabel='Frequency (Hz)')
    axes[0,1].set(title='Phase after removing 36-sample bulk delay',ylabel='Degrees',xlabel='Frequency (Hz)')
    axes[1,0].set(title='Filter-bank group delay (limiter excluded)',ylabel='Samples at 48 kHz',xlabel='Frequency (Hz)')
    axes[1,1].set(title='Impulse detail; dominant tap at n=36 removed',ylabel='Amplitude / unit impulse',xlabel='Output sample index')
    axes[1,1].axvline(36,color='#888',linestyle='--',linewidth=.8)
    for ax in axes.flat:
        ax.grid(True,alpha=.2);ax.legend(fontsize=8)
    fig.suptitle('Recovered Dolby Audio Optimizer rendering — isolated 48 kHz numeric tests',fontsize=12)
    fig.savefig(OUT/'optimizer-reconstruction.png',dpi=160)
    fig.savefig(OUT/'optimizer-reconstruction.svg')
    plt.close(fig)


if __name__ == '__main__':
    main()
