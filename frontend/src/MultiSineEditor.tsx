import { Select } from './Select';
import { Slider } from './Slider';
import { NumberEditor } from './NumberEditor';
import { builtInSines, MAX_SINE_TONES, SINE_PRESETS, sineId, sineMix, sineTone } from './multiSine';
import type { MultiSineSettings, SineTone, StereoChannel, ToneChannel } from './multiSine';
import './multiSine.css';

function ActionIcon({ kind }: {kind:'copy'|'trash'}) {
  return <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
    {kind === 'copy' ? <><rect x="5" y="5" width="8" height="8" rx="1"/><path d="M10 3H3v7"/></>
      : <><path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 6v6M9 6v6"/></>}
  </svg>;
}

export function MultiSineEditor({ settings, channel, level, onChange }: {
  settings: MultiSineSettings; channel: StereoChannel; level: number;
  onChange: (settings: MultiSineSettings, mix?: {outputChannel: StereoChannel; level: number}) => void;
}) {
  const selected = settings.presets.find(p=>`custom:${p.id}` === settings.preset);
  const mix = sineMix(settings.tones,channel);
  const editTone = (id:string, patch:Partial<SineTone>) => onChange({...settings, tones:settings.tones.map(t=>t.id===id?{...t,...patch}:t)});
  const applyPreset = (preset:string) => {
    const custom = settings.presets.find(p=>`custom:${p.id}` === preset);
    if (custom) onChange({...settings, preset, name:custom.name, tones:custom.tones.map(t=>({...t,id:sineId()}))}, {outputChannel:custom.channel,level:custom.level});
    else onChange({...settings, preset, name:'', tones:builtInSines(preset,settings)});
  };
  const parameters = (patch:Partial<MultiSineSettings>) => {
    const next = {...settings,...patch};
    onChange({...next,tones:builtInSines(next.preset,next)});
  };
  const save = (copy = false) => {
    const name = settings.name.trim();
    if (!name) return;
    const id = !copy && selected ? selected.id : sineId();
    const preset = {id,name:copy?`${name.slice(0,75)} copy`:name,tones:settings.tones.map(t=>({...t})),channel,level};
    const presets = [...settings.presets];
    const index = presets.findIndex(p=>p.id === selected?.id);
    if (!copy && index >= 0) presets[index] = preset;
    else presets.splice(index < 0 ? presets.length : index+1,0,preset);
    onChange({...settings,presets,preset:`custom:${id}`,name:preset.name});
  };
  return <section className="multi-sine-editor" aria-label="Multi-sine editor">
    <div className="multi-sine-toolbar">
      <Select aria-label="Multi-sine preset" value={settings.preset} onValueChange={applyPreset}>
        {settings.preset === 'edited' && <option value="edited">Edited tones</option>}
        {SINE_PRESETS.map(([id,name])=><option key={id} value={id}>{name}</option>)}
        {settings.presets.map(p=><option key={p.id} value={`custom:${p.id}`}>{p.name}</option>)}
      </Select>
      <button className="button small" disabled={settings.tones.length >= MAX_SINE_TONES}
        onClick={()=>onChange({...settings,tones:[...settings.tones,sineTone()]})}>Add tone</button>
      <button className={`button small ${settings.advanced?'active':''}`} aria-pressed={settings.advanced}
        onClick={()=>onChange({...settings,advanced:!settings.advanced})}>Phase</button>
    </div>
    {settings.preset === 'harmonics' && <div className="multi-sine-parameters">
      <label>Fundamental / Hz<NumberEditor ariaLabel="Harmonic fundamental" testId="multi-fundamental" value={settings.fundamental} min={20} max={20000} step={100} fine={1} onCommit={fundamental=>parameters({fundamental})}/></label>
      <label>Harmonics<NumberEditor ariaLabel="Harmonic count" testId="multi-harmonics" value={settings.harmonics} min={1} max={32} step={1} fine={1} onCommit={harmonics=>parameters({harmonics:Math.round(harmonics)})}/></label>
    </div>}
    {settings.preset === 'log' && <div className="multi-sine-parameters">
      <label>Low / Hz<NumberEditor ariaLabel="Log-spaced low frequency" testId="multi-low" value={settings.low} min={20} max={settings.high-1} step={100} fine={1} onCommit={low=>parameters({low})}/></label>
      <label>High / Hz<NumberEditor ariaLabel="Log-spaced high frequency" testId="multi-high" value={settings.high} min={settings.low+1} max={20000} step={100} fine={1} onCommit={high=>parameters({high})}/></label>
      <label>Tones<NumberEditor ariaLabel="Log-spaced tone count" testId="multi-count" value={settings.count} min={2} max={32} step={1} fine={1} onCommit={count=>parameters({count:Math.round(count)})}/></label>
    </div>}
    <div className="multi-sine-column-labels" aria-hidden="true"><span/><span>Frequency / Hz</span><span>Level / dB</span><span>Channel</span><span/></div>
    <div className="multi-sine-tones">
      {settings.tones.map((tone,index)=><div className={`multi-sine-tone${tone.enabled?'':' tone-off'}`} key={tone.id}>
        <input type="checkbox" aria-label={`Enable tone ${index+1}`} checked={tone.enabled} onChange={e=>editTone(tone.id,{enabled:e.target.checked})}/>
        <div className="multi-tone-frequency">
          <NumberEditor ariaLabel={`Tone ${index+1} frequency`} testId={`multi-frequency-${index}`} value={tone.frequency} min={20} max={20000} step={100} fine={1} onCommit={frequency=>editTone(tone.id,{frequency})}/>
          <Slider aria-label={`Tone ${index+1} frequency slider`} aria-valuetext={`${tone.frequency} Hz`}
            min={20} max={20000} scale="log" step={0.001} keyboardStep={100} fineStep={1} value={tone.frequency}
            onValueChange={frequency=>editTone(tone.id,{frequency})}/>
        </div>
        <NumberEditor ariaLabel={`Tone ${index+1} relative level`} testId={`multi-level-${index}`} value={tone.levelDb} min={-90} max={12} step={1} fine={.1} onCommit={levelDb=>editTone(tone.id,{levelDb})}/>
        <Select aria-label={`Tone ${index+1} channel`} value={tone.channel} onValueChange={value=>editTone(tone.id,{channel:value as ToneChannel})}>
          <option value="inherit">Global</option><option value="left">Left</option><option value="right">Right</option><option value="both">Both</option>
        </Select>
        <div className="multi-tone-actions">
          <button title="Duplicate tone" aria-label={`Duplicate tone ${index+1}`} disabled={settings.tones.length>=MAX_SINE_TONES}
            onClick={()=>{const tones=[...settings.tones];tones.splice(index+1,0,{...tone,id:sineId()});onChange({...settings,tones});}}><ActionIcon kind="copy"/></button>
          <button className="danger" title="Delete tone" aria-label={`Delete tone ${index+1}`} onClick={()=>onChange({...settings,tones:settings.tones.filter(t=>t.id!==tone.id)})}><ActionIcon kind="trash"/></button>
        </div>
        {settings.advanced && <label className="multi-tone-phase" title="Phase at oscillator start. Frequency edits keep the oscillator running; phase edits restart this tone with a short fade.">Phase / °
          <NumberEditor ariaLabel={`Tone ${index+1} phase`} testId={`multi-phase-${index}`} value={tone.phase} min={-180} max={180} step={15} fine={1} onCommit={phase=>editTone(tone.id,{phase})}/>
        </label>}
      </div>)}
    </div>
    {!settings.tones.length && <p className="multi-sine-note">No tones. Add one or choose a preset.</p>}
    <div className="multi-sine-summary" role="status">
      <span>{settings.tones.filter(t=>t.enabled).length}/{settings.tones.length} active · max {MAX_SINE_TONES}</span>
      <span title="Shared linear attenuation based on the sum of amplitudes in the louder channel. Preserves relative tone levels without a limiter.">Headroom {mix.attenuationDb.toFixed(1)} dB</span>
    </div>
    <div className="multi-sine-save">
      <input aria-label="Multi-sine preset name" placeholder="Preset name…" maxLength={80} value={settings.name} onChange={e=>onChange({...settings,name:e.target.value})}/>
      <button className="button small" disabled={!settings.name.trim()} onClick={()=>save()}>{selected?'Update':'Save preset'}</button>
      {selected && <><button className="button icon-button small" title="Save a copy" aria-label="Save preset copy" onClick={()=>save(true)}><ActionIcon kind="copy"/></button>
        <button className="button icon-button small danger" title="Delete preset" aria-label="Delete multi-sine preset"
          onClick={()=>onChange({...settings,presets:settings.presets.filter(p=>p.id!==selected.id),preset:'edited'})}><ActionIcon kind="trash"/></button></>}
    </div>
    <p className="multi-sine-note">Relative tone levels · shared headroom · master sets a peak ceiling.{selected?' Edit the name and Update to rename.':''}</p>
  </section>;
}
