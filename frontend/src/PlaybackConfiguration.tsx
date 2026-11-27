import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {CSSProperties,RefObject} from 'react';
import {GearIcon} from './GearIcon';
import type {OutputAccess} from './outputDevices';
import './outputSetup.css';

export function PlaybackConfiguration({open,onClose,anchor,supported,chooser,busy,needsSetup,onDiscover,
 remote,online,localName,onRename,outputRate,onRefresh,locked,blocked,onEnable,access,outputCount,outputSelected,accessError}:{
 open:boolean;onClose:()=>void;anchor:RefObject<HTMLButtonElement|null>;supported:boolean;chooser:boolean;busy:boolean;
 needsSetup:boolean;onDiscover:()=>void;remote:boolean;online:boolean;localName:string;onRename:(name:string)=>void;
 outputRate:number|null;onRefresh:()=>void;locked:boolean;blocked:boolean;onEnable:()=>void;
 access:OutputAccess;outputCount:number;outputSelected:boolean;accessError:string;
}){
 const popup=useRef<HTMLElement>(null),accessButton=useRef<HTMLButtonElement>(null);
 const [nameDraft,setNameDraft]=useState(localName);
 const [position,setPosition]=useState<CSSProperties>({visibility:'hidden'});
 const accessReady=access!=='denied'&&(access==='granted'||outputCount>0);
 const accessMessage=busy?'Waiting for browser permission…':accessError|| (accessReady
  ?outputCount?`${outputCount} ${outputCount===1?'output':'outputs'} available${outputSelected?'':' · choose Playback output from the list.'}`:'Access granted, but no named outputs were exposed. Try Refresh outputs.'
  :access==='denied'?'Device access was denied or cancelled.':'Permission has not been confirmed.');
 useEffect(()=>{setNameDraft(localName);},[localName]);
 useLayoutEffect(()=>{
  if(!open)return;
  const place=()=>{
   const trigger=anchor.current,panel=popup.current;if(!trigger||!panel)return;
   const rect=trigger.getBoundingClientRect(),gap=6,edge=8;
   const width=Math.min(350,window.innerWidth-edge*2);
   const above=Math.max(0,rect.top-gap-edge),below=Math.max(0,window.innerHeight-rect.bottom-gap-edge);
   const naturalHeight=panel.scrollHeight+2;
   const upwards=below<naturalHeight&&above>below;
   const maxHeight=Math.min(window.innerHeight-edge*2,Math.max(100,upwards?above:below));
   const height=Math.min(naturalHeight,maxHeight);
   const top=Math.max(edge,Math.min(upwards?rect.top-gap-height:rect.bottom+gap,window.innerHeight-edge-height));
   setPosition({width,maxHeight,left:Math.max(edge,Math.min(rect.right-width,window.innerWidth-edge-width)),top,visibility:'visible'});
  };
  place();const observer=new ResizeObserver(place);if(popup.current)observer.observe(popup.current);
  window.addEventListener('resize',place);document.addEventListener('scroll',place,true);
  return()=>{observer.disconnect();window.removeEventListener('resize',place);document.removeEventListener('scroll',place,true);};
 },[open,anchor]);
 const dismiss=()=>{onClose();anchor.current?.focus({preventScroll:true});};
 useEffect(()=>{
  if(!open)return;
  const target=needsSetup&&!remote?accessButton.current:popup.current?.querySelector<HTMLElement>('input')??popup.current?.querySelector<HTMLElement>('button');
  target?.focus({preventScroll:true});
 },[open]);
 useEffect(()=>{
  if(!open)return;
  const outside=(event:PointerEvent)=>{
   if(!busy&&!popup.current?.contains(event.target as Node)&&!anchor.current?.contains(event.target as Node))onClose();
  };
  const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();dismiss();}};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
 },[open,busy]);
 if(!open)return null;
 return <section ref={popup} id="playback-configuration" role="dialog" aria-modal="false" aria-labelledby="playback-configuration-title"
  className="playback-configuration configuration-popover" style={position}>
  <div className="configuration-heading"><h2 id="playback-configuration-title"><GearIcon/>{needsSetup?'Setup output':'Playback settings'}</h2>
   <button className="button icon-button" onClick={dismiss} title="Close configuration" aria-label="Close configuration">
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
   </button>
  </div>
  {!remote&&<form className="configuration-name" onSubmit={event=>{event.preventDefault();if(nameDraft.trim())onRename(nameDraft);}}>
   <label htmlFor="playback-browser-name">Browser name</label><input id="playback-browser-name" value={nameDraft} maxLength={80}
    onChange={event=>setNameDraft(event.target.value)} autoComplete="off"/>
   <button className="button small" disabled={!nameDraft.trim()||nameDraft.trim()===localName}>Save</button>
  </form>}
  <div className="configuration-clock"><span>Playback clock</span><span>{outputRate?`${(outputRate/1000).toFixed(1)} kHz`:'Available after playback starts'}</span></div>
  {supported&&<div className="configuration-actions">
   {!remote&&<button ref={accessButton} type="button" className={`button small${!accessReady?' primary':''}`} disabled={!online||busy||locked} onClick={accessReady?onRefresh:onDiscover}>
    {accessReady&&<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M13 3v4H9M3 13V9h4M12.5 6a5 5 0 0 0-9-1M3.5 10a5 5 0 0 0 9 1"/></svg>}
    {accessReady?'Refresh outputs':'Allow device access'}
   </button>}
   <span className={`configuration-access-state${accessReady?' access-success':access==='denied'?' access-error':''}`} role="status" aria-live="polite" title={accessMessage}>
    {accessReady&&!busy&&<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>}
    <span>{busy?'Requesting access…':accessReady?`Access allowed · ${outputCount} ${outputCount===1?'output':'outputs'}`:access==='denied'?'Access denied':'Access needed'}</span>
   </span>
  </div>}
  {supported&&accessError&&<p className="access-error" role="alert">{accessError}</p>}
  {remote&&<p>Change naming and device permissions on the playback device.</p>}
  {!supported&&<p>Change the audio route in the playback device’s system settings.</p>}
  {!remote&&supported&&!accessReady&&<p>{chooser?'Grant output access in the browser picker, then choose it in the routing row.':'Microphone permission reveals output names. The input is released immediately after discovery; nothing is recorded.'}</p>}
  {blocked&&!remote&&<button className="button small" onClick={onEnable}>Enable remote playback</button>}
 </section>;
}
