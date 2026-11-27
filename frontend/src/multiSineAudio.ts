import { sineMix } from './multiSine';
import type { SineTone, StereoChannel } from './multiSine';

interface Voice { oscillator: OscillatorNode; left: GainNode; right: GainNode; phase: number; frequency: number; leftTarget: number; rightTarget: number }
const ramp = (parameter: AudioParam, value: number, now: number, duration = .015) => {
  if (typeof parameter.cancelAndHoldAtTime === 'function') parameter.cancelAndHoldAtTime(now);
  else { parameter.cancelScheduledValues(now); parameter.setValueAtTime(parameter.value, now); }
  parameter.linearRampToValueAtTime(value, now + duration);
};

/** Live oscillator bank; arbitrary frequencies do not snap to a looping buffer. */
export class MultiSineBank {
  private voices = new Map<string, Voice>();
  private retiring = new Set<Voice>();
  private masters: [GainNode, GainNode];
  private merger: ChannelMergerNode;
  private disposed = false;
  private masterValue = NaN;
  constructor(private context: AudioContext) {
    this.masters = [context.createGain(), context.createGain()];
    this.merger = context.createChannelMerger(2);
    this.masters.forEach((gain,index) => { gain.gain.value = 0; gain.connect(this.merger,0,index); });
    this.merger.connect(context.destination);
  }
  update(tones: readonly SineTone[], channel: StereoChannel, level: number, muted: boolean) {
    if (this.disposed) return;
    const { context } = this, now = context.currentTime;
    const mix = sineMix(tones, channel);
    if (tones.some(tone => tone.enabled && tone.frequency >= context.sampleRate / 2))
      throw new Error('A tone is at or above the playback Nyquist frequency. Lower its frequency.');
    if (context.destination.maxChannelCount < 2 && mix.voices.some(v => v.tone.enabled && v.left !== v.right))
      throw new Error('A stereo output is required for per-tone Left/Right routing.');
    const ids = new Set(tones.map(t=>t.id));
    for (const [id,voice] of this.voices) if (!ids.has(id)) { this.retire(voice); this.voices.delete(id); }
    for (const {tone,left,right} of mix.voices) {
      let voice = this.voices.get(tone.id);
      if (voice && voice.phase !== tone.phase) { this.retire(voice); this.voices.delete(tone.id); voice = undefined; }
      if (!voice) {
        const oscillator = context.createOscillator(), l = context.createGain(), r = context.createGain();
        l.gain.value = r.gain.value = 0;
        oscillator.type = 'sine';
        if (tone.phase !== 0) {
          const angle = tone.phase * Math.PI / 180;
          oscillator.setPeriodicWave(context.createPeriodicWave(new Float32Array([0,Math.sin(angle)]), new Float32Array([0,Math.cos(angle)]), {disableNormalization:true}));
        }
        oscillator.frequency.value = tone.frequency;
        oscillator.connect(l); oscillator.connect(r); l.connect(this.masters[0]); r.connect(this.masters[1]);
        voice = {oscillator,left:l,right:r,phase:tone.phase,frequency:tone.frequency,leftTarget:NaN,rightTarget:NaN};
        const owned = voice;
        oscillator.onended = () => { oscillator.disconnect(); l.disconnect(); r.disconnect(); this.retiring.delete(owned); };
        oscillator.start(now);
        this.voices.set(tone.id, voice);
      } else if (voice.frequency !== tone.frequency) {
        voice.oscillator.frequency.setTargetAtTime(tone.frequency, now, .01);
        voice.frequency = tone.frequency;
      }
      if (voice.leftTarget !== left) { ramp(voice.left.gain,left,now); voice.leftTarget = left; }
      if (voice.rightTarget !== right) { ramp(voice.right.gain,right,now); voice.rightTarget = right; }
    }
    const master = muted ? 0 : 10 ** (level / 20);
    if (master !== this.masterValue) { this.masters.forEach(node=>ramp(node.gain,master,now)); this.masterValue = master; }
  }
  private retire(voice: Voice) {
    const now = this.context.currentTime;
    ramp(voice.left.gain,0,now); ramp(voice.right.gain,0,now);
    this.retiring.add(voice);
    voice.oscillator.stop(now+.016);
  }
  stop(immediate = false) {
    if (this.disposed) return;
    this.disposed = true;
    const now = this.context.currentTime;
    this.masters.forEach(node => { if (immediate) { node.gain.cancelScheduledValues(now); node.gain.setValueAtTime(0,now); node.disconnect(); } else ramp(node.gain,0,now,.012); });
    const voices = [...this.voices.values(), ...this.retiring];
    voices.forEach(v => { try { v.oscillator.stop(immediate ? now : now+.016); } catch { /* Context closure also stops sources. */ } });
    const release = () => { voices.forEach(v=>{ v.oscillator.disconnect(); v.left.disconnect(); v.right.disconnect(); }); this.masters.forEach(n=>n.disconnect()); this.merger.disconnect(); };
    if (immediate) release(); else setTimeout(release,20);
    this.voices.clear(); this.retiring.clear();
  }
}
