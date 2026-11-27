export type Wave = "sine" | "triangle" | "square" | "sawtooth" | "noise" | "multi-sine";
import { noiseSamples, restoreNoise } from './noise';
import { resumePlayback, watchPlayback } from './playbackAccess';
import type { NoiseSettings } from './noise';
import { MultiSineBank } from './multiSineAudio';
import { restoreSineTones, sineMix } from './multiSine';
import type { MultiSineSettings } from './multiSine';
export interface GeneratorSettings extends Partial<NoiseSettings> {
  wave: Wave;
  frequency: number;
  level: number;
  muted: boolean;
  outputChannel?: 'left' | 'right' | 'both';
  polarity?: 1 | -1;
  multiSine?: MultiSineSettings;
}
import { isPlaybackOutputId } from './outputDevices';
export class AudioGenerator {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: OscillatorNode | AudioBufferSourceNode | null = null;
  private sourceGain: GainNode | null = null;
  private wave: Wave | null = null;
  private noiseKey = '';
  private generation = 0;
  private sinkId = '';
  private stereoGains: [GainNode, GainNode] | null = null;
  private multiSineBank: MultiSineBank | null = null;
  onRouteLost: ((message: string, cause?: 'route' | 'interruption') => void) | null = null;
  get sampleRate() {
    return this.context?.sampleRate ?? null;
  }
  get state() {
    return this.context?.state ?? "closed";
  }

