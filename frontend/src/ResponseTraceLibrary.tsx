import { useState } from 'react';
import { decodeResponseLibrary, emptyLibrary, RESPONSE_LIBRARY_KEY } from './responseLibrary';
import type { ResponseLibrary as Library, SavedResponse } from './responseLibrary';

export function useResponseLibrary() {
  const [initial] = useState(() => {
    try { return { library: decodeResponseLibrary(localStorage.getItem(RESPONSE_LIBRARY_KEY)), error: '' }; }
    catch { return { library: emptyLibrary(), error: 'Saved measurements could not be loaded. Existing storage has not been changed.' }; }
  });
  const [library, setLibrary] = useState(initial.library);
  const [storageError, setStorageError] = useState(initial.error);
  const commit = (next: Library) => {
    try {
      localStorage.setItem(RESPONSE_LIBRARY_KEY, JSON.stringify(next));
      setLibrary(next); setStorageError(''); return true;
    } catch { setStorageError('Could not save measurements in this browser. Storage may be full or unavailable.'); return false; }
  };
  return { library, commit, storageError };
}

export function ResponseLibrary({ library, commit, storageError, canSave, onSave }: {
  library: Library; commit: (library: Library) => boolean; storageError: string;
  canSave: boolean; onSave: (name: string) => boolean;
}) {
  const [name, setName] = useState('');
  const [deleted, setDeleted] = useState<{ trace: SavedResponse; index: number } | null>(null);
  const patch = (id: string, changes: Partial<SavedResponse>) => commit({ ...library,
    traces: library.traces.map(trace => trace.id === id ? { ...trace, ...changes } : trace) });
  return <div className="response-library">
    <form className="response-save-bar" onSubmit={event => { event.preventDefault(); if (canSave && onSave(name)) setName(''); }}>
      <input aria-label="Measurement name" placeholder="Name this measurement…" value={name} maxLength={160}
        onChange={event => setName(event.target.value)} />
      <button className="button small" disabled={!canSave} title="Save a snapshot of the current measurement">Save measurement</button>
      <label className="trace-current"><input type="checkbox" checked={library.showCurrent}
        onChange={event => commit({ ...library, showCurrent: event.target.checked })} /><i style={{ background: '#59d6b3' }} />Current</label>
    </form>
    <div className="response-library-note">Saved in this browser · each trace is relative to its own 1 kHz reference.</div>
    {storageError && <p className="response-error" role="alert">{storageError}</p>}
    {library.traces.length > 0 && <div className="response-traces" aria-label="Saved measurements">
      {library.traces.map((trace, index) => <div className="response-trace" key={trace.id}>
        <input type="checkbox" aria-label={`Show ${trace.name}`} checked={trace.visible}
          onChange={event => patch(trace.id, { visible: event.target.checked })} />
        <i className="trace-swatch" style={{ background: trace.color }} />
        <div className="trace-description">
          <input aria-label={`Rename ${trace.name}`} defaultValue={trace.name} maxLength={160}
            onBlur={event => { const next = event.target.value.trim() || trace.name; if (!patch(trace.id, { name: next })) event.target.value = trace.name; else event.target.value = next; }}
            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = trace.name; event.currentTarget.blur(); } }} />
          <span title={`${trace.recorded}\n${trace.detail}\nSaved ${new Date(trace.savedAt).toLocaleString()}`}>
            {trace.recorded || 'Measurement'} · {trace.startHz}–{trace.endHz} Hz · {trace.progress}/{trace.total} points · {trace.phase}
          </span>
        </div>
        <button className="button small icon-button trace-delete" title={`Delete ${trace.name}`} aria-label={`Delete ${trace.name}`}
          onClick={() => { if (commit({ ...library, traces: library.traces.filter(item => item.id !== trace.id) })) setDeleted({ trace, index }); }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 10v7m4-7v7" /></svg>
        </button>
      </div>)}
    </div>}
    {deleted && <div className="trace-undo">Deleted “{deleted.trace.name}” <button className="button small" onClick={() => {
      const traces = [...library.traces]; traces.splice(deleted.index, 0, deleted.trace);
      if (commit({ ...library, traces })) setDeleted(null);
    }}>Undo delete</button></div>}
  </div>;
}
