import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {flushSync} from 'react-dom';
import {ControlDispatch,mergePatch} from './controlDispatch';
import type {Intent} from './controlDispatch';
import { backendUrls } from './backendApi';
import { responseId } from './responseLibrary';
import { defaultDeviceName, orderedPlaybackDevices } from './deviceName';
import type { GeneratorSettings } from './audio';
import type { OutputDevice, SavedOutput, OutputAccess } from './outputDevices';
import type { SweepSettings, SweepState } from './responseRunner';
import type { CrosstalkSettings, CrosstalkState } from './crosstalkRunner';
import type { DistortionSettings, DistortionState } from './distortionRunner';

export interface ControlSettings {
 generator:GeneratorSettings; sweep:SweepSettings; multitone:SweepSettings;
 responseMode:'sweep'|'multitone'; crosstalk:CrosstalkSettings; distortion:DistortionSettings;
}
export type ControlPatch=Omit<Partial<ControlSettings>,'generator'>&{generator?:Partial<GeneratorSettings>};
export interface PlaybackState {
 settings:ControlSettings; outputs:OutputDevice[]; output:SavedOutput; routingSupported:boolean;
 outputAccess?:OutputAccess;outputAccessError?:string;
 playing:boolean; starting:boolean; audioError:string; outputRate:number|null; playbackBlocked:boolean;
 captureReady:boolean; channels:number; visible:boolean;
 response:SweepState; separation:CrosstalkState; distortion:DistortionState;
}
export interface PlaybackDevice {id:string;name:string;online:boolean;state:PlaybackState|null}
export interface PlaybackLease {deviceId:string;runId:string;kind:string}
export type ControlAction='patch'|'output'|'start'|'stop'|'response'|'separation'|'distortion';
export const isMeasurement=(action:string)=>['response','separation','distortion'].includes(action);
function stored(key:string,fallback:string,session=false){try{return (session?sessionStorage:localStorage).getItem(key)||fallback;}catch{return fallback;}}
function persist(key:string,value:string,session=false){try{(session?sessionStorage:localStorage).setItem(key,value);}catch{/* Connection still works without storage. */}}

