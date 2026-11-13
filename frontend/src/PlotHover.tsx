import { useCallback, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { inspectPoint } from "./plotInspection";
import type { InspectionModel, InspectionPoint } from "./plotInspection";

type Hover = { model: InspectionModel; point: InspectionPoint };

export function usePlotHover() {
  const model = useRef<InspectionModel | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const touch = useRef<number | null>(null);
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
    if (event.pointerType !== 'mouse' && touch.current !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    let x = event.clientX - rect.left, y = event.clientY - rect.top;
    const m = model.current;
    // Captured touch drags can cross the plot's edge. Keep inspecting the last
    // frequency/time on that edge instead of dropping the readout mid-gesture.
    if (touch.current === event.pointerId && m) {
      x = Math.max(m.left, Math.min(m.left + m.width, x));
      y = Math.max(m.top, Math.min(m.top + m.height, y));
    }
    pointer.current = { x, y };
    refresh();
  }, [refresh]);
  const down = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    touch.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    move(event);
  }, [move]);
  const end = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (touch.current !== event.pointerId) return;
    touch.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    clear();
  }, [clear]);
  const leave = useCallback(() => { if (touch.current === null) clear(); }, [clear]);
  return { hover, update, events: { onPointerDown: down, onPointerMove: move, onPointerUp: end,
    onPointerLeave: leave, onPointerCancel: end, onLostPointerCapture: end } };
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
