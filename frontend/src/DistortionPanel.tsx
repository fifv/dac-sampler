import { NumberEditor } from './NumberEditor';
import { Select } from './Select';
import type { DistortionSettings, DistortionState } from './distortionRunner';
import './distortion.css';

export function DistortionPanel({ settings, updateSettings, state, canStart, onStart, onStop, outputLabel, outputReady, onSetupOutput }: {
  settings: DistortionSettings; updateSettings: (patch: Partial<DistortionSettings>) => void;
  state: DistortionState; canStart: boolean; onStart: () => void; onStop: () => void; outputLabel: string;
  outputReady: boolean; onSetupOutput: () => void;
}) {
  const result = state.result;
  return <section className="chart-card response-panel distortion-panel" aria-labelledby="distortion-title">
    <div className="chart-heading response-heading"><div><h2 id="distortion-title">Harmonic distortion</h2><span>Single sine · H2–H10 · relative to fundamental</span></div>
      <button className={`button small ${state.active ? 'stop-button' : 'primary'}`} disabled={!state.active && outputReady && !canStart}
        onClick={state.active ? onStop : !outputReady ? onSetupOutput : onStart}>{state.active ? 'Stop measurement' : !outputReady ? 'Set up output' : 'Measure distortion'}</button></div>
    {!state.active && !outputReady && <p className="output-setup-hint">Set up the output connected to the PCM1808 before measuring.</p>}
    <div className="response-settings">
      <label className="response-field"><span>Fundamental / Hz</span><NumberEditor value={settings.frequencyHz} min={20} max={5000} step={100} fine={1}
        disabled={state.active} onCommit={frequencyHz => updateSettings({ frequencyHz })} testId="distortion-frequency" /></label>
      <label className="response-field"><span>Tone / dBFS</span><NumberEditor value={settings.levelDbFS} min={-60} max={-6} step={1} fine={.1}
        disabled={state.active} onCommit={levelDbFS => updateSettings({ levelDbFS })} testId="distortion-level" /></label>
      <label className="response-field"><span>Playback channel</span><Select aria-label="Distortion playback channel" value={settings.outputChannel} disabled={state.active}
        onValueChange={value => updateSettings({ outputChannel: value as 'left' | 'right' })}><option value="left">Left only</option><option value="right">Right only</option></Select></label>
      <label className="response-field"><span>Capture</span><Select aria-label="Distortion ADC channel" value={settings.channel} disabled={state.active}
        onValueChange={value => updateSettings({ channel: Number(value) })}><option value={0}>ADC 1</option><option value={1}>ADC 2</option></Select></label>
      <label className="response-field"><span>Averaging</span><Select aria-label="Distortion averaging" value={settings.blocks} disabled={state.active}
        onValueChange={value => updateSettings({ blocks: Number(value) })}><option value={2}>2 blocks</option><option value={4}>4 blocks</option><option value={8}>8 blocks</option></Select></label>
      <div className="response-route"><span>Test-tone output</span><strong title={outputLabel}>{outputLabel || 'Select an output'}</strong></div>
    </div>
    <p className="response-view-note">One playback channel at a time. Match it to the connected ADC input. Each block captures 65,536 samples (1.37 s at 48 kHz), after settling.</p>
    {state.error && <p className="response-error" role="alert">{state.error}</p>}
    <div className="response-status" role="status"><span>{state.phase}</span><span className="response-progress">{state.progress} / {state.total || settings.blocks} blocks</span></div>
    <div className="response-progress-track"><div style={{ width: `${state.total ? state.progress / state.total * 100 : 0}%` }} /></div>
    {result ? <>
      <div className="distortion-metrics">
        <div><span>THD · H2–H{result.harmonics.at(-1)!.order}</span><strong>{result.resolved ? `${result.thdPercent.toPrecision(3)}%` : 'Unresolved'}</strong>
          <small>{result.resolved ? `${result.thdDb.toFixed(1)} dB` : `Floor estimate ${(100 * 10 ** (result.floorDb / 20)).toPrecision(3)}%`}</small></div>
        <div><span>Fundamental</span><strong>{result.fundamentalDbFS.toFixed(2)} <small>dBFS</small></strong><small>{result.frequencyHz.toFixed(3)} Hz captured</small></div>
        <div><span>Capture averaged</span><strong>{result.seconds.toFixed(2)} <small>s</small></strong><small>{result.blocks} blocks · power average</small></div>
      </div>
      <div className="distortion-table-wrap"><table className="distortion-table">
        <caption>Harmonics · dBc is relative to the captured fundamental</caption>
        <thead><tr><th>Harmonic</th><th>Level / dBFS</th><th>Relative / dBc</th><th>Detection</th></tr></thead>
        <tbody>{result.harmonics.map(h => <tr key={h.order}>
          <th>H{h.order}<small>{h.frequencyHz.toFixed(1)} Hz</small></th>
          <td>{h.resolved ? h.levelDbFS.toFixed(1) : '—'}</td>
          <td className="distortion-relative" title={h.resolved ? `H${h.order}: ${h.relativeDb.toFixed(2)} dBc` : `Unresolved. Raw estimate ${h.relativeDb.toFixed(2)} dBc; local floor ${h.floorDb.toFixed(2)} dBc.`}>
            <span>{h.resolved ? h.relativeDb.toFixed(1) : '—'}</span><div className="distortion-bar"><i style={{ width: `${Math.max(0, Math.min(100, ((h.resolved ? h.relativeDb : h.floorDb) + 140) / 140 * 100))}%` }} className={h.resolved ? '' : 'unresolved'} /></div>
          </td><td className={h.resolved ? 'harmonic-resolved' : 'harmonic-unresolved'}>{h.resolved ? 'Resolved' : 'Unresolved'}<small>Floor {h.floorDb.toFixed(1)} dBc</small></td>
        </tr>)}</tbody>
      </table></div>
      <p className="response-view-note">THD = root-sum-square of included harmonic amplitudes / fundamental. Harmonics above {result.bandwidthHz.toLocaleString()} Hz or H10 are excluded. This is not THD+N. Floor estimates are indicative, not calibrated bounds; power averaging retains noise bias.</p>
      <p className="response-result-label">Recorded: {state.label}</p>
    </> : <div className="distortion-empty">Measure a sine tone to inspect its harmonics and total harmonic distortion.</div>}
    <p className="response-note">Measures the complete playback → output → cable → PCM1808 path. ADC distortion and noise are included; a low result cannot establish the DAC’s own distortion floor. Playback stops automatically after capture.</p>
  </section>;
}
