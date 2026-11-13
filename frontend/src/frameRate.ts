export const GRAPH_FPS = [10, 20, 30] as const;
export function restoreWaveformFps(value: unknown): number {
  return GRAPH_FPS.includes(value as 10 | 20 | 30) ? value as number : 30;
}
export function restoreSpectrumFps(value: unknown): number {
  return GRAPH_FPS.includes(value as 10 | 20 | 30) ? value as number : 10;
}

/** One newest frame when due; missed frames are discarded, never replayed. */
export function frameGate(fps: number) {
  const interval = 1000 / fps;
  let next = 0;
  return (now: number) => {
    if (now + .01 < next) return false;
    next = now + interval - Math.max(0, now - next) % interval;
    return true;
  };
}
