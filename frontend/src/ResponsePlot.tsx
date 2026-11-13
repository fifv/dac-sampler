import { useEffect, useRef } from "react";
import type { ResponseRow } from "./ResponsePanel";
import { PlotHover, usePlotHover } from "./PlotHover";
import type { InspectionPoint } from './plotInspection';

export interface ResponseTrace {
  id: string; name: string; color: string; rows: ResponseRow[]; startHz: number; endHz: number;
}

export function ResponsePlot({ traces, startHz, endHz, empty, bass, crosstalk = false }: {
  traces: ResponseTrace[];
  startHz: number;
  endHz: number;
  empty: string;
  bass: boolean;
  crosstalk?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { hover, update, events } = usePlotHover();
  const valid = traces.flatMap(trace => trace.rows).filter(row => Number.isFinite(row.frequencyHz) && row.frequencyHz > 0
    && row.responseDb !== null && Number.isFinite(row.responseDb));
  const visible = bass ? valid.filter(row => row.frequencyHz >= 20 && row.frequencyHz <= 200) : valid;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const draw = () => {
      const { width, height } = element.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      element.width = Math.round(width * dpr);
      element.height = Math.round(height * dpr);
      const ctx = element.getContext("2d");
      if (!ctx || width < 80 || height < 60) { update(null); return; }
      ctx.scale(dpr, dpr);
      const left = 44, top = 14, right = 20, bottom = 30;
      const w = width - left - right, h = height - top - bottom;
      // Keep captured points visible if the next sweep's controls are edited.
      const lo = bass ? 20 : Math.max(1, Math.min(...(traces.length ? traces.map(trace => trace.startHz) : [Number.isFinite(startHz) ? startHz : 20]), ...valid.map(row => row.frequencyHz)));
      const hi = bass ? 200 : Math.max(lo * 1.01, ...(traces.length ? traces.map(trace => trace.endHz) : [Number.isFinite(endHz) ? endHz : 20000]), ...valid.map(row => row.frequencyHz));
      const minDb = Math.min(crosstalk ? -100 : bass ? -0.5 : -3, ...visible.map(row => row.responseDb!));
      const maxDb = Math.max(crosstalk ? 0 : bass ? 0.5 : 3, ...visible.map(row => row.responseDb!));
      const rawStep = (maxDb - minDb) / 6;
      const scale = 10 ** Math.floor(Math.log10(rawStep));
      const step = [1, 2, 5, 10].find(value => value * scale >= rawStep)! * scale;
      const bottomDb = Math.floor(minDb / step) * step;
      const topDb = Math.ceil(maxDb / step) * step;
      const xOf = (value: number) => left + Math.log(value / lo) / Math.log(hi / lo) * w;
      const yOf = (value: number) => top + (topDb - value) / (topDb - bottomDb) * h;
      const line = (x1: number, y1: number, x2: number, y2: number) => {
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      };
      ctx.font = "10px ui-monospace, SFMono-Regular, Consolas, monospace";
      ctx.lineWidth = 1;
      for (let value = bottomDb; value <= topDb + step / 2; value += step) {
        const y = Math.round(yOf(value)) + 0.5;
        ctx.strokeStyle = Math.abs(value) < step / 2 ? "#425763" : "#263039";
        line(left, y, left + w, y);
        ctx.fillStyle = "#8596a4"; ctx.textAlign = "right";
        ctx.fillText(String(+value.toFixed(2)), left - 9, y + 3);
      }
      const ticks = [lo, hi];
      for (let decade = Math.floor(Math.log10(lo)); decade <= Math.ceil(Math.log10(hi)); decade++) {
        for (const multiplier of [1, 1.25, 1.6, 2, 2.5, 3.15, 4, 5, 6.3, 8]) {
          const value = multiplier * 10 ** decade;
          if (value > lo && value < hi) ticks.push(value);
        }
      }
      ticks.sort((a, b) => a - b);
      let previousLabelRight = -Infinity;
      for (const tick of ticks) {
        const x = xOf(tick);
        ctx.strokeStyle = "#263039"; line(Math.round(x) + 0.5, top, Math.round(x) + 0.5, top + h);
        const label = tick >= 1000 ? `${+(tick / 1000).toFixed(2)}k` : String(+tick.toFixed(1));
        const textWidth = ctx.measureText(label).width;
        if (x - textWidth / 2 < previousLabelRight + 10) continue;
        ctx.fillStyle = "#8596a4"; ctx.textAlign = "center";
        ctx.fillText(label, x, height - 9); previousLabelRight = x + textWidth / 2;
      }
      ctx.save(); ctx.beginPath(); ctx.rect(left, top - 3, w, h + 6); ctx.clip();
      const groups: InspectionPoint[][] = [];
      for (const trace of traces) {
      ctx.strokeStyle = trace.color; ctx.lineWidth = 1.5; ctx.beginPath();
      let connected = false;
      for (const row of [...trace.rows].sort((a, b) => a.frequencyHz - b.frequencyHz)) {
        if (!(row.frequencyHz > 0) || !Number.isFinite(row.frequencyHz)
          || row.responseDb === null || !Number.isFinite(row.responseDb)) {
          connected = false; continue;
        }
        const x = xOf(row.frequencyHz), y = yOf(row.responseDb);
        if (connected && row.connectToPrevious !== false && !row.floorLimited) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        connected = !row.floorLimited;
      }
      ctx.stroke(); ctx.fillStyle = trace.color;
      const traceVisible = trace.rows.filter(row => row.frequencyHz >= lo && row.frequencyHz <= hi
        && row.responseDb !== null && Number.isFinite(row.responseDb)).sort((a, b) => a.frequencyHz - b.frequencyHz);
      for (const row of traceVisible) {
        ctx.beginPath(); ctx.arc(xOf(row.frequencyHz), yOf(row.responseDb!), 2.5, 0, 2 * Math.PI);
        if (row.floorLimited) ctx.stroke(); else ctx.fill();
      }
      groups.push(traceVisible
        .map(row => ({ x: xOf(row.frequencyHz), y: yOf(row.responseDb!),
          readout: () => ({ title: `${row.frequencyHz.toLocaleString(undefined, { maximumFractionDigits: 2 })} Hz`,
          lines: [trace.name, `${row.responseDb! > 0 ? '+' : ''}${row.responseDb!.toFixed(3)} dB ${crosstalk ? row.floorLimited ? 'estimated detection floor' : 'leakage / driven' : 'relative to 1 kHz'}`,
            ...(row.annotation ? [row.annotation] : [`${Number.isFinite(row.levelDbFS) ? row.levelDbFS.toFixed(2) : 'Unavailable'} dBFS captured`]), 'Nearest measured point'] }) })));
      }
      ctx.restore();
      update({ left, top, width: w, height: h, points: [], groups });
    };
    draw();
    const observer = new ResizeObserver(draw); observer.observe(element);
    window.addEventListener("resize", draw);
    return () => { observer.disconnect(); window.removeEventListener("resize", draw); };
  }, [traces, startHz, endHz, bass, crosstalk, update]);
  return <div className="plot response-plot" {...events}>
    <canvas ref={canvas} role="img" aria-label={`${crosstalk ? 'Crosstalk leakage relative to driven channel' : 'Frequency response magnitude relative to 1 kHz'}, ${bass ? 'bass view 20–200 Hz, ' : ''}${visible.length} visible measured points across ${traces.length} traces`} />
    {!visible.length && <div className="plot-empty">{valid.length && bass ? 'No measured points between 20 and 200 Hz.' : empty}</div>}
    <PlotHover hover={hover} />
  </div>;
}
