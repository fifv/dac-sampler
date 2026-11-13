import { useEffect, useRef } from 'react';
import { Select } from './Select';
import type { OutputDevice } from './outputDevices';
import './outputSetup.css';

export function OutputSetup({ open, onClose, supported, chooser, busy, outputs, selectedId, savedLabel, error, onDiscover, onSelect }: {
  open: boolean; onClose: () => void; supported: boolean; chooser: boolean; busy: boolean;
  outputs: OutputDevice[]; selectedId: string; savedLabel: string; error: string;
  onDiscover: () => void; onSelect: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = outputs.find(output => output.deviceId === selectedId);
  const accessReady = outputs.length > 0 && !error;
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    else if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  return <dialog ref={dialog} className="output-setup" aria-labelledby="output-setup-title"
    onCancel={onClose} onClose={onClose}>
    <div className="output-setup-heading">
      <h2 id="output-setup-title">Set up test-tone output</h2>
      <button className="button icon-button" onClick={onClose} title="Close output setup" aria-label="Close output setup">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
      </button>
    </div>
    {!supported ? <p role="status">{selected
      ? 'Ready: system default output on this device. Audio uses the current speaker, headphones, or Bluetooth route. Change the route in your system settings. No microphone permission is needed.'
      : 'Audio playback is unavailable in this browser.'}</p> : <>
      <p>Connect the DAC or headphone output you want to test to the PCM1808, then select that exact output below.</p>
      <div className="output-setup-step">
        <strong>1. Allow device access</strong>
        <p>{chooser ? 'Use the browser’s output picker to grant access to your device.' : 'Your browser may ask for microphone permission to reveal audio output names. The microphone is released immediately; nothing is recorded.'}</p>
        <button className={`button ${accessReady ? '' : 'primary'}`} autoFocus={!selected} disabled={busy} onClick={onDiscover}>
          {busy ? 'Waiting for device access…' : chooser ? 'Choose output / grant access' : 'Allow device access'}
        </button>
        <p className={`output-access-status${accessReady && !busy ? ' success' : ''}`} role="status" aria-live="polite">
          {busy ? 'Checking device access…' : accessReady ? <>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg>
            <span>Device access ready · {outputs.length} {outputs.length === 1 ? 'output' : 'outputs'} found. Select your output below.</span>
          </> : 'Allow access to reveal the available output devices.'}
        </p>
      </div>
      <div className="output-setup-step">
        <strong>2. Select the output wired to the ADC</strong>
        <Select aria-label="Measurement output device" value={selectedId} disabled={busy || outputs.length === 0} onValueChange={onSelect}>
          <option value="">Choose a named output…</option>
          {selectedId && !selected && <option value={selectedId}>{savedLabel || 'Saved output'} · unavailable</option>}
          {outputs.map(output => <option key={output.deviceId} value={output.deviceId}>{output.label}</option>)}
        </Select>
        <p role="status">{selected ? `Ready: ${selected.label}` : outputs.length ? 'Choose a device to enable playback and measurements.' : 'No named outputs are available yet. Allow device access above; if permission was blocked, enable microphone access in this site’s browser permissions and try again.'}</p>
      </div>
    </>}
    {error && <p className="output-setup-warning" role="alert">{error}</p>}
    <div className="output-setup-footer"><span>Setup does not start audio playback.</span><button className="button primary" disabled={!selected || busy} onClick={onClose}>Done</button></div>
  </dialog>;
}
