/** Persisted selections: 0 = left/mono, 1 = right, 2 = both. */
export function restoreAnalyzerChannel(value: unknown): number {
  return value === 1 || value === 2 ? value : 0;
}
export function analyzerChannels(selection: number, available: number): number[] {
  return (selection === 2 ? [0, 1] : [selection]).filter(channel => channel >= 0 && channel < Math.min(available, 2));
}
export function channelTrace(channel: number) {
  return { label: channel === 0 ? 'Left' : 'Right', color: channel === 0 ? '#7eb9f2' : '#f5bd69' };
}
