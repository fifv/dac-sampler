import { memo, useEffect, useState } from 'react';
import { Plot } from './Plot';
import type { PlotData } from './Plot';
import { frameGate } from './frameRate';

const noBins = new Float32Array(0);
export type WaveformData = { samples: Float32Array; sampleRate: number; label: string; color: string };

/** Frame updates stay inside this component; they do not rerender the workbench
 * or run FFTs. The cached history also supports changing the span while paused. */
export const WaveformPlot = memo(function WaveformPlot({ read, fps, frozen, windowMs, waveformZoom, empty }: {
  read: () => WaveformData[];
  fps: number;
  frozen: boolean;
  windowMs: number;
  waveformZoom: number;
  empty: string;
}) {
  const [data, setData] = useState<PlotData[]>([]);
  useEffect(() => {
    if (frozen) return;
    const due = frameGate(fps);
    let frame: number;
    const tick = (now: number) => {
      if (due(now)) {
        const raw = read();
        setData(raw.map(trace => ({ ...trace, spectrumDb: noBins, frequencies: noBins })));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [read, fps, frozen]);
  return <Plot kind="waveform" data={data} logarithmic={false} windowMs={windowMs}
    waveformZoom={waveformZoom} empty={empty} />;
});
