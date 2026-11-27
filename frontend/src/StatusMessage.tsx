import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import './statusMessage.css';
export type MessageTone='normal'|'error'|'busy'|'success';
/** A fixed-height message slot. Full text opens above the layout, never pushes it. */
export function StatusMessage({text,tone='normal',action,meta}:{text:string;tone?:MessageTone;action?:ReactNode;meta?:ReactNode}){
 const [open,setOpen]=useState(false);const root=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(!open)return;
  const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false);};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[open]);
 return <div ref={root} className={`status-message ${tone}`}>
  <button type="button" className="status-message-trigger" aria-expanded={open} aria-label={text?`Message details: ${text}`:'No status message'}
   onClick={()=>setOpen(!open)} disabled={!text} title={text}>
   <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 7v5M8 4v1"/></svg>
   <span role={tone==='error'?'alert':'status'} aria-live="polite">{text||'\u00a0'}</span>
  </button>
  {meta&&<span className="status-message-meta">{meta}</span>}{action}
  {open&&text&&<div className="status-message-popover" role="region" aria-label="Message details">{text}</div>}
 </div>;
}
export function MeasurementStatus({phase,progress,message,active=false,error=false}:{phase:string;progress:ReactNode;message:string;active?:boolean;error?:boolean}){
 return <div className="measurement-status">
  <div className="measurement-status-heading"><span className={active?'response-running':''}>{phase}</span><span className="response-progress">{progress}</span></div>
  <StatusMessage text={message} tone={error&&phase!=='Cancelled'?'error':active?'busy':'normal'}/>
 </div>;
}
