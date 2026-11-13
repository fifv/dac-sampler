import { Select } from './Select';
import { useMemo } from 'react';
import { NumberEditor } from './NumberEditor';
import { ResponsePlot } from './ResponsePlot';
import type { CrosstalkSettings, CrosstalkState } from './crosstalkRunner';

export function CrosstalkPanel({ settings, updateSettings, state, canStart, onStart, onStop, outputLabel, outputReady, onSetupOutput }: {
  settings: CrosstalkSettings; updateSettings: (patch: Partial<CrosstalkSettings>) => void;
  state: CrosstalkState; canStart: boolean; onStart: () => void; onStop: () => void; outputLabel: string;
  outputReady: boolean; onSetupOutput: () => void;
}) {
  const traces = useMemo(() => (['L → R', 'R → L'] as const).map((direction, i) => ({
    id: direction, name: direction, color: i === 0 ? '#7eb9f2' : '#edb86c',
    startHz: state.startHz === state.endHz ? state.startHz / 1.25 : state.startHz,
    endHz: state.startHz === state.endHz ? state.endHz * 1.25 : state.endHz,
    rows: state.rows.filter(row => row.direction === direction).map(row => ({ frequencyHz: row.frequencyHz,
      levelDbFS: row.leakageDbFS, responseDb: row.resolved ? row.crosstalkDb : row.floorDb,
      floorLimited: !row.resolved,
      annotation: row.resolved ? `${(-row.crosstalkDb).toFixed(1)} dB separation · driven ${row.drivenDbFS.toFixed(1)} dBFS · leakage ${row.leakageDbFS.toFixed(1)} dBFS`
        : `Leakage unresolved · driven ${row.drivenDbFS.toFixed(1)} dBFS · ${row.integrationSeconds?.toFixed(2) ?? '—'} s integrated · floor estimate, not a calibrated bound`,
    })),
  })), [state.rows, state.startHz, state.endHz]);
  return <section className="chart-card response-panel" aria-labelledby="crosstalk-title">
    <div className="chart-heading response-heading"><div><h2 id="crosstalk-title">Channel separation / crossfeed</h2>
      <span>Alternating left-only and right-only tones</span></div>
      <button className={`button small ${state.active ? 'stop-button' : 'primary'}`} disabled={!state.active && outputReady && (!canStart || settings.startHz > settings.endHz)}
        onClick={state.active ? onStop : !outputReady ? onSetupOutput : onStart}>{state.active ? 'Stop separation test' : !outputReady ? 'Set up output' : 'Measure separation'}</button></div>
    {!state.active && !outputReady && <p className="output-setup-hint">Select the stereo output connected to the PCM1808 before measuring. Set up output to grant device access and choose it.</p>}
    <div className="response-settings">
      <label className="response-field"><span>Start / Hz</span><NumberEditor testId="crosstalk-start" value={settings.startHz} min={20} max={20000} step={100} fine={1}
        disabled={state.active} onCommit={startHz => updateSettings({ startHz })} /></label>
      <label className="response-field"><span>End / Hz</span><NumberEditor testId="crosstalk-end" value={settings.endHz} min={20} max={20000} step={1000} fine={10}
        disabled={state.active} onCommit={endHz => updateSettings({ endHz })} /></label>
      <label className="response-field response-points"><span>Points</span><NumberEditor testId="crosstalk-points" value={settings.points} min={3} max={61} step={2} fine={1}
        disabled={state.active || settings.startHz === settings.endHz} onCommit={points => updateSettings({ points: Math.round(points) })} /></label>
      <label className="response-field"><span>Tone / dBFS</span><NumberEditor testId="crosstalk-level" value={settings.levelDbFS} min={-60} max={-6} step={1} fine={.1}
        disabled={state.active} onCommit={levelDbFS => updateSettings({ levelDbFS })} /></label>
      <label className="response-field" style={{ width: 180 }}><span>ADC channel mapping</span><Select aria-label="ADC channel mapping" value={settings.leftAdc} disabled={state.active}
        onValueChange={value => updateSettings({ leftAdc: Number(value) })}><option value={0}>L = ADC 1 · R = ADC 2</option><option value={1}>L = ADC 2 · R = ADC 1</option></Select></label>
      <label className="response-field" style={{ width: 150 }}><span>Integration / direction</span><Select aria-label="Integration / direction" value={settings.integrationSeconds ?? 2} disabled={state.active}
        onValueChange={value => updateSettings({ integrationSeconds: Number(value) })}>
        <option value={.5}>Quick · ≥0.5 s</option><option value={2}>Standard · ≥2 s</option><option value={8}>Deep · ≥8 s</option></Select></label>
      <div className="response-route"><span>Test-tone output</span><strong title={outputLabel}>{outputLabel || 'Select an output in Generator'}</strong></div>
    </div>
    <p className="response-view-note">Connect both analog channels to the PCM1808. Equal start/end measures one frequency. Lower leakage means better separation; −60 dB leakage = 60 dB separation.</p>
    <p className="response-view-note">Phase-sensitive averaging · Hann window · alternating polarity. Longer integration lowers random-noise uncertainty; at least four blocks are captured, plus settling time.</p>
    {settings.startHz > settings.endHz && <p className="response-error">End frequency must be at least the start frequency.</p>}
    {state.error && <p className="response-error" role="alert">{state.error}</p>}
    <div className="response-status" role="status"><span>{state.phase} {state.active && `· ${state.direction} · ${state.currentHz?.toFixed(1) ?? '—'} Hz`}</span>
      <span className="response-progress">{state.progress} / {state.total} channel readings</span></div>
    <div className="response-progress-track"><div style={{ width: `${state.total ? state.progress / state.total * 100 : 0}%` }} /></div>
    <div className="response-view-bar"><span className="axis-label">Crosstalk / dB · leakage relative to driven channel</span>
      <span className="crosstalk-legend"><i style={{ background: '#7eb9f2' }} />L → R <i style={{ background: '#edb86c' }} />R → L</span></div>
    <ResponsePlot traces={traces} startHz={settings.startHz} endHz={settings.endHz} bass={false} crosstalk
      empty="Measure both directions using the named output connected to the ADC." />
    <div className="chart-caption response-caption">{state.rows.filter(row => row.resolved).length} resolved · {state.rows.filter(row => !row.resolved).length} unresolved.
      {' '}Filled points: leakage · hollow points: estimated detection floor, not measured separation.</div>
    {state.label && <p className="response-result-label">Recorded: {state.label}</p>}
    <p className="response-note">Measures playback processing, output, cable and ADC together. ADC channel gain mismatch and ADC crosstalk are uncalibrated. Crossfeed phase/delay and ultrasonic leakage are not measured.</p>
  </section>;
}
