import {useRef} from 'react';
import type {RefObject} from 'react';

/** Resize the monitor in document flow; the generator stays at its natural height. */
export function MonitorResizer({monitor,height,onChange}:{monitor:RefObject<HTMLElement|null>;height:number;onChange:(height:number)=>void}) {
  const drag=useRef<{id:number;y:number;height:number;saved:number;scroll:number}|null>(null);
  const scrollTop=()=>monitor.current?.parentElement?.scrollTop??0;
  const clamp=(value:number)=>Math.max(420,Math.min(2400,Math.round(value)));
  return <div className="monitor-resizer" role="separator" aria-label="Resize live graphs" aria-orientation="horizontal"
    aria-valuemin={420} aria-valuemax={2400} aria-valuenow={height||Math.round(monitor.current?.getBoundingClientRect().height??420)}
    aria-valuetext={height?`${height} pixels`:'Automatic height'} tabIndex={0}
    title="Drag to stretch graphs · arrows resize · double-click or Home resets"
    onDoubleClick={()=>onChange(0)}
    onPointerDown={event=>{
      if(event.button!==0||!monitor.current)return;
      event.preventDefault();event.currentTarget.focus({preventScroll:true});event.currentTarget.setPointerCapture(event.pointerId);
      drag.current={id:event.pointerId,y:event.clientY,height:monitor.current.getBoundingClientRect().height,saved:height,scroll:scrollTop()};
    }}
    onPointerMove={event=>{const d=drag.current;if(d?.id===event.pointerId)onChange(clamp(d.height+event.clientY-d.y+scrollTop()-d.scroll));}}
    onPointerUp={event=>{drag.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}
    onPointerCancel={()=>{if(drag.current)onChange(drag.current.saved);drag.current=null;}}
    onLostPointerCapture={()=>{drag.current=null;}}
    onKeyDown={event=>{
      if(!['ArrowUp','ArrowDown','Home'].includes(event.key))return;
      event.preventDefault();
      onChange(event.key==='Home'?0:clamp((monitor.current?.getBoundingClientRect().height??420)+(event.key==='ArrowDown'?1:-1)*(event.shiftKey?2:event.altKey?100:20)));
    }}><span/></div>;
}
