/** Browser-local output routes. Default aliases can follow unrelated Windows changes. */
export interface OutputDevice { deviceId: string; label: string }
export interface SavedOutput { deviceId: string; label: string }
export const DEFAULT_OUTPUT: SavedOutput = { deviceId: 'default', label: 'System default · this device' };
export function playbackOutput(saved: SavedOutput): SavedOutput {
  return outputRoutingSupported() ? saved : DEFAULT_OUTPUT;
}
export function isPlaybackOutputId(id: string): boolean {
  return isExplicitOutputId(id) || (id === DEFAULT_OUTPUT.deviceId && !outputRoutingSupported());
}
export async function playbackOutputs(): Promise<OutputDevice[]> {
  if (typeof AudioContext === 'undefined') return [];
  return outputRoutingSupported() ? enumerateOutputs() : [DEFAULT_OUTPUT];
}
type SelectableMediaDevices = MediaDevices & {
  selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
};

export function isExplicitOutputId(id: string): boolean {
  return Boolean(id.trim()) && id !== 'default' && id !== 'communications';
}

export function outputRoutingSupported(): boolean {
  return typeof AudioContext !== 'undefined' && typeof (AudioContext.prototype as AudioContext & { setSinkId?: unknown }).setSinkId === 'function';
}

export function outputChooserSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof (navigator.mediaDevices as SelectableMediaDevices | undefined)?.selectAudioOutput === 'function';
}

export async function enumerateOutputs(): Promise<OutputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) throw new Error('Audio device discovery requires a supported browser on localhost or HTTPS.');
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(device => device.kind === 'audiooutput' && isExplicitOutputId(device.deviceId))
    .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Unnamed audio output ${index + 1}` }));
}

/** Call only from an explicit user action. It never starts output or retains capture. */
export async function revealOutputs(previousId: string): Promise<OutputDevice | null> {
  const media = navigator.mediaDevices as SelectableMediaDevices | undefined;
  if (!media) throw new Error('Audio device discovery requires localhost or HTTPS.');
  if (typeof media.selectAudioOutput === 'function') {
    const output = await media.selectAudioOutput(isExplicitOutputId(previousId) ? { deviceId: previousId } : undefined);
    if (!isExplicitOutputId(output.deviceId)) throw new Error('Choose the named headphone endpoint, not a system-default alias.');
    return { deviceId: output.deviceId, label: output.label || 'Selected audio output' };
  }
  if (!media.getUserMedia) throw new Error('This browser cannot reveal audio output devices.');
  // Chromium exposes concrete output IDs after microphone permission. Release
  // every track immediately; no processor, recording, or playback is created.
  const stream = await media.getUserMedia({ audio: true });
  stream.getTracks().forEach(track => track.stop());
  return null;
}
