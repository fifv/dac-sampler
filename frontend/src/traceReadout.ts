interface Trace {
  label: string;
  samples: Float32Array;
  sampleRate: number;
  frequencies: Float32Array;
  spectrumDb: Float32Array;
}

/** Read every trace at the selected FFT frequency, not its own nearby peak. */
export function spectrumReadout(traces: readonly Trace[], frequency: number) {
  return {
    title: `${frequency.toLocaleString(undefined, { maximumFractionDigits: 2 })} Hz`,
    lines: traces.map(trace => {
      let lo = 0, hi = trace.frequencies.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (trace.frequencies[mid] < frequency) lo = mid + 1; else hi = mid;
      }
      const value = trace.frequencies[lo] === frequency ? trace.spectrumDb[lo] : NaN;
      return `${trace.label} · ${Number.isFinite(value) ? `${value.toFixed(2)} dBFS` : 'unavailable at this frequency'}`;
    }),
  };
}

/** All channels use the same time coordinate, including samples omitted from
 * the drawn min/max envelope. No per-channel peak substitution or mixing. */
export function waveformReadout(traces: readonly Trace[], seconds: number, windowMs: number, yLimit: number) {
  return {
    title: `${(seconds * 1000).toFixed(3)} ms`,
    lines: traces.map(trace => {
      const count = Math.min(trace.samples.length, Math.round(windowMs * trace.sampleRate / 1000));
      const offset = Math.round(seconds * trace.sampleRate);
      const value = offset >= 0 && offset < count ? trace.samples[trace.samples.length - count + offset] : NaN;
      if (!Number.isFinite(value)) return `${trace.label} · unavailable at this time`;
      const db = value === 0 ? '−∞' : (20 * Math.log10(Math.abs(value))).toFixed(2);
      return `${trace.label} · ${value > 0 ? '+' : ''}${value.toFixed(6)} FS · ${db} dBFS${Math.abs(value) > yLimit ? ' · outside vertical view' : ''}`;
    }),
  };
}
