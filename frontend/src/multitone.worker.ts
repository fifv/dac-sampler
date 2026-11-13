import { analyzeMultitone, createMultitonePlan } from './multitoneDsp';
import type { MultitonePlan } from './multitoneDsp';

let plan: MultitonePlan | null = null;
self.onmessage = ({ data }) => {
  try {
    if (data.type === 'prepare') {
      plan = createMultitonePlan(data.settings, data.playbackRate, data.captureRate);
      self.postMessage({ id: data.id, value: plan }, { transfer: [plan.waveform.buffer] });
    } else if (data.type === 'analyze' && plan) {
      self.postMessage({ id: data.id, value: analyzeMultitone(data.samples, plan) });
    } else throw new Error('Multitone plan is not ready');
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : 'Multitone processing failed' });
  }
};
