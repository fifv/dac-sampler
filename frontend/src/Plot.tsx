import { useEffect, useRef } from "react";
import { PlotHover, usePlotHover } from "./PlotHover";
import { spectrumPeakBins, waveformEnvelopeIndices } from "./plotInspection";
import type { InspectionPoint } from "./plotInspection";

export type PlotData = {
  samples: Float32Array;
  spectrumDb: Float32Array;
  frequencies: Float32Array;
  sampleRate: number;
};
export function Plot({
  kind,
  data,
  logarithmic,
  windowMs,
  empty,
  waveformZoom = 0,
}: {
  kind: "spectrum" | "waveform";
  data: PlotData | null;
  logarithmic: boolean;
  windowMs: number;
  empty: string;
  waveformZoom?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const redraw = useRef<() => void>(() => {});
  const { hover, update, events } = usePlotHover();
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const { width, height } = element.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
      if (element.width !== pixelWidth) element.width = pixelWidth;
      if (element.height !== pixelHeight) element.height = pixelHeight;
      const ctx = element.getContext("2d");
      if (!ctx || width < 90 || height < 60) { update(null); return; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const left = kind === 'waveform' ? 62 : 44,
        right = 16,
        top = 16,
        bottom = 27;
      const w = width - left - right,
        h = height - top - bottom;
      const sampleRate = data?.sampleRate ?? 48000;
      const maxHz = sampleRate / 2;
      const count = Math.min(data?.samples.length ?? 0, Math.round(windowMs * sampleRate / 1000));
      const startSample = (data?.samples.length ?? 0) - count;
      let yLimit = waveformZoom > 0 ? 1 / waveformZoom : 1;
      if (kind === 'waveform' && waveformZoom === 0 && data) {
        let peak = 0;
        for (let i = startSample; i < data.samples.length; i++) peak = Math.max(peak, Math.abs(data.samples[i]));
        if (peak > 0) {
          const target = Math.max(1e-6, peak * 1.15);
          const scale = 10 ** Math.floor(Math.log10(target));
          yLimit = [1, 2, 5, 10].find(value => value * scale >= target)! * scale;
        }
      }
      ctx.font = "10px ui-monospace, SFMono-Regular, Consolas, monospace";
      ctx.lineWidth = 1;
      const line = (x1: number, y1: number, x2: number, y2: number) => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };
      const yTicks =
        kind === "spectrum"
          ? h < 65 ? [0, -120] : h < 120 ? [0, -60, -120] : [0, -20, -40, -60, -80, -100, -120]
          : h < 60 ? [yLimit, -yLimit] : h < 100 ? [yLimit, 0, -yLimit] : [yLimit, yLimit / 2, 0, -yLimit / 2, -yLimit];
      for (let i = 0; i < yTicks.length; i++) {
        const y = top + (i / (yTicks.length - 1)) * h;
        ctx.strokeStyle = "#263039";
        line(left, Math.round(y) + 0.5, left + w, Math.round(y) + 0.5);
        ctx.fillStyle = "#75818c";
        ctx.textAlign = "right";
        const value = yTicks[i];
        const label = value !== 0 && Math.abs(value) < .001
          ? value.toExponential(1).replace('.0e', 'e') : String(+value.toPrecision(3));
        ctx.fillText(label, left - 9, y + 3);
      }
      const xOfHz = (hz: number) =>
        left +
        (logarithmic
          ? Math.log(Math.max(20, hz) / 20) / Math.log(maxHz / 20)
          : hz / maxHz) *
          w;
      const ticks =
        kind === "spectrum"
          ? logarithmic
            ? [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter(
                (n) => n <= maxHz,
              )
            : [0, 0.2, 0.4, 0.6, 0.8, 1].map((n) => n * maxHz)
          : [0, 0.2, 0.4, 0.6, 0.8, 1].map((n) => n * windowMs);
      let lastLabel = -100;
      for (const tick of ticks) {
        const x =
          kind === "spectrum" ? xOfHz(tick) : left + (tick / windowMs) * w;
        ctx.strokeStyle = "#222c34";
        line(Math.round(x) + 0.5, top, Math.round(x) + 0.5, top + h);
        if (x - lastLabel < 40 && tick !== ticks.at(-1)) continue;
        ctx.fillStyle = "#75818c";
        ctx.textAlign = "center";
        const label =
          kind === "spectrum"
            ? tick >= 1000
              ? `${+(tick / 1000).toFixed(1)}k`
              : `${Math.round(tick)}`
            : `${+tick.toFixed(1)}`;
        ctx.fillText(
          label,
          Math.min(left + w - 6, Math.max(left + 4, x)),
          height - 8,
        );
        lastLabel = x;
      }
      if (!data) { update(null); return; }
      const points: InspectionPoint[] = [];
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, w, h);
      ctx.clip();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = kind === "spectrum" ? "#59d6b3" : "#7eb9f2";
      ctx.beginPath();
      if (kind === "spectrum") {
        // Peak per horizontal pixel preserves narrow tones when many FFT bins share a pixel.
        const bins = spectrumPeakBins(data.spectrumDb, data.frequencies, w, hz => xOfHz(hz) - left, logarithmic ? 20 : 0);
        let started = false;
        for (let x = 0; x < bins.length; x++) {
          const bin = bins[x];
          if (bin < 0 || x > w) continue;
          const db = data.spectrumDb[bin];
          const y = top + (Math.max(0, Math.min(120, -db)) / 120) * h;
          points.push({ x: left + x, y,
            readout: () => ({ title: `${data.frequencies[bin].toLocaleString(undefined, { maximumFractionDigits: 2 })} Hz`,
            lines: [`${db.toFixed(2)} dBFS`, 'Displayed peak bin'] }) });
          if (!started) {
            ctx.moveTo(left + x, y);
            started = true;
          } else ctx.lineTo(left + x, y);
        }
      } else {
        for (const i of waveformEnvelopeIndices(data.samples, startSample, count, w)) {
          const x = left + (i / sampleRate / (windowMs / 1000)) * w;
          const y = top + ((1 - data.samples[startSample + i] / yLimit) / 2) * h;
          const amplitude = data.samples[startSample + i];
          if (Number.isFinite(amplitude)) points.push({ x, y,
            readout: () => ({ title: `${(i / sampleRate * 1000).toFixed(3)} ms`,
            lines: [`${amplitude > 0 ? '+' : ''}${amplitude.toFixed(6)} FS`,
              `${amplitude === 0 ? '−∞' : (20 * Math.log10(Math.abs(amplitude))).toFixed(2)} dBFS · sample magnitude`,
              ...(Math.abs(amplitude) > yLimit ? ['Outside vertical view'] : [])] }) });
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
      update({ left, top, width: w, height: h, points });
    };
    redraw.current = draw;
    draw();
  }, [data, kind, logarithmic, windowMs, waveformZoom, update]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    // Keep the observer across frames: observing anew would also trigger an
    // initial resize notification and draw each incoming frame twice.
    const observer = new ResizeObserver(() => redraw.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className={`plot plot-${kind}`} {...events}>
      <canvas
        ref={canvas}
        aria-label={
          kind === "spectrum"
            ? "Amplitude spectrum in dBFS by frequency"
            : `Waveform in normalized amplitude by time, ${waveformZoom === 0 ? 'automatic vertical fit' : `${waveformZoom} times vertical magnification`}`
        }
      />
      {!data && (
        <div className="plot-empty">
          <span className="empty-cross" />
          {empty}
        </div>
      )}
      <PlotHover hover={hover} />
    </div>
  );
}
