import {StatusMessage} from './StatusMessage';
import { Select } from './Select';
import { useEffect, useRef, useState } from 'react';
import { backendRequest } from './backendApi';
import { decodeResponseLibrary, emptyLibrary, RESPONSE_LIBRARY_KEY } from './responseLibrary';
import type { ResponseLibrary as Library, SavedResponse } from './responseLibrary';

export function useResponseLibrary() {
  const [legacy] = useState(() => {
    try { return { library: decodeResponseLibrary(localStorage.getItem(RESPONSE_LIBRARY_KEY)), error: '' }; }
    catch { return { library: emptyLibrary(), error: 'Saved measurements could not be loaded. Existing storage has not been changed.' }; }
  });
  const [library, setLibrary] = useState(emptyLibrary);
  const [storageError, setStorageError] = useState(legacy.error);
  const [busy,setBusy] = useState(false);
  const [loaded,setLoaded] = useState(false);
  const [importNote,setImportNote] = useState('');
  const current = useRef(library); current.current=library;
  const pending = useRef(0);
  const writes = useRef(Promise.resolve());
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    pending.current++;
    mutation.current++;
    setBusy(true);
    const result = writes.current.then(operation);
    writes.current = result.then(()=>{},()=>{}).finally(()=>{
      if (--pending.current === 0) setBusy(false);
    });
    return result;
  }
  const mutation = useRef(0);
  const visibility = useRef<{showCurrent?:boolean; traces?:Record<string,boolean>}>({});
  const apply = (next:Library) => {
    next.traces.sort((a,b)=>a.savedAt.localeCompare(b.savedAt)||a.id.localeCompare(b.id));
    const value = {...next,showCurrent:visibility.current.showCurrent ?? true,
      traces:next.traces.map(t=>({...t,visible:visibility.current.traces?.[t.id] ?? false}))};
    current.current=value;setLibrary(value);setLoaded(true);
  };
  const refresh = async () => {
    const next = await backendRequest<Library>('/api/measurements');
    apply(decodeResponseLibrary(JSON.stringify(next)));
  };
  useEffect(()=>{
    try { visibility.current=JSON.parse(localStorage.getItem('dac-sampler.shared-trace-visibility.v1')||'{}'); } catch { /* Defaults. */ }
    let live=true;
    const poll=async()=>{
      if(pending.current)return;
      const generation=mutation.current;
      try {
        const next=await backendRequest<Library>('/api/measurements');
        if(live&&!pending.current&&generation===mutation.current){apply(decodeResponseLibrary(JSON.stringify(next)));setStorageError('');}
      } catch(error){if(live)setStorageError(error instanceof Error?error.message:'Shared library unavailable');}
    };
    void poll();const timer=setInterval(()=>void poll(),2000);
    return()=>{live=false;clearInterval(timer);};
  },[]);
  const rememberVisibility=(next:Library)=>{
    visibility.current={...visibility.current,showCurrent:next.showCurrent,traces:{...visibility.current.traces,...Object.fromEntries(next.traces.map(t=>[t.id,t.visible]))}};
    try{localStorage.setItem('dac-sampler.shared-trace-visibility.v1',JSON.stringify(visibility.current));}catch{/* Shared save still succeeded. */}
  };
  const commit = async (next: Library) => {
    if(!loaded)return false;
    const recordsChanged=next.traces.length!==library.traces.length||next.traces.some(trace=>{
      const old=library.traces.find(t=>t.id===trace.id);return !old||old.name!==trace.name;
    });
    if(!recordsChanged){rememberVisibility(next);apply(current.current);return true;}
    return enqueue(async()=>{
    try {
      // Diff against the same render that produced the user's edit, not a poll
      // that may have arrived since. New traces on another screen aren't deletes.
      const previous=library;
      for(const trace of next.traces){
        const old=previous.traces.find(t=>t.id===trace.id);
        if(!old || old.name!==trace.name){
          await backendRequest(`/api/measurements/${encodeURIComponent(trace.id)}`,'PUT',{...trace,revision:old?.revision??0});
        }
      }
      for(const old of previous.traces)if(!next.traces.some(t=>t.id===old.id))
        await backendRequest(`/api/measurements/${encodeURIComponent(old.id)}?revision=${old.revision??0}`,'DELETE');
      for(const trace of next.traces)if(!previous.traces.some(t=>t.id===trace.id)){
        rememberVisibility({...current.current,traces:[...current.current.traces,trace]});
      }
      await refresh();setStorageError('');return true;
    } catch(error){setStorageError(error instanceof Error?error.message:'Could not save to the shared library');return false;}
    });
  };
  const importExisting=async()=>{
    if(pending.current)return;
    return enqueue(async()=>{
    try{
      const result=await backendRequest<{added:number;existing:number}>('/api/measurements/import','POST',{traces:legacy.library.traces});
      await refresh();setStorageError('');setImportNote(`Imported ${result.added}; ${result.existing} already shared. Browser originals kept.`);
    }catch(error){setStorageError(error instanceof Error?error.message:'Import failed');}
    });
  };
  return { library, commit, storageError:storageError||legacy.error, busy, loaded, importExisting, importNote, legacyCount:legacy.library.traces.length };
}