  async start(settings: GeneratorSettings, sinkId: string) {
    if (!isPlaybackOutputId(sinkId)) throw new Error('Select a named audio output before starting.');
    if (this.context && this.sinkId && this.sinkId !== sinkId) await this.stop(true);
    const generation = ++this.generation;
    if (!this.context || this.context.state === "closed")
      this.context = new AudioContext();
    const context = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: unknown };
    try {
      if (settings.outputChannel && settings.outputChannel !== 'both' && context.destination.maxChannelCount < 2) throw new Error('A stereo output is required to select Left or Right.');
      const useDefault = sinkId === 'default';
      if (!useDefault && typeof context.setSinkId !== 'function') throw new Error('This browser cannot route Web Audio to a selected output.');
      // Unsupported browsers explicitly use their current system output.
      // Named-route failures never fall back to a different device.
      if (!useDefault) await context.setSinkId!(sinkId);
      if (generation !== this.generation || context !== this.context) return;
      if (!useDefault && context.sinkId !== sinkId) throw new Error('The browser did not confirm the selected output. Playback remains stopped.');
      this.sinkId = sinkId;
      context.addEventListener('sinkchange', () => {
        if (useDefault || context !== this.context || context.sinkId === this.sinkId) return;
        this.outputUnavailable('Audio output route changed. Select the headphone output again.');
      });
      await resumePlayback(context);
      if (generation !== this.generation || context !== this.context) return;
      if (!useDefault && context.sinkId !== sinkId) throw new Error('Audio output changed before playback started.');
      watchPlayback(context,()=>generation===this.generation&&context===this.context,
        ()=>this.outputUnavailable('Audio playback was interrupted or suspended. Measurement stopped; retry when playback is available.','interruption'));
    } catch (error) {
      if (generation === this.generation && context === this.context) await this.stop(true);
      throw error;
    }
    if (!this.gain) {
      this.gain = this.context.createGain();
      this.gain.gain.value = 0;
      if (context.destination.maxChannelCount >= 2) {
        context.destination.channelCount = 2;
        const merger = this.context.createChannelMerger(2);
        const left = this.context.createGain(), right = this.context.createGain();
        left.gain.value = 0; right.gain.value = 0;
        this.gain.channelCount = 1; this.gain.channelCountMode = 'explicit';
        this.gain.connect(left); this.gain.connect(right);
        left.connect(merger, 0, 0); right.connect(merger, 0, 1);
        merger.connect(this.context.destination);
        this.stereoGains = [left, right];
      } else this.gain.connect(this.context.destination);
    }
    try { this.update(settings); }
    catch (error) { await this.stop(true); throw error; }
  }
  update(settings: GeneratorSettings) {
    const context = this.context;
    if (!context || !this.gain) return;
    // Keep the ordinary source's master in sync while the oscillator bank is
    // active too, so switching modes cannot restore an old, louder level.
    this.gain.gain.setTargetAtTime(
      settings.muted ? 0 : (settings.polarity === -1 ? -1 : 1) * 10 ** (settings.level / 20),
      context.currentTime, .01,
    );
    if (settings.wave === 'multi-sine') {
      if (!this.multiSineBank) {
        if (this.sourceGain) {
          this.sourceGain.gain.cancelScheduledValues(context.currentTime);
          this.sourceGain.gain.setValueAtTime(this.sourceGain.gain.value,context.currentTime);
          this.sourceGain.gain.linearRampToValueAtTime(0,context.currentTime+.012);
        }
        this.source?.stop(context.currentTime+.016);
        this.source = null; this.sourceGain = null;
        this.multiSineBank = new MultiSineBank(context);
      }
      this.multiSineBank.update(restoreSineTones(settings.multiSine?.tones), settings.outputChannel ?? 'both', settings.level, settings.muted);
      this.wave = settings.wave;
      return;
    }
    if (this.multiSineBank) { this.multiSineBank.stop(); this.multiSineBank = null; }
    if (!this.stereoGains && settings.outputChannel && settings.outputChannel !== 'both')
      throw new Error('A stereo output is required to select Left or Right.');
    if (this.stereoGains) this.stereoGains.forEach((node, index) => {
      const enabled = !settings.outputChannel || settings.outputChannel === 'both' || settings.outputChannel === (index === 0 ? 'left' : 'right');
      if (node.gain.value === Number(enabled)) return;
      node.gain.cancelScheduledValues(context.currentTime);
      node.gain.setTargetAtTime(Number(enabled), context.currentTime, 0.005);
    });
    const noise = restoreNoise(settings);
    const noiseKey = `${noise.noiseColor}:${noise.noiseLowHz}:${noise.noiseHighHz}`;
    if (!this.source || settings.wave !== this.wave || (settings.wave === 'noise' && noiseKey !== this.noiseKey)) {
      // Build before retiring the old source, so invalid output rates cannot
      // leave a half-switched graph. Gain/mute changes reuse this buffer.
      const samples = settings.wave === 'noise' ? noiseSamples(context.sampleRate, noise) : null;
      if (this.sourceGain) {
        this.sourceGain.gain.cancelScheduledValues(context.currentTime);
        this.sourceGain.gain.setValueAtTime(
          this.sourceGain.gain.value,
          context.currentTime,
        );
        this.sourceGain.gain.linearRampToValueAtTime(
          0,
          context.currentTime + 0.012,
        );
      }
      this.source?.stop(context.currentTime + 0.015);
      if (settings.wave === "noise") {
        const source = context.createBufferSource();
        const buffer = context.createBuffer(
          1,
          samples!.length,
          context.sampleRate,
        );
        const data = buffer.getChannelData(0);
        data.set(samples!);
        source.buffer = buffer;
        source.loop = true;
        this.source = source;
      } else {
        const source = context.createOscillator();
        source.type = settings.wave;
        source.frequency.value = Math.min(
          settings.frequency,
          context.sampleRate * 0.45,
        );
        this.source = source;
      }
      const source = this.source;
      const sourceGain = context.createGain();
      this.sourceGain = sourceGain;
      sourceGain.gain.value = 0;
      sourceGain.gain.linearRampToValueAtTime(1, context.currentTime + 0.015);
      source.onended = () => {
        source.disconnect();
        sourceGain.disconnect();
      };
      source.connect(sourceGain);
      sourceGain.connect(this.gain);
      source.start();
      this.wave = settings.wave;
      this.noiseKey = noiseKey;
    }
    if (this.source instanceof OscillatorNode)
      this.source.frequency.setTargetAtTime(
        Math.min(settings.frequency, context.sampleRate * 0.45),
        context.currentTime,
        0.01,
      );
  }
  outputUnavailable(message = 'Selected output is unavailable. Playback stopped; select the route again before restarting.', cause: 'route' | 'interruption' = 'route') {
    void this.stop(true);
    this.onRouteLost?.(message, cause);
  }
  async stop(immediate = false) {
    this.generation++;
    this.multiSineBank?.stop(immediate); this.multiSineBank = null;
    const context = this.context;
    const source = this.source,
      gain = this.gain;
    this.source = null;
    this.sourceGain = null;
    this.wave = null;
    this.noiseKey = '';
    this.gain = null;
    this.context = null;
    this.sinkId = '';
    this.stereoGains = null;
    if (context && context.state !== "closed") {
      if (immediate) {
        gain?.gain.cancelScheduledValues(context.currentTime);
        gain?.gain.setValueAtTime(0, context.currentTime);
        gain?.disconnect(); source?.stop(); source?.disconnect();
        await context.close();
        return;
      }
      gain?.gain.cancelScheduledValues(context.currentTime);
      gain?.gain.setValueAtTime(gain.gain.value, context.currentTime);
      gain?.gain.linearRampToValueAtTime(0, context.currentTime + 0.012);
      source?.stop(context.currentTime + 0.015);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await context.close();
    }
  }
}

export function demoSamples(
  count: number,
  sampleRate: number,
  settings: GeneratorSettings,
  firstFrame: number,
): Float32Array {
  const output = new Float32Array(count);
  const level = 10 ** (settings.level / 20);
  const mix = settings.wave === 'multi-sine' ? sineMix(restoreSineTones(settings.multiSine?.tones),settings.outputChannel ?? 'both') : null;
  for (let i = 0; i < count; i++) {
    const phase = (((firstFrame + i) * settings.frequency) / sampleRate) % 1;
    let value: number;
    switch (settings.wave) {
      case "sine":
        value = Math.sin(phase * Math.PI * 2);
        break;
      case "triangle":
        value = 1 - 4 * Math.abs(phase - 0.5);
        break;
      case "square":
        value = phase < 0.5 ? 1 : -1;
        break;
      case "sawtooth":
        value = 2 * phase - 1;
        break;
      case "noise":
        value = Math.random() * 2 - 1;
        break;
      case 'multi-sine':
        value = mix!.voices.reduce((sum,v)=>sum+v.left*Math.sin(2*Math.PI*(firstFrame+i)*v.tone.frequency/sampleRate+v.tone.phase*Math.PI/180),0);
        break;
    }
    output[i] = value * level;
  }
  return output;
}

