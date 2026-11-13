import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export function SplitPane({ axis, ratio, onChange, label, first, second, className = '', firstMin = 0, secondMin = 0 }: {
  axis: 'horizontal' | 'vertical'; ratio: number; onChange: (ratio: number) => void;
  label: string; first: ReactNode; second: ReactNode; className?: string; firstMin?: number; secondMin?: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [extent, setExtent] = useState(0);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const resize = () => setExtent(axis === 'horizontal' ? element.clientWidth : element.clientHeight);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [axis]);
  const drag = useRef<{ pointer: number; start: number } | null>(null);
  const available = Math.max(1, extent - 9);
  let lower = extent ? Math.max(.25, Math.min(.75, firstMin / available)) : .25;
  let upper = extent ? Math.min(.75, Math.max(.25, 1 - secondMin / available)) : .75;
  if (lower > upper) lower = upper = Math.max(.25, Math.min(.75, firstMin / (firstMin + secondMin)));
  const clamp = (value: number) => Math.max(lower, Math.min(upper, value));
  const size = clamp(ratio);
  return <div ref={root} className={`split-pane split-${axis} ${className}`}
    style={axis === 'horizontal' ? { gridTemplateColumns: `minmax(0, ${size}fr) 9px minmax(0, ${1 - size}fr)` }
      : { gridTemplateRows: `minmax(0, ${size}fr) 9px minmax(0, ${1 - size}fr)` }}>
    <div className="split-content">{first}</div>
    <div className="pane-divider" role="separator" tabIndex={0} aria-label={label}
      aria-orientation={axis === 'horizontal' ? 'vertical' : 'horizontal'} aria-valuemin={Math.round(lower * 100)} aria-valuemax={Math.round(upper * 100)}
      aria-valuenow={Math.round(size * 100)} aria-valuetext={`${Math.round(size * 100)} percent for first pane`}
      title="Drag to resize · arrow keys adjust · Shift for fine steps"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, start: size };
      }}
      onPointerMove={event => {
        if (drag.current?.pointer !== event.pointerId || !root.current) return;
        const bounds = root.current.getBoundingClientRect();
        onChange(clamp(axis === 'horizontal' ? (event.clientX - bounds.left - 4.5) / (bounds.width - 9)
          : (event.clientY - bounds.top - 4.5) / (bounds.height - 9)));
      }}
      onPointerUp={event => {
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { if (drag.current) onChange(drag.current.start); drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        const decrement = axis === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
        const increment = axis === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
        if (![decrement, increment, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        onChange(event.key === 'Home' ? lower : event.key === 'End' ? upper : clamp(size +
          (event.key === increment ? 1 : -1) * (event.shiftKey ? .005 : event.altKey ? .1 : .02)));
      }}><span /></div>
    <div className="split-content">{second}</div>
  </div>;
}
