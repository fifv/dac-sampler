import { isPlaybackOutputId } from './outputDevices';
import { resumePlayback, watchPlayback } from './playbackAccess';

type RoutedContext = AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: unknown };
interface Playback {
  context: RoutedContext;
  source: AudioBufferSourceNode | null;
  gain: GainNode | null;
}

/** Explicitly routed, peak-bounded multitone playback. Preparing is always silent. */
export class MultitoneAudio {
  private playback: Playback | null = null;
  private generation = 0;
  private sinkId = '';
  private prepared = false;
  onRouteLost: ((message: string) => void) | null = null;

  get sampleRate(): number | null { return this.playback?.context.sampleRate ?? null; }

  async prepare(sinkId: string): Promise<void> {
    if (!isPlaybackOutputId(sinkId)) throw new Error('Select a named audio output before starting multitone.');
    const generation = ++this.generation;
    const previous = this.detach();
    await this.close(previous, true);
    if (generation !== this.generation) return;
    const context = new AudioContext() as RoutedContext;
    const playback: Playback = { context, source: null, gain: null };
    this.playback = playback;
    try {
      const useDefault = sinkId === 'default';
      if (!useDefault && typeof context.setSinkId !== 'function') throw new Error('This browser cannot route Web Audio to the selected output.');
      if (!useDefault) await context.setSinkId!(sinkId);
      if (!this.current(generation, playback)) { await this.close(playback, true); return; }
      if (!useDefault && context.sinkId !== sinkId) throw new Error('The browser did not confirm the selected output. Playback remains stopped.');
      this.sinkId = sinkId;
      context.addEventListener('sinkchange', () => {
        if (useDefault || this.playback !== playback || context.sinkId === this.sinkId) return;
        void this.stop(true);
        this.onRouteLost?.('Audio output route changed. Multitone playback stopped.');
      });
      await resumePlayback(context);
      if (!this.current(generation, playback)) { await this.close(playback, true); return; }
      if (!useDefault && context.sinkId !== sinkId) throw new Error('Audio output changed before multitone playback started.');
      if (!Number.isFinite(context.sampleRate) || context.sampleRate < 8000 || context.sampleRate > 192000)
        throw new Error('Unsupported multitone playback sample rate.');
      this.prepared = true;
      watchPlayback(context,()=>this.current(generation,playback),()=>{
        void this.stop(true);this.onRouteLost?.('Audio playback was interrupted or suspended. Multitone measurement stopped; retry when playback is available.');
      });
    } catch (error) {
      if (this.current(generation, playback)) await this.stop(true);
      else await this.close(playback, true);
      throw error;
    }
  }

  /** Samples form one seamless loop at sampleRate. levelDbFS is the combined peak ceiling. */
  play(samples: Float32Array, levelDbFS: number): void {
    const playback = this.playback;
    if (!playback || !this.prepared || playback.context.state !== 'running')
      throw new Error('Prepare the selected output before multitone playback.');
    if (this.sinkId !== 'default' && playback.context.sinkId !== this.sinkId) {
      void this.stop(true);
      throw new Error('The selected audio output is no longer active.');
    }
    if (playback.source) throw new Error('Multitone is already playing. Stop before starting another buffer.');
    if (!Number.isFinite(levelDbFS) || levelDbFS < -90 || levelDbFS > -6)
      throw new RangeError('Combined multitone level must be −90 to −6 dBFS peak.');
    if (!(samples instanceof Float32Array) || samples.length < 2 || samples.length > playback.context.sampleRate * 16)
      throw new RangeError('Multitone buffer must contain 2 samples to 16 seconds of audio.');
    let peak = 0;
    for (const sample of samples) {
      if (!Number.isFinite(sample) || Math.abs(sample) > 1)
        throw new RangeError('Multitone samples must be finite and bounded to ±1.');
      peak = Math.max(peak, Math.abs(sample));
    }
    if (peak === 0) throw new RangeError('Multitone buffer must contain a signal.');
    const { context } = playback;
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource(), gain = context.createGain();
    playback.source = source;
    playback.gain = gain;
    source.buffer = buffer;
    source.loop = true;
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(10 ** (levelDbFS / 20), context.currentTime + 0.015);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.connect(gain);
    // Web Audio's standard mono-to-stereo upmix sends the same stimulus to both channels.
    gain.connect(context.destination);
    try { source.start(); }
    catch (error) { void this.stop(true); throw error; }
  }

  async stop(immediate = true): Promise<void> {
    this.generation++;
    await this.close(this.detach(), immediate);
  }

  private current(generation: number, playback: Playback): boolean {
    return generation === this.generation && playback === this.playback;
  }
  private detach(): Playback | null {
    const playback = this.playback;
    this.playback = null;
    this.prepared = false;
    this.sinkId = '';
    return playback;
  }
  private async close(playback: Playback | null, immediate: boolean): Promise<void> {
    if (!playback) return;
    const { context, source, gain } = playback;
    if (context.state === 'closed') return;
    gain?.gain.cancelScheduledValues(context.currentTime);
    if (immediate) {
      gain?.gain.setValueAtTime(0, context.currentTime);
      gain?.disconnect();
      // start() can fail after node construction; stopping that node may also
      // throw, but output must still disconnect and its context must close.
      try { source?.stop(); } catch { /* The context close below silences it. */ }
      source?.disconnect();
    } else {
      gain?.gain.setValueAtTime(gain.gain.value, context.currentTime);
      gain?.gain.linearRampToValueAtTime(0, context.currentTime + 0.012);
      try { source?.stop(context.currentTime + 0.015); } catch { /* Close even if the source never started. */ }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await context.close();
  }
}
