import {MeasurementStatus,StatusMessage} from './StatusMessage';
import { Select } from './Select';
import { NumberEditor } from "./NumberEditor";
import { ResponsePlot } from "./ResponsePlot";
import "./response.css";
import { useMemo } from 'react';
import { ResponseLibrary, useResponseLibrary } from './ResponseTraceLibrary';
import { responseId, snapshotResponse, traceColors } from './responseLibrary';

export interface ResponseSettings {
  startHz: number;
  endHz: number;
  points: number;
  levelDbFS: number;
  channel: number;
}

export interface ResponseRow {
  frequencyHz: number;
  levelDbFS: number;
  responseDb: number | null;
  connectToPrevious?: boolean;
  floorLimited?: boolean;
  annotation?: string;
}

export interface ResponsePanelProps {
  mode: 'sweep' | 'multitone';
  onModeChange: (mode: 'sweep' | 'multitone') => void;
  view: 'full' | 'bass';
  onViewChange: (view: 'full' | 'bass') => void;
  settings: ResponseSettings;
  updateSettings: (patch: Partial<ResponseSettings>) => void;
  active: boolean;
  phase: string;
  progress: number;
  total: number;
  currentHz: number | null;
  result: ResponseRow[];
  error: string;
  onStart: () => void;
  onStop: () => void;
  canStart: boolean;
  outputAccessReady?: boolean;
  outputReady: boolean;
  onSetupOutput: () => void;
  outputLabel: string;
  resultLabel?: string;
  resultStartHz?: number;
  resultEndHz?: number;
  captureProgress?: number;
  captureTotal?: number;
  detail?: string;
}

const frequency = (hz: number) => hz >= 1000
  ? `${+(hz / 1000).toFixed(3)} kHz`
  : `${+hz.toFixed(1)} Hz`;

