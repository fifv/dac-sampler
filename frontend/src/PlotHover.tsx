import { useCallback, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { inspectPoint } from "./plotInspection";
import type { InspectionModel, InspectionPoint } from "./plotInspection";

type Hover = { model: InspectionModel; point: InspectionPoint };

export function usePlotHover() {
  const model = useRef<InspectionModel | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const refresh = useCallback(() => {
    const m = model.current, p = pointer.current;
    const point = m && p ? inspectPoint(m, p.x, p.y) : null;
    setHover(m && point ? { model: m, point } : null);
  }, []);
  const update = useCallback((next: InspectionModel | null) => {
    model.current = next;
    refresh();
  }, [refresh]);
  const clear = useCallback(() => { pointer.current = null; setHover(null); }, []);
  const move = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    refresh();
  }, [refresh]);
  return { hover, update, events: { onPointerMove: move, onPointerLeave: clear, onPointerCancel: clear } };
}

export function PlotHover({ hover }: { hover: Hover | null }) {
  if (!hover) return null;
  const { model: m, point: p } = hover;
  const readout = p.readout();
  const y = Math.max(m.top, Math.min(m.top + m.height, p.y));
  const rightSide = p.x < m.left + m.width / 2;
  return <div className="plot-inspection" aria-hidden="true">
    <span className="plot-crosshair vertical" style={{ left: p.x, top: m.top, height: m.height }} />
    <span className="plot-crosshair horizontal" style={{ left: m.left, top: y, width: m.width }} />
    <span className="plot-hover-point" style={{ left: p.x, top: y }} />
    <div className="plot-tooltip" style={{ top: m.top + 8, ...(rightSide ? { right: 24 } : { left: m.left + 8 }) }}>
      <strong>{readout.title}</strong>
      {readout.lines.map((line, i) => <span key={i}>{line}</span>)}
    </div>
  </div>;
}
