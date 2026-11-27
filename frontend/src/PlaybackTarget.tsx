import { Select } from './Select';
import {playbackDeviceLabel} from './deviceName';
import type { useRemoteControl } from './remoteControl';
import {StatusMessage} from './StatusMessage';
import type {ReactNode,RefObject} from 'react';
import {GearIcon} from './GearIcon';
import './remoteControl.css';
export function PlaybackTarget({control,blocked,enable,audioError='',outputHint='',outputControls,onConfigure,needsSetup,configureRef,configureOpen}:{control:ReturnType<typeof useRemoteControl>;blocked:boolean;enable:()=>void;audioError?:string;outputHint?:string;outputControls?:ReactNode;onConfigure:()=>void;needsSetup:boolean;configureRef:RefObject<HTMLButtonElement|null>;configureOpen:boolean}){
 const remote=control.target!=='self';
 const device=control.devices.find(d=>d.id===(remote?control.target:control.selfId));
 const renderDevice=(value:string)=>{
  const self=value==='self';
  const entry=self?{name:control.name,id:control.selfId,online:control.online}:control.devices.find(d=>d.id===value);
  const name=entry?.name||'Saved device';
  // Only split our generated browser/platform names; preserve custom names verbatim.
  const parts=/^(Chrome|Edge|Firefox|Opera|Safari|Browser) · (Android|iPhone|iPad|Windows|Mac|Linux|device)$/.exec(name);
  const status=self?'This device':entry?.online?'Online':'Offline';
  return <span className="playback-device-option" title={`${name} · ${(entry?.id||value).slice(-4)} · ${status}`}>
   <span className="playback-device-name">{parts?.[1]||name}</span>
   {parts&&<span className="device-tag platform">{parts[2]}</span>}
   <span className="playback-device-id">{(entry?.id||value).slice(-4)}</span>
   <span className={`device-tag device-presence ${self?'local':entry?.online?'online':'offline'}`}>{status}</span>
  </span>;
 };
 const pendingText=control.pendingAction==='stop'?'Stopping playback…':control.pendingAction==='start'?'Starting playback…':control.pendingAction?'Starting measurement…':'Applying settings…';
 const message=control.pending?pendingText:control.error||audioError||(!control.online?'Connecting remote control…':remote
   ? !device?.online?'Selected playback device is offline.':device.state?.playbackBlocked?`Browser blocked playback. Tap Enable remote playback on ${device.name}.`:outputHint||`Ready · ${device.name}`
   :blocked?'Browser blocked playback. Enable it here, then retry.':outputHint||'Ready');
 return <section className="playback-target" aria-label="Playback device control">
  <div className="playback-route" role="group" aria-label="Playback route">
  <label className="route-device"><span className="route-caption">Device</span><Select aria-label="Playback device" value={control.target} onValueChange={control.selectTarget} renderOption={renderDevice}
    optionAction={id=>id!=='self'&&control.online&&!control.devices.find(d=>d.id===id)?.online?{
      label:`Remove offline device ${control.devices.find(d=>d.id===id)?.name||'Saved device'} · ${id.slice(-4)}`,
      run:()=>void control.forgetDevice(id),
    }:undefined}>
   <option value="self">This device · {playbackDeviceLabel({name:control.name,id:control.selfId})}</option>
   {control.devices.filter(d=>d.id!==control.selfId).map(d=><option key={d.id} value={d.id}>{playbackDeviceLabel(d)}{d.online?'':' · offline'}</option>)}
   {remote&&!device&&<option value={control.target}>Saved device · offline</option>}
  </Select></label>
  <svg className="route-arrow" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M2 8h11m-4-4 4 4-4 4"/></svg>
  {outputControls}
  <button ref={configureRef} className={`button small playback-configure${needsSetup?' primary':''}`} onClick={onConfigure} aria-haspopup="dialog"
    aria-expanded={configureOpen} aria-controls={configureOpen?'playback-configuration':undefined}>
   <GearIcon/><span>{needsSetup?'Setup output':'Configure'}</span>
  </button>
  </div>
  <StatusMessage text={control.lease&&!control.pending&&!control.error&&!audioError?`Measurement running on ${control.devices.find(d=>d.id===control.lease?.deviceId)?.name||'playback device'}`:message}
    tone={control.pending?'busy':control.error||audioError?'error':'normal'}
    meta={control.latency!==null?<span title="Last command acknowledgement, including work on the playback device">{control.latency} ms</span>:undefined}
    action={blocked&&!remote?<button className="button small" onClick={enable}>Enable remote playback</button>:undefined}/>
 </section>;
}