export function ResponsePanel({
  view, onViewChange, mode, onModeChange, captureProgress = 0, captureTotal = 0, detail,
  settings, updateSettings, active, phase, progress, total, currentHz,
  result, error, onStart, onStop, canStart, outputReady, outputAccessReady=false, onSetupOutput, outputLabel, resultLabel, resultStartHz, resultEndHz,
}: ResponsePanelProps) {
  const { library, commit, storageError, busy, loaded, legacyCount, importExisting, importNote } = useResponseLibrary();
  const traces = useMemo(() => [
    ...library.traces.filter(trace => trace.visible),
    ...(library.showCurrent && result.length ? [{ id: 'current', name: 'Current', color: '#59d6b3', rows: result,
      startHz: resultStartHz ?? settings.startHz, endHz: resultEndHz ?? settings.endHz }] : []),
  ], [library, result, resultStartHz, resultEndHz, settings.startHz, settings.endHz]);
  const valid = result.filter(row => row.responseDb !== null && Number.isFinite(row.responseDb));
  const shownPoints = traces.flatMap(trace => trace.rows).filter(row => row.responseDb !== null && Number.isFinite(row.responseDb)
    && (view !== 'bass' || (row.frequencyHz >= 20 && row.frequencyHz <= 200))).length;
  const last = [...result].reverse().find(row => Number.isFinite(row.levelDbFS));
  const rangeError = settings.startHz >= settings.endHz
    ? "Start frequency must be below end frequency."
    : settings.startHz > 1000 || settings.endHz < 1000
      ? "Include 1 kHz in the sweep range for the reference measurement."
      : "";
  const completed = Math.max(0, Math.min(total, progress));
  const capturing = captureTotal > 0;
  const progressMax = capturing ? captureTotal : Math.max(1, total);
  const progressValue = capturing ? Math.min(captureTotal, captureProgress) : completed;
  const caption = active
    ? mode === 'multitone' ? `${phase}…` : progress === 0 ? "Measuring the 1 kHz reference before the sweep…" : "Measuring live ADC samples…"
    : result.length ? "No valid normalized points. Check the reference measurement."
    : "Choose an output connected to the ADC, then start a measurement.";

  return (
    <section className="chart-card response-panel" aria-labelledby="response-title" data-testid="response-panel">
      <div className="chart-heading response-heading">
        <div>
          <h2 id="response-title">Frequency response</h2>
          <span>{mode === 'multitone' ? 'Simultaneous tones' : 'Stepped sine sweep'} · relative to 1 kHz</span>
        </div>
        <button className={`button small ${active ? "stop-button" : "primary"}`}
          disabled={!active && outputReady && (!canStart || Boolean(rangeError))}
          onClick={active ? onStop : !outputReady ? onSetupOutput : onStart} data-testid="response-toggle">
          {active ? "Stop measurement" : !outputReady ? outputAccessReady?'Choose output':'Setup output' : mode === 'multitone' ? 'Measure multitone' : "Start sweep"}
        </button>
      </div>

      <div className="response-settings">
        <label className="response-field response-method"><span>Method</span>
          <Select aria-label="Method" value={mode} disabled={active} onValueChange={value => onModeChange(value as 'sweep' | 'multitone')}
            data-testid="response-method"><option value="sweep">Stepped sine</option><option value="multitone">Multitone</option></Select>
        </label>
        <label className="response-field"><span>Start / Hz</span>
          <NumberEditor value={settings.startHz} min={20} max={20000} step={10} fine={1}
            disabled={active} onCommit={startHz => updateSettings({ startHz })} testId="response-start" />
        </label>
        <label className="response-field"><span>End / Hz</span>
          <NumberEditor value={settings.endHz} min={20} max={20000} step={1000} fine={10}
            disabled={active} onCommit={endHz => updateSettings({ endHz })} testId="response-end" />
        </label>
        <label className="response-field response-points"><span>Points</span>
          <NumberEditor value={settings.points} min={5} max={101} step={10} fine={1}
            disabled={active} onCommit={points => updateSettings({ points: Math.round(points) })} testId="response-points" />
        </label>
        <label className={`response-field ${mode === 'multitone' ? 'response-combined-level' : ''}`}><span>{mode === 'multitone' ? 'Combined peak / dBFS' : 'Tone / dBFS'}</span>
          <NumberEditor value={settings.levelDbFS} min={-90} max={-6} step={1} fine={0.1}
            disabled={active} onCommit={levelDbFS => updateSettings({ levelDbFS })} testId="response-level" />
        </label>
        <label className="response-field response-channel"><span>Capture</span>
          <Select aria-label="Capture" value={settings.channel} disabled={active} onValueChange={value => updateSettings({ channel: Number(value) })}
            data-testid="response-channel"><option value={0}>ADC 1</option><option value={1}>ADC 2</option></Select>
        </label>
        <div className="response-route"><span>Test-tone output</span>
          <strong title={outputLabel}>{outputLabel || "Select an output in Generator"}</strong>
        </div>
      </div>

      <MeasurementStatus phase={phase||'Ready'} active={active} error={Boolean(error||rangeError)}
        message={error||rangeError||(!outputReady?(outputAccessReady?'Choose Playback output in Test signal to continue.':'Select the output connected to the ADC. Use Setup output to grant access.'):detail)||(mode==='multitone'
          ?'All tones play together; combined peak is limited. More bass points require longer capture.'
          :'Stepped sine measurement · reference at 1 kHz · captured points appear as they are measured.')}
        progress={<>{capturing&&active?`${captureProgress.toFixed(2)} / ${captureTotal.toFixed(2)} s · ${total} tones`:`${completed} / ${total||settings.points} points`}
          {currentHz!==null&&Number.isFinite(currentHz)?` · ${frequency(currentHz)}`:''}</>}/>
      <div className="response-progress-track" role="progressbar" aria-label={capturing ? 'Multitone capture progress' : 'Sweep progress'}
        aria-valuemin={0} aria-valuemax={progressMax} aria-valuenow={progressValue}>
        <div style={{ width: `${progressValue / progressMax * 100}%` }} />
      </div>
      <div className="response-view-bar">
        <div className="axis-label">dB relative to 1 kHz</div>
        <div className="segmented compact" role="group" aria-label="Response graph range">
          <button className={view === 'full' ? 'selected' : ''} aria-pressed={view === 'full'}
            onClick={() => onViewChange('full')}>Full range</button>
          <button className={view === 'bass' ? 'selected' : ''} aria-pressed={view === 'bass'}
            onClick={() => onViewChange('bass')}>Bass · 20–200 Hz</button>
        </div>
      </div>
      <ResponsePlot traces={traces} startHz={settings.startHz} endHz={settings.endHz}
        empty={!traces.length && (library.traces.length || result.length) ? 'Show a saved trace or Current to compare measurements.' : caption} bass={view === 'bass'} />
      <div className="chart-caption response-caption">
        <span>{traces.length} visible {traces.length === 1 ? 'trace' : 'traces'} · {shownPoints} {view === 'bass' ? 'bass' : 'valid'} points · measured points joined by lines</span>
        <span>{last ? `Current: ${frequency(last.frequencyHz)} · ${last.levelDbFS.toFixed(2)} dBFS captured` : "Frequency / Hz · logarithmic"}</span>
      </div>
      {view === 'bass' && <p className="response-view-note">Bass zoom · automatic dB scale · same measured data. Increase Points for a denser sweep; zoom adds no measurements.</p>}
      <StatusMessage text={resultLabel&&result.length?`Recorded: ${resultLabel}`:'No measurement recorded yet.'}/>
      <ResponseLibrary library={library} commit={commit} storageError={storageError} canSave={loaded && !active && valid.length > 0}
        busy={busy} legacyCount={legacyCount} importExisting={importExisting} importNote={importNote}
        onSave={name => {
          const savedAt = new Date().toISOString();
          const color = traceColors.find(candidate => !library.traces.some(trace => trace.color === candidate))
            ?? traceColors[library.traces.length % traceColors.length];
          const date = new Date(savedAt);
          const pad = (n:number)=>String(n).padStart(2,'0');
          const timestamp = `${date.getFullYear()}/${pad(date.getMonth()+1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
          const prefix = (name.trim() || resultLabel?.split(' · ')[1] || 'Measurement').slice(0,138);
          const trace = snapshotResponse({ id: responseId(library.traces.map(trace=>trace.id)), name: `${prefix} · ${timestamp}`,
            color, savedAt, rows: result, startHz: resultStartHz ?? settings.startHz, endHz: resultEndHz ?? settings.endHz,
            recorded: resultLabel ?? '', detail: detail ?? '', phase, progress, total });
          return commit({ ...library, traces: [...library.traces, trace] });
        }} />
      <p className="response-note">Measures the complete DAC/headphone output → cable → ADC path. Uncalibrated magnitude only; no phase measurement. Playback stops automatically after capture.</p>
    </section>
  );
}