function TraceName({trace,rename}:{trace:SavedResponse;rename:(name:string)=>Promise<boolean>}) {
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(input.current && document.activeElement!==input.current) input.current.value=trace.name;
  },[trace.name]);
  return <input ref={input} aria-label={`Rename ${trace.name}`} defaultValue={trace.name} maxLength={160}
    onBlur={async event=>{
      const field=event.currentTarget, next=field.value.trim()||trace.name;
      field.value=next;
      if(next!==trace.name && !await rename(next) && field.value===next && document.activeElement!==field) field.value=trace.name;
    }}
    onKeyDown={event=>{
      if(event.key==='Escape')event.currentTarget.value=trace.name;
      if(event.key==='Enter'||event.key==='Escape')event.currentTarget.blur();
    }}/>;
}

export function ResponseLibrary({ library, commit, storageError, canSave, onSave, busy, legacyCount, importExisting, importNote }: {
  library: Library; commit: (library: Library) => Promise<boolean>; storageError: string;
  canSave: boolean; onSave: (name: string) => Promise<boolean>;
  busy:boolean; legacyCount:number; importExisting:()=>Promise<void>; importNote:string;
}) {
  const prefixKey='dac-sampler.measurement-prefix';
  const [name, setName] = useState(()=>{try{return localStorage.getItem(prefixKey)||'';}catch{return '';}});
  const changePrefix=(value:string)=>{
    setName(value);setSaved(false);setSaveError('');
    try{localStorage.setItem(prefixKey,value);}catch{/* Keep the session preference. */}
  };
  const recent=[...new Set([...library.traces].reverse().flatMap(trace=>{
    const match=/^(.+) · (?:\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}|\d{1,2}:\d{2}:\d{2}(?: [AP]M)?)$/i.exec(trace.name);
    return match?[match[1]]:[];
  }))].slice(0,16);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const [deleted, setDeleted] = useState<{ trace: SavedResponse; index: number } | null>(null);
  const patch = (id: string, changes: Partial<SavedResponse>) => commit({ ...library,
    traces: library.traces.map(trace => trace.id === id ? { ...trace, ...changes } : trace) });
  return <div className="response-library">
    <form className="response-save-bar" onSubmit={async event => {
      event.preventDefault();
      if (!canSave) return;
      setSaveError(''); setSaved(false);
      try {
        if (await onSave(name)) setSaved(true);
      } catch (error) {
        setSaveError(`Could not save measurement: ${error instanceof Error ? error.message : 'unexpected browser error'}. Your current result is still available.`);
      }
    }}>
      <div className="measurement-prefix"><input aria-label="Measurement name prefix" placeholder="Name prefix (optional)" title="The save date and time are appended automatically" value={name} maxLength={138}
        onChange={event => changePrefix(event.target.value)} />
        <Select aria-label="Recent measurement prefixes" title="Recent measurement prefixes" value={name} onValueChange={changePrefix}>
          <option value="">Use output name</option>
          {recent.map(prefix=><option key={prefix} value={prefix}>{prefix}</option>)}
        </Select>
      </div>
      <button className="button small" disabled={!canSave || busy} title="Save a snapshot to the shared backend library">Save measurement</button>
      <label className="trace-current"><input type="checkbox" checked={library.showCurrent}
        onChange={event => commit({ ...library, showCurrent: event.target.checked })} /><i style={{ background: '#59d6b3' }} />Current</label>
    </form>
    <StatusMessage tone={saveError||storageError?'error':saved?'success':'normal'}
      text={saveError||storageError||(deleted?`Deleted “${deleted.trace.name}”`:saved?'Saved to shared library. Overlay selection stays on this device.':'Shared library. Overlay selection stays on this device.')}
      action={deleted&&<button className="button small" disabled={busy} onClick={async()=>{
        const traces=[...library.traces];traces.splice(deleted.index,0,deleted.trace);
        if(await commit({...library,traces}))setDeleted(null);
      }}>Undo delete</button>}/>
    {legacyCount>0&&<StatusMessage text={importNote||'Copies browser saves to the backend; originals are kept.'}
      action={<button className="button small" disabled={busy} onClick={()=>void importExisting()}>Import browser saves ({legacyCount})</button>}/>}
    {library.traces.length > 0 && <div className="response-traces" aria-label="Saved measurements">
      {library.traces.map((trace, index) => <div className="response-trace" key={trace.id}>
        <input type="checkbox" aria-label={`Show ${trace.name}`} checked={trace.visible}
          onChange={event => patch(trace.id, { visible: event.target.checked })} />
        <i className="trace-swatch" style={{ background: trace.color }} />
        <div className="trace-description">
          <TraceName trace={trace} rename={name=>patch(trace.id,{name})}/>
          <span title={`${trace.recorded}\n${trace.detail}\nSaved ${new Date(trace.savedAt).toLocaleString()}`}>
            {trace.recorded || 'Measurement'} · {trace.startHz}–{trace.endHz} Hz · {trace.progress}/{trace.total} points · {trace.phase}
          </span>
        </div>
        <button className="button small icon-button trace-delete" title={`Delete ${trace.name}`} aria-label={`Delete ${trace.name}`}
          disabled={busy} onClick={async () => { if (await commit({ ...library, traces: library.traces.filter(item => item.id !== trace.id) })) setDeleted({ trace, index }); }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 10v7m4-7v7" /></svg>
        </button>
      </div>)}
    </div>}
  </div>;
}
