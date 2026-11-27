export type StereoChannel = 'left' | 'right' | 'both';
export type ToneChannel = StereoChannel | 'inherit';
export interface SineTone { id: string; enabled: boolean; frequency: number; levelDb: number; channel: ToneChannel; phase: number }
export interface SinePreset { id: string; name: string; tones: SineTone[]; channel: StereoChannel; level: number }
export interface MultiSineSettings {
  tones: SineTone[]; advanced: boolean; preset: string; name: string;
  fundamental: number; harmonics: number; low: number; high: number; count: number;
  presets: SinePreset[];
}
export const MAX_SINE_TONES = 32;
let sequence = 0;
export const sineId = () => `sine-${Date.now().toString(36)}-${sequence++}`;
export const sineTone = (frequency = 1000): SineTone => ({ id: sineId(), enabled: true, frequency, levelDb: 0, channel: 'inherit', phase: 0 });
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
const bound = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
export const stereoChannel = (v: unknown): StereoChannel => v === 'left' || v === 'right' ? v : 'both';
export function restoreSineTones(value: unknown): SineTone[] {
  if (!Array.isArray(value)) return [100, 1000, 10000].map((frequency,index)=>({...sineTone(frequency),id:`default-${index}`}));
  const used = new Set<string>();
  return value.slice(0, MAX_SINE_TONES).map((raw, index) => {
    const v = record(raw);
    let id = typeof v.id === 'string' && v.id ? v.id.slice(0, 100) : `tone-${index}`;
    while (used.has(id)) id += `-${index}`;
    used.add(id);
    return { id, enabled: v.enabled !== false, frequency: bound(v.frequency, 20, 20000, 1000),
      levelDb: bound(v.levelDb, -90, 12, 0), channel: ['left','right','both'].includes(String(v.channel)) ? v.channel as StereoChannel : 'inherit',
      phase: bound(v.phase, -180, 180, 0) };
  });
}
export function restoreMultiSine(value: unknown): MultiSineSettings {
  const v = record(value), low = bound(v.low, 20, 19999, 20);
  const ids = new Set<string>();
  const presets = (Array.isArray(v.presets) ? v.presets : []).map(record).filter(p => typeof p.id === 'string' && typeof p.name === 'string')
    .filter(p => { if (ids.has(p.id as string)) return false; ids.add(p.id as string); return true; })
    .map(p => ({ id: p.id as string, name: (p.name as string).slice(0, 80), tones: restoreSineTones(p.tones), channel: stereoChannel(p.channel), level: bound(p.level, -90, 0, -24) }));
  return { tones: restoreSineTones(v.tones), advanced: v.advanced === true,
    preset: typeof v.preset === 'string' ? v.preset : 'three-band', name: typeof v.name === 'string' ? v.name.slice(0,80) : '',
    fundamental: bound(v.fundamental, 20, 20000, 100), harmonics: Math.round(bound(v.harmonics, 1, 32, 8)),
    low, high: bound(v.high, low + 1, 20000, 20000), count: Math.round(bound(v.count, 2, 32, 12)), presets };
}
export const SINE_PRESETS = [
  ['bass', 'Bass trio'], ['three-band', 'Three-band'], ['octaves', 'Octaves'],
  ['harmonics', 'Harmonic series'], ['log', 'Log-spaced'], ['stereo', 'Stereo check'],
] as const;
export function builtInSines(kind: string, settings: MultiSineSettings): SineTone[] {
  let frequencies: number[];
  switch (kind) {
    case 'bass': frequencies = [40, 80, 160]; break;
    case 'octaves': frequencies = [31.5,63,125,250,500,1000,2000,4000,8000,16000]; break;
    case 'harmonics': frequencies = Array.from({length:settings.harmonics}, (_, i) => settings.fundamental * (i + 1)).filter(f => f <= 20000); break;
    case 'log': frequencies = Array.from({length:settings.count}, (_, i) => Math.round(settings.low * (settings.high / settings.low) ** (i / (settings.count - 1)) * 1000) / 1000); break;
    case 'stereo': return [{...sineTone(440), channel:'left'}, {...sineTone(880), channel:'right'}];
    default: frequencies = [100,1000,10000];
  }
  return frequencies.map(sineTone);
}

/** Conservative per-channel peak bound, valid for arbitrary frequencies/phases.
 * Shared linear attenuation preserves all relative levels; it never boosts. */
export function sineMix(tones: readonly SineTone[], globalChannel: StereoChannel = 'both') {
  const voices = tones.map(tone => {
    const channel = tone.channel === 'inherit' ? globalChannel : tone.channel;
    const amplitude = tone.enabled ? 10 ** (tone.levelDb / 20) : 0;
    return { tone, left: channel === 'right' ? 0 : amplitude, right: channel === 'left' ? 0 : amplitude };
  });
  const peak = Math.max(1, voices.reduce((s,v)=>s+v.left,0), voices.reduce((s,v)=>s+v.right,0));
  return { attenuationDb: peak === 1 ? 0 : -20 * Math.log10(peak), voices: voices.map(v=>({...v, left:v.left/peak, right:v.right/peak})) };
}
