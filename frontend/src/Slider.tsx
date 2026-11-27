import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import { sliderKeyValue, sliderPosition, sliderValue } from './sliderMath';
import type { SliderScale } from './sliderMath';
import './slider.css';

/** Shared controlled slider. Pointer changes are immediate; a gesture commits
 * once on release. No wheel handling, so scrolling does not alter values. */
export function Slider({ value, min, max, step = 1, keyboardStep = step, fineStep = step,
  scale = 'linear', onValueChange, onValueCommit, disabled = false, className = '',
  'aria-label': label, 'aria-valuetext': valueText, title,
}: {
  value: number; min: number; max: number; step?: number; keyboardStep?: number; fineStep?: number;
  scale?: SliderScale; onValueChange: (value: number) => void; onValueCommit?: (value: number) => void;
  disabled?: boolean; className?: string; 'aria-label': string; 'aria-valuetext'?: string; title?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; start:number} | null>(null);
  const current = useRef(value); current.current = value;
  const [dragging, setDragging] = useState(false);
  const inactive = disabled || max <= min;
  const change = (next:number) => { if (next !== current.current) { current.current = next; onValueChange(next); } };
  const point = (event:PointerEvent<HTMLDivElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    change(sliderValue((event.clientX - r.left - 8) / Math.max(1,r.width - 16),min,max,scale,step));
  };
  const finish = (event:PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (drag.current?.id !== event.pointerId) return;
    const start = drag.current.start;
    drag.current = null; setDragging(false);
    if (cancelled) change(start); else onValueCommit?.(current.current);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => {
    if (!inactive || !drag.current) return;
    const id = drag.current.id; drag.current = null; setDragging(false);
    if (root.current?.hasPointerCapture(id)) root.current.releasePointerCapture(id);
  }, [inactive]);
  return <div ref={root} role="slider" tabIndex={inactive ? -1 : 0}
    aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    aria-valuetext={valueText} aria-disabled={inactive} aria-orientation="horizontal" title={title}
    className={`custom-slider ${className}${dragging ? ' dragging' : ''}`}
    style={{'--slider-position':`${sliderPosition(value,min,max,scale)*100}%`} as CSSProperties}
    onPointerDown={event=>{
      if (inactive || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault(); event.currentTarget.focus({preventScroll:true});
      drag.current = {id:event.pointerId,start:current.current}; setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId); point(event);
    }}
    onPointerMove={event=>{if (drag.current?.id === event.pointerId && !inactive) point(event);}}
    onPointerUp={event=>{if (drag.current?.id === event.pointerId && !inactive) point(event);finish(event);}}
    onPointerCancel={event=>finish(event,true)} onLostPointerCapture={event=>finish(event)}
    onKeyDown={event=>{
      if (inactive) return;
      const next = sliderKeyValue(event.key,current.current,min,max,keyboardStep,fineStep,event.shiftKey,event.altKey);
      if (next === null) return;
      event.preventDefault(); change(next); onValueCommit?.(next);
    }}>
    <span className="slider-track" aria-hidden="true"><span className="slider-fill"/><span className="slider-thumb"/></span>
  </div>;
}