export function useRemoteControl(){
 const [identity]=useState(()=>{const id=stored('dac-sampler.tab-id',responseId([]),true);persist('dac-sampler.tab-id',id,true);return id;});
 const [selfId,setSelfId]=useState(identity);
 const identityRef=useRef(identity);
 const [name,setNameState]=useState(()=>{const saved=stored('dac-sampler.device-name','');return saved&&!/^Browser [\da-f]{4}$/i.test(saved)?saved:defaultDeviceName(navigator.userAgent);});
 const nameRef=useRef(name);nameRef.current=name;
 const [target,setTargetState]=useState(()=>stored('dac-sampler.playback-target','self'));
 const [devices,setDevices]=useState<PlaybackDevice[]>([]);
 const [lease,setLease]=useState<PlaybackLease|null>(null);
 const [online,setOnline]=useState(false);
 const [error,setError]=useState('');
 const [intents,setIntents]=useState<Intent[]>([]);
 const [latency,setLatency]=useState<number|null>(null);
 const [,commitCommand]=useState(0);
 const handle=useRef<(action:ControlAction,payload:unknown,id:string)=>Promise<void>>(async()=>{});
 const lost=useRef<()=>void>(()=>{});
 const state=useRef<PlaybackState|null>(null);
 const socket=useRef<WebSocket|null>(null);
 const requests=useRef(new Map<string,{resolve:()=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>());
 const publishNow=useRef(()=>{});
 const transport=useRef<(intent:Intent)=>Promise<void>>(async()=>{});
 const dispatcher=useRef<ControlDispatch|null>(null);
 if(!dispatcher.current)dispatcher.current=new ControlDispatch(i=>transport.current(i),setIntents,error=>setError(error instanceof Error?error.message:'Command failed'));
 const send=(value:unknown)=>{if(socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify(value));};
 const finish=(id:string)=>send({type:'finish',id});
 useEffect(()=>{
  let disposed=false,retry:ReturnType<typeof setTimeout>;
  const connect=()=>{
   const url=new URL(backendUrls.socket);url.pathname='/ws/control';
   const ws=new WebSocket(url);socket.current=ws;
   let lastSeen=Date.now(),lastPing=0;
   let lastState:PlaybackState|null=null,lastName='';
   ws.onopen=()=>ws.send(JSON.stringify({type:'hello',id:identityRef.current,name:nameRef.current}));
   ws.onmessage=event=>{
    lastSeen=Date.now();
    const m=JSON.parse(event.data);
    if(m.type==='welcome'){identityRef.current=m.id;persist('dac-sampler.tab-id',m.id,true);setSelfId(m.id);setOnline(true);setError('');lastState=null;publish();}
    if(m.type==='devices'){setDevices(m.devices);setLease(m.lease);}
    if(m.type==='command'){
     void (async()=>{
      let error='';try{await handle.current(m.action,m.payload,m.id);}catch(e){error=e instanceof Error?e.message:'Playback command failed';}
      // Commit and publish the host's actual state before its acknowledgement.
      // A timer here can be delayed by a second or more in background tabs.
      flushSync(()=>commitCommand(v=>v+1));
      if(ws.readyState===WebSocket.OPEN){publish();ws.send(JSON.stringify({type:'ack',id:m.id,error}));}
     })();
    }
    if(m.type==='ack'){
     const request=requests.current.get(m.id);if(!request)return;
     clearTimeout(request.timer);requests.current.delete(m.id);
     if(m.error)request.reject(new Error(m.error));else request.resolve();
    }
   };
   ws.onclose=()=>{
    if(disposed)return;setOnline(false);setLease(null);lost.current();dispatcher.current?.reset();
    setDevices(old=>old.map(d=>({...d,online:false})));
    for(const request of requests.current.values()){clearTimeout(request.timer);request.reject(new Error('Control connection lost. No command will be replayed.'));}
    requests.current.clear();retry=setTimeout(connect,1500);
   };
   const publish=()=>{
    if(ws.readyState!==WebSocket.OPEN||!state.current)return;
    if(Date.now()-lastSeen>9000){lost.current();setOnline(false);ws.close();return;}
    if(Date.now()-lastPing>3000){ws.send(JSON.stringify({type:'ping'}));lastPing=Date.now();}
    const next=state.current;
    if(lastName===nameRef.current&&lastState&&Object.keys(next).every(key=>next[key as keyof PlaybackState]===lastState![key as keyof PlaybackState]))return;
    ws.send(JSON.stringify({type:'publish',name:nameRef.current,state:next}));lastState=next;lastName=nameRef.current;
   };
   publishNow.current=publish;
   const timer=setInterval(publish,1000); // Heartbeat/fallback, not control latency.
   ws.addEventListener('close',()=>clearInterval(timer),{once:true});
  };
  connect();
  return()=>{disposed=true;publishNow.current=()=>{};clearTimeout(retry);dispatcher.current?.reset();socket.current?.close();for(const p of requests.current.values()){clearTimeout(p.timer);p.reject(new Error('Control closed'));}requests.current.clear();};
 },[identity]);
 useLayoutEffect(()=>{publishNow.current();});
 const request=async(message:Record<string,unknown>)=>{
  if(socket.current?.readyState!==WebSocket.OPEN)throw new Error('Control connection is offline.');
  const id=responseId([...requests.current.keys()]);
  await new Promise<void>((resolve,reject)=>{
   const timer=setTimeout(()=>{requests.current.delete(id);reject(new Error('Playback device did not confirm the command.'));},14000);
   requests.current.set(id,{resolve,reject,timer});
   send({...message,id});
  });
 };
 transport.current=async intent=>{
  const start=performance.now();await request({type:'command',to:intent.target,action:intent.action,payload:intent.payload});
  setLatency(Math.round(performance.now()-start));
 };
 const command=(action:ControlAction,payload?:unknown)=>{
  const to=target==='self'?selfId:target;
  if(!online){setError('Control connection is offline.');return;}
  setError('');
  dispatcher.current!.enqueue(to,action,payload);
 };
 const patch=(value:ControlPatch)=>command('patch',value);
 const selectTarget=(id:string)=>{dispatcher.current?.discardQueued();setTargetState(id);persist('dac-sampler.playback-target',id);setError('');setLatency(null);};
 const setName=(value:string)=>{value=value.trim().slice(0,80)||'Browser';setNameState(value);persist('dac-sampler.device-name',value);};
 const forgetDevice=async(id:string)=>{
  if(id===selfId||devices.find(d=>d.id===id)?.online)return;
  setError('');
  try{
   await request({type:'forget',to:id});
   setTargetState(current=>{if(current!==id)return current;persist('dac-sampler.playback-target','self');return 'self';});
  }catch(e){setError(e instanceof Error?e.message:'Could not remove device.');}
 };
 const selectedIntents=intents.filter(i=>i.target===(target==='self'?selfId:target));
 const draft=selectedIntents.filter(i=>i.action==='patch').reduce((p,i)=>mergePatch(p,i.payload as ControlPatch),{} as ControlPatch);
 const pendingAction=selectedIntents.filter(i=>i.action!=='patch'&&i.action!=='output').at(-1)?.action;
 const pendingOutput=selectedIntents.filter(i=>i.action==='output').at(-1)?.payload as string|undefined;
 return {selfId,name,setName,target,selectTarget,devices:orderedPlaybackDevices(devices,selfId),forgetDevice,lease,online,error,setError,pending:selectedIntents.length,pendingAction,pendingOutput,draft,latency,handle,lost,state,finish,command,patch};
}
