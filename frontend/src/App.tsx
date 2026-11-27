import { useRemoteControl } from './remoteControl';
import type { ControlSettings } from './remoteControl';
import { PlaybackTarget } from './PlaybackTarget';
import { resumePlayback, subscribePlaybackAccess } from './playbackAccess';
import { MonitorResizer } from './MonitorResizer';
import { SplitPane } from './SplitPane';
import { PlaybackConfiguration } from './PlaybackConfiguration';
import { useLoopback } from './useLoopback';
import './workspace.css';
import { Select } from './Select';
import { Slider } from './Slider';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBridge } from "./bridge";
import type { BridgeConfig } from "./bridge";
import { AudioGenerator } from "./audio";
import { MultiSineEditor } from './MultiSineEditor';
import { restoreMultiSine } from './multiSine';
import { restoreNoise } from './noise';
import type { GeneratorSettings, Wave } from "./audio";
import { PacketDecoder } from "./protocol";
import { DEFAULT_DECIMATIONS, MAX_DECIMATIONS, WAVEFORM_WINDOWS_MS, restoreDecimations, SpectrumStream } from './multirate';
import type { SpectrumSnapshot } from './multirate';
import { Plot } from "./Plot";
import { WaveformPlot } from './WaveformPlot';
import { analyzerChannels, channelTrace, restoreAnalyzerChannel } from './analyzerChannels';
import { GRAPH_FPS, frameGate, restoreSpectrumFps, restoreWaveformFps } from './frameRate';
import { NumberEditor } from "./NumberEditor";
import { playbackOutputs, playbackOutput, isExplicitOutputId, outputChooserSupported, outputRoutingSupported, revealOutputs } from './outputDevices';
import type { OutputDevice, SavedOutput, OutputAccess } from './outputDevices';
import { ResponsePanel } from './ResponsePanel';
import { ResponseRunner, defaultSweep, idleSweep, restoreSweep } from './responseRunner';
import type { SweepSettings } from './responseRunner';
import { MultitoneRunner } from './multitoneRunner';
import { DistortionPanel } from './DistortionPanel';
import { DistortionRunner, defaultDistortion, idleDistortion, restoreDistortion } from './distortionRunner';
import type { DistortionSettings } from './distortionRunner';
import { CrosstalkPanel } from './CrosstalkPanel';
import { CrosstalkRunner, defaultCrosstalk, idleCrosstalk, restoreCrosstalk } from './crosstalkRunner';
import type { CrosstalkSettings } from './crosstalkRunner';

type Preferences = {
  measurementTab: 'response' | 'separation' | 'distortion';
  workspaceRatio: number;
  monitorRatio: number;
  monitorHeight: number;
  compactWorkspaceRatio: number;
  compactMonitorRatio: number;
  connectionExpanded: boolean;
  generatorExpanded: boolean;
  source: "device" | "loopback";
  loopbackDevice: { id: string; name: string };
  loopbackMonitoring: boolean;
  channel: number;
  fftSize: number;
  decimations: number;
  waveformZoom: number;
  waveformFps: number;
  spectrumFps: number;
  logarithmic: boolean;
  windowMs: number;
  frozen: boolean;
  generator: GeneratorSettings;
  output: SavedOutput;
  sweep: SweepSettings;
  multitone: SweepSettings;
  responseMode: 'sweep' | 'multitone';
  responseView: 'full' | 'bass';
  crosstalk: CrosstalkSettings;
  distortion: DistortionSettings;
};
const defaults: Preferences = {
  monitorHeight: 0, measurementTab: 'response', workspaceRatio: .56, monitorRatio: .65,
  compactWorkspaceRatio: .35, compactMonitorRatio: .64,
  connectionExpanded: false, generatorExpanded: false,
  source: "device",
  loopbackDevice: { id: "", name: "" },
  loopbackMonitoring: true,
  channel: 0,
  fftSize: 4096,
  decimations: DEFAULT_DECIMATIONS,
  waveformZoom: 0,
  waveformFps: 30,
  spectrumFps: 10,
  logarithmic: true,
  windowMs: 5,
  frozen: false,
  generator: { wave: "sine", frequency: 1000, level: -24, muted: false, outputChannel: 'both', ...restoreNoise({}), multiSine: restoreMultiSine({}) },
  output: { deviceId: '', label: '' },
  sweep: defaultSweep,
  multitone: { ...defaultSweep, levelDbFS: -24 },
  responseMode: 'sweep',
  responseView: 'bass',
  crosstalk: defaultCrosstalk,
  distortion: defaultDistortion,
};
const waves: Wave[] = ["sine", "triangle", "square", "sawtooth", "noise", "multi-sine"];
const waveformZooms = [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
function restore(): Preferences {
  try {
    const saved = JSON.parse(
      localStorage.getItem("dac-sampler.preferences.v1") ?? "{}",
    );
    const g = saved.generator ?? {};
    const clamp = (v: unknown, min: number, max: number, fallback: number) =>
      typeof v === "number" && Number.isFinite(v)
        ? Math.max(min, Math.min(max, v))
        : fallback;
    return {
      measurementTab: saved.measurementTab === 'distortion' ? 'distortion' : saved.measurementTab === 'separation' ? 'separation' : 'response',
      workspaceRatio: clamp(saved.workspaceRatio, .25, .75, defaults.workspaceRatio),
      monitorHeight: clamp(saved.monitorHeight, 0, 2400, 0),
      monitorRatio: clamp(saved.monitorRatio, .25, .75, defaults.monitorRatio),
      compactWorkspaceRatio: clamp(saved.compactWorkspaceRatio, .25, .75, defaults.compactWorkspaceRatio),
      compactMonitorRatio: clamp(saved.compactMonitorRatio, .25, .75, defaults.compactMonitorRatio),
      connectionExpanded: saved.connectionExpanded === true,
      generatorExpanded: saved.generatorExpanded === true,
      crosstalk: restoreCrosstalk(saved.crosstalk),
      distortion: restoreDistortion(saved.distortion),
      sweep: restoreSweep(saved.sweep),
      multitone: restoreSweep({ ...defaults.multitone, ...saved.multitone }),
      responseMode: saved.responseMode === 'multitone' ? 'multitone' : 'sweep',
      responseView: saved.responseView === 'full' ? 'full' : 'bass',
      decimations: restoreDecimations(saved.decimations),
      waveformZoom: waveformZooms.includes(saved.waveformZoom) ? saved.waveformZoom : 0,
      waveformFps: restoreWaveformFps(saved.waveformFps),
      spectrumFps: restoreSpectrumFps(saved.spectrumFps),
      source: saved.source === "loopback" ? "loopback" : "device",
      loopbackMonitoring: saved.loopbackMonitoring !== false,
      loopbackDevice: { id: typeof saved.loopbackDevice?.id === 'string' ? saved.loopbackDevice.id : '', name: typeof saved.loopbackDevice?.name === 'string' ? saved.loopbackDevice.name : '' },
      channel: restoreAnalyzerChannel(saved.channel),
      fftSize: [1024, 2048, 4096, 8192, 16384].includes(saved.fftSize)
        ? saved.fftSize
        : defaults.fftSize,
      logarithmic: saved.logarithmic !== false,
      windowMs: WAVEFORM_WINDOWS_MS.includes(saved.windowMs)
        ? saved.windowMs
        : 5,
      frozen: saved.frozen === true,
      output: {
        deviceId: typeof saved.output?.deviceId === 'string' && isExplicitOutputId(saved.output.deviceId) ? saved.output.deviceId : '',
        label: typeof saved.output?.label === 'string' ? saved.output.label : '',
      },
      generator: {
        ...restoreNoise(g),
        multiSine: restoreMultiSine(g.multiSine),
        wave: waves.includes(g.wave) ? g.wave : "sine",
        frequency: clamp(g.frequency, 20, 20000, 1000),
        level: clamp(g.level, -90, 0, -24),
        muted: g.muted === true,
        outputChannel: g.outputChannel === 'left' || g.outputChannel === 'right' ? g.outputChannel : 'both',
      },
    };
  } catch {
    return defaults;
  }
}
function Icon({
  name,
}: {
  name:
    "wave" | "play" | "stop" | "refresh" | "volume" | "mute" | "pause" | "usb";
}) {
  const paths = {
    wave: <path d="M2 12h3l3-8 4 16 4-12 3 4h3" />,
    play: <path d="m8 5 11 7-11 7Z" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="1" />,
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M6.1 6.1a8 8 0 0 1 13.2 3M17.9 17.9a8 8 0 0 1-13.2-3" />
      </>
    ),
    volume: (
      <>
        <path d="M4 9h4l5-4v14l-5-4H4Z" />
        <path d="M17 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
      </>
    ),
    mute: (
      <>
        <path d="M4 9h4l5-4v14l-5-4H4Z" />
        <path d="m17 9 5 6m0-6-5 6" />
      </>
    ),
    pause: (
      <>
        <path d="M8 5v14M16 5v14" />
      </>
    ),
    usb: (
      <>
        <path d="M12 21V3m-3 3 3-3 3 3M12 16l6-5V8M12 13 6 9V6" />
        <circle cx="6" cy="5" r="1" />
        <rect x="17" y="5" width="2" height="3" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
const db = (value: number | undefined) =>
  value === undefined ? "—" : value <= -150 ? "−∞" : value.toFixed(1);
const hz = (value: number | null | undefined) =>
  value == null
    ? "—"
    : value >= 1000
      ? `${(value / 1000).toFixed(3)}k`
      : value.toFixed(1);
const bytes = (value: number) =>
  value < 1024
    ? `${value} B`
    : value < 1048576
      ? `${(value / 1024).toFixed(1)} KB`
      : `${(value / 1048576).toFixed(2)} MB`;

export default function App() {
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 980px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 980px)');
    const changed = () => setCompact(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  const [prefs, setPrefs] = useState<Preferences>(restore);
  const monitorRef = useRef<HTMLElement>(null);
  const prefRef = useRef(prefs);
  prefRef.current = prefs;
  const [storageError, setStorageError] = useState("");
  useEffect(() => {
    try {
      localStorage.setItem("dac-sampler.preferences.v1", JSON.stringify(prefs));
    } catch {
      setStorageError(
        "Browser storage unavailable; preferences will not persist.",
      );
    }
  }, [prefs]);
  const updateLocal = (patch: Partial<Preferences>) => {
    const next={...prefRef.current,...patch};prefRef.current=next;setPrefs(next);
  };
  const control=useRemoteControl();
  const [playbackBlocked,setPlaybackBlocked]=useState(false);
  useEffect(()=>subscribePlaybackAccess(setPlaybackBlocked),[]);
  const run=useRef<{id:string;starting:boolean}|null>(null);
  const remote=control.target!=='self';
  const targetDevice=control.devices.find(d=>d.id===control.target);
  const remoteState=remote?targetDevice?.state:null;
  const confirmedPrefs=remoteState?{...prefs,...remoteState.settings}:prefs;
  const controlPrefs={...confirmedPrefs,...control.draft,generator:control.draft.generator?{...confirmedPrefs.generator,...control.draft.generator}:confirmedPrefs.generator};
  const update = (patch:Partial<Preferences>) => {
    const local={...patch};const shared:Partial<ControlSettings>={};
    for(const key of ['generator','sweep','multitone','responseMode','crosstalk','distortion'] as const){
      if(key in local){Object.assign(shared,{[key]:local[key]});delete local[key];}
    }
    if(Object.keys(local).length)updateLocal(local);
    if(Object.keys(shared).length){if(control.lease){control.setError('Stop the active measurement before editing playback settings.');return;}control.patch(shared);}
  };
  const loopback = useLoopback(prefs.source === 'loopback', prefs.loopbackDevice?.id ?? '', prefs.decimations ?? DEFAULT_DECIMATIONS, prefs.loopbackMonitoring ?? true);
  useEffect(() => {
    if (prefs.source !== 'loopback' || prefs.loopbackDevice?.id) return;
    const device = loopback.devices.find(d => d.default);
    if (device) update({ loopbackDevice: { id: device.id, name: device.name } });
  }, [prefs.source, prefs.loopbackDevice?.id, loopback.devices]);
  const generator = prefs.generator;

  const updateGenerator = (patch: Partial<GeneratorSettings>) =>
    {if(!control.lease)control.patch({generator:patch});};
  const [responseState, setResponseState] = useState(idleSweep);
  const [distortionState, setDistortionState] = useState(idleDistortion);
  const distortion = useRef<DistortionRunner | null>(null);
  if (!distortion.current || (!distortion.current.state.active && distortion.current.constructor !== DistortionRunner)) {
    const previous = distortion.current?.state;
    distortion.current?.dispose(); distortion.current = new DistortionRunner(setDistortionState);
    if (previous) distortion.current.state = previous;
  }
  const [crosstalkState, setCrosstalkState] = useState(idleCrosstalk);
  const crosstalk = useRef<CrosstalkRunner | null>(null);
  if (!crosstalk.current || (!crosstalk.current.state.active && crosstalk.current.constructor !== CrosstalkRunner)) {
    const previous = crosstalk.current?.state;
    crosstalk.current?.dispose(); crosstalk.current = new CrosstalkRunner(setCrosstalkState);
    if (previous) crosstalk.current.state = previous;
  }
  const responseMode = prefs.responseMode ?? 'sweep';
  const ResponseController = responseMode === 'multitone' ? MultitoneRunner : ResponseRunner;
  const response = useRef<ResponseRunner | MultitoneRunner | null>(null);
  // Vite preserves refs across hot updates. Replace an outdated idle controller
  // without discarding its result or interrupting a measurement already running.
  if (!response.current || (!response.current.state.active && response.current.constructor !== ResponseController)) {
    const previous = response.current?.state;
    response.current?.dispose();
    response.current = new ResponseController(setResponseState);
    if (previous) response.current.state = previous;
  }
  const decoder = useRef(new PacketDecoder());
  const rings = useRef<SpectrumStream[]>([]);
  if (!rings.current.length) rings.current = [new SpectrumStream(prefs.decimations), new SpectrumStream(prefs.decimations)];
  const live = useRef({
    sampleRate: 0,
    channels: 0,
    frames: 0,
    lastPacket: 0,
    format: 0,
  });
  const [snapshots, setSnapshot] = useState<(SpectrumSnapshot & { channel: number })[] | null>(null);
  const snapshot = snapshots?.[0] ?? null;
  useEffect(() => {
    rings.current.forEach(ring => ring.configure(prefs.decimations ?? DEFAULT_DECIMATIONS));
    setSnapshot(null);
  }, [prefs.decimations]);
  const [packetCount, setPacketCount] = useState(0);
  const [gapCount, setGapCount] = useState(0);
  const [liveRate, setLiveRate] = useState(0);
  const [channels, setChannels] = useState(0);
  const [lastPacketAge, setLastPacketAge] = useState(Infinity);
  const [frameCount, setFrameCount] = useState(0);
  const [overruns, setOverruns] = useState(0);
  const [resyncBytes, setResyncBytes] = useState(0);
  const discontinuities = useRef(0);
  const resetCapture = (reason?: string) => {
    distortion.current?.fail(reason || 'Capture connection changed. Distortion measurement stopped.');
    crosstalk.current?.fail(reason || 'Capture connection changed. Separation measurement stopped.');
    response.current?.fail(reason || 'Capture connection changed. Sweep invalidated; run again after reconnecting.');
    decoder.current.reset();
    rings.current.forEach((r) => r.clear());
    live.current = {
      sampleRate: 0,
      channels: 0,
      frames: 0,
      lastPacket: 0,
      format: 0,
    };
    setPacketCount(0);
    setGapCount(0);
    setLiveRate(0);
    setChannels(0);
    setFrameCount(0);
    discontinuities.current = 0;
    setOverruns(0);
    setResyncBytes(0);
    if (prefRef.current.source === "device") setSnapshot(null);
  };
  const bridge = useBridge((chunk) => {
    const packets = decoder.current.push(chunk);
    for (const packet of packets) {
      distortion.current?.feed(packet);
      crosstalk.current?.feed(packet);
      response.current?.feed(packet);
      if (packet.discontinuity || (live.current.sampleRate !== 0 && live.current.sampleRate !== packet.sampleRate)) {
        discontinuities.current++;
        rings.current.forEach((r) => r.clear());
        if (prefRef.current.source === "device") setSnapshot(null);
      }
      packet.samples.forEach((samples, index) =>
        rings.current[index].push(samples),
      );
      live.current.sampleRate = packet.sampleRate;
      live.current.channels = packet.channels;
      live.current.frames += packet.frameCount;
      live.current.lastPacket = performance.now();
      live.current.format = packet.format;
    }
  }, resetCapture);
  const [draft, setDraft] = useState<BridgeConfig>(bridge.config);
  const [saveNote, setSaveNote] = useState("");
  useEffect(() => {
    setDraft(bridge.config);
  }, [bridge.config]);
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [outputRate, setOutputRate] = useState<number | null>(null);
  const engine = useRef(new AudioGenerator());
  const playToken = useRef(0);
  const [outputs, setOutputs] = useState<OutputDevice[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [outputAccess,setOutputAccess]=useState<OutputAccess>('unknown');
  const [outputAccessError,setOutputAccessError]=useState('');
  const outputScan=useRef(0),discoveryBusy=useRef(false);
  const [outputSetupOpen, setOutputSetupOpen] = useState(false);
  const configurationAnchor=useRef<HTMLButtonElement>(null);
  const outputChoiceTrigger=useRef<HTMLButtonElement>(null);
  const routingSupported = outputRoutingSupported();
  const effectiveOutput = playbackOutput(prefs.output);
  const stopForRouteChange = (message: string) => {
    distortion.current?.fail(message || 'Output selection changed. Distortion measurement stopped.');
    crosstalk.current?.fail(message || 'Output selection changed. Separation measurement stopped.');
    response.current?.fail(message || 'Output selection changed. Sweep stopped.');
    playToken.current++; setPlaying(false); setStarting(false);
    setOutputRate(null); setAudioError(message); void engine.current.stop(true);
  };
  const selectOutput = (value: string) => {
    stopForRouteChange('');
    const output = outputs.find(item => item.deviceId === value);
    updateLocal({ output: output ?? { deviceId: '', label: '' } });
  };
  engine.current.onRouteLost = (message,cause) => {
    stopForRouteChange(message);
    if(cause!=='interruption')updateLocal({ output: { deviceId: '', label: '' } });
  };
  const refreshOutputs = async () => {
    if(discoveryBusy.current)return outputs;
    const scan=++outputScan.current;
    try {
      const next = await playbackOutputs(); if(scan!==outputScan.current)return next;
      setOutputs(next);setOutputAccessError('');
      if(outputAccessError&&audioError===outputAccessError)setAudioError('');
      const id = prefRef.current.output.deviceId;
      if (routingSupported && id && !next.some(output => output.deviceId === id)) {
        stopForRouteChange('Saved output is unavailable or needs permission. Choose the headphone endpoint again.');
      }
      return next;
    } catch (error) {
      if(scan!==outputScan.current)return [];
      if(error instanceof Error&&error.name==='NotAllowedError')setOutputAccess('denied');
      setOutputAccessError(error instanceof Error?error.message:'Could not refresh outputs.');
      stopForRouteChange(error instanceof Error ? error.message : 'Could not enumerate audio outputs.');
      return [];
    }
  };
  useEffect(() => {
    let mounted = true;
    const scan=++outputScan.current;
    void playbackOutputs().then(next => { if (mounted&&scan===outputScan.current) setOutputs(next); }).catch(error => { if (mounted&&scan===outputScan.current) setAudioError(error instanceof Error ? error.message : 'Audio device discovery failed.'); });
    const changed = () => {
      if (!routingSupported||discoveryBusy.current) return;
      const scan=++outputScan.current;
      // Stop immediately while validating an OS device change: browsers may
      // redirect a vanished endpoint before enumeration finishes.
      if(engine.current.state!=='closed'||control.state.current?.starting||response.current?.state.active||crosstalk.current?.state.active||distortion.current?.state.active)
        stopForRouteChange('Audio devices changed. Playback stopped. Check the selected output before restarting.');
      void playbackOutputs().then(next => {
        if (!mounted||scan!==outputScan.current) return;
        setOutputs(next);
        // Keep the saved route while unavailable; permission-related changes
        // must not erase it. Playback still validates the current device list.
      }).catch(() => { if (mounted&&scan===outputScan.current) setOutputs([]); });
    };
    navigator.mediaDevices?.addEventListener('devicechange', changed);
    return () => { mounted = false; navigator.mediaDevices?.removeEventListener('devicechange', changed); };
  }, []);
  const discoverOutputs = async () => {
    if(discoveryBusy.current)return;
    discoveryBusy.current=true;const scan=++outputScan.current;
    stopForRouteChange(''); setDiscovering(true);setOutputAccessError('');
    try {
      const {chosen,outputs:available} = await revealOutputs(prefRef.current.output.deviceId,()=>setOutputAccess('granted'));
      if(scan!==outputScan.current)return;
      setOutputs(available);
      if (chosen) updateLocal({ output: chosen });
      const message=available.length ? '' : 'Access was granted, but this browser exposed no named outputs. Try Refresh outputs.';
      setAudioError(message);setOutputAccessError(message);
    } catch (error) {
      if(error instanceof Error&&error.name==='NotAllowedError')setOutputAccess('denied');
      const message=error instanceof Error && error.name === 'NotAllowedError'
        ? 'Device access was denied or cancelled. Allow audio device access (microphone permission in this browser) in this site’s permissions, then try again.'
        : error instanceof Error ? error.message : 'Output discovery was not granted.';
      setAudioError(message);setOutputAccessError(message);
    }
    finally { discoveryBusy.current=false;setDiscovering(false); }
  };
  useEffect(() => {
    if (!playing) return;
    try { engine.current.update(generator); }
    catch (error) {
      void engine.current.stop(true);
      setPlaying(false);
      setAudioError(error instanceof Error ? error.message : 'Unable to update test signal');
    }
  }, [generator, playing]);
  useEffect(
    () => () => {
      playToken.current++;
      void engine.current.stop();
      response.current?.cancel();
      crosstalk.current?.cancel();
      distortion.current?.cancel();
    },
    [],
  );
  const togglePlayback = async () => {
    if (response.current?.state.active || crosstalk.current?.state.active || distortion.current?.state.active) return;
    const token = ++playToken.current;
    if (playing || starting) {
      setPlaying(false);
      setStarting(false);
      await engine.current.stop();
      return;
    }
    setStarting(true);
    setAudioError("");
    try {
      const output = playbackOutput(prefRef.current.output);
      const available = await playbackOutputs();
      if (playToken.current !== token) return;
      setOutputs(available);
      if (!available.some(device => device.deviceId === output.deviceId)) {
        throw new Error('Selected output is unavailable. Playback remains stopped.');
      }
      await engine.current.start(prefRef.current.generator, output.deviceId);
      if (playToken.current !== token) return;
      setOutputRate(engine.current.sampleRate);
      setPlaying(true);
    } catch (e) {
      if (playToken.current !== token) return;
      setAudioError(
        e instanceof Error ? e.message : "Audio output could not start",
      );
      throw e;
    } finally {
      if (playToken.current === token) setStarting(false);
    }
  };

  useEffect(() => {
    const watchdog = setInterval(() => { response.current?.watch(); crosstalk.current?.watch(); distortion.current?.watch(); }, 200);
    return () => clearInterval(watchdog);
  }, []);
  const startResponse = async () => {
    if (response.current?.state.active || crosstalk.current?.state.active || distortion.current?.state.active) return;
    const token = ++playToken.current;
    setPlaying(false); setStarting(false); setAudioError('');
    await engine.current.stop(true);
    try {
      const output = playbackOutput(prefRef.current.output);
      const available = await playbackOutputs();
      if (playToken.current !== token) return;
      setOutputs(available);
      if (!available.some(device => device.deviceId === output.deviceId))
        throw new Error('Select the named output connected to the ADC before starting the measurement.');
      const settings = prefRef.current.responseMode === 'multitone'
        ? prefRef.current.multitone ?? defaults.multitone : prefRef.current.sweep;
      if (!live.current.sampleRate || performance.now() - live.current.lastPacket > 500 ||
          settings.channel >= live.current.channels)
        throw new Error('A fresh live ADC stream with the selected ADC channel is required.');
      updateLocal({ source: 'device', frozen: false });
      const Runner=prefRef.current.responseMode==='multitone'?MultitoneRunner:ResponseRunner;
      if(response.current?.constructor!==Runner){response.current?.dispose();response.current=new Runner(setResponseState);}
      await response.current!.start(settings, output.deviceId, `${output.label} · Playback: ${control.name}`, live.current.sampleRate);
      if(response.current!.state.error)throw new Error(response.current!.state.error);
    } catch (error) { setAudioError(error instanceof Error ? error.message : 'Sweep could not start'); throw error; }
  };

  const startDistortion = async () => {
    if (response.current?.state.active || crosstalk.current?.state.active || distortion.current?.state.active) return;
    const token = ++playToken.current;
    setPlaying(false); setStarting(false); setAudioError('');
    await engine.current.stop(true);
    try {
      const output = playbackOutput(prefRef.current.output), available = await playbackOutputs();
      if (playToken.current !== token) return;
      setOutputs(available);
      if (!available.some(device => device.deviceId === output.deviceId)) throw new Error('Select the named output connected to the ADC.');
      const settings = prefRef.current.distortion ?? defaultDistortion;
      if (!live.current.sampleRate || performance.now() - live.current.lastPacket > 500 || settings.channel >= live.current.channels)
        throw new Error('A fresh ADC stream with the selected ADC channel is required.');
      updateLocal({ source: 'device', frozen: false });
      updateLocal({ channel: settings.channel });
      await distortion.current!.start(settings, output.deviceId, `${output.label} · Playback: ${control.name}`, live.current.sampleRate);
    } catch (error) { setAudioError(error instanceof Error ? error.message : 'Distortion measurement could not start'); throw error; }
  };

  const startCrosstalk = async () => {
    if (response.current?.state.active || crosstalk.current?.state.active || distortion.current?.state.active) return;
    const token = ++playToken.current;
    setPlaying(false); setStarting(false); setAudioError('');
    await engine.current.stop(true);
    try {
      const output = playbackOutput(prefRef.current.output), available = await playbackOutputs();
      if (playToken.current !== token) return;
      setOutputs(available);
      if (!available.some(device => device.deviceId === output.deviceId)) throw new Error('Select the named stereo output connected to the ADC.');
      if (!live.current.sampleRate || performance.now() - live.current.lastPacket > 500 || live.current.channels !== 2)
        throw new Error('A fresh two-channel ADC stream is required.');
      updateLocal({ source: 'device', frozen: false });
      await crosstalk.current!.start(prefRef.current.crosstalk ?? defaultCrosstalk, output.deviceId, `${output.label} · Playback: ${control.name}`, live.current.sampleRate);
    } catch (error) { setAudioError(error instanceof Error ? error.message : 'Separation measurement could not start'); throw error; }
  };

  useEffect(() => {
    // Capture-health counters keep their own inexpensive 10 Hz cadence.
    const tick = () => {
      const stats = decoder.current.stats;
      setPacketCount(stats.packets);
      setGapCount(discontinuities.current);
      setOverruns(stats.overruns);
      setResyncBytes(stats.discardedBytes);
      setLiveRate(live.current.sampleRate);
      setChannels(live.current.channels);
      setFrameCount(live.current.frames);
      setLastPacketAge(
        live.current.lastPacket
          ? performance.now() - live.current.lastPacket
          : Infinity,
      );
    };
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    setSnapshot(null);
  }, [prefs.source, prefs.channel, prefs.fftSize, prefs.decimations]);
  useEffect(() => {
    if (prefs.frozen) return;
    const due = frameGate(restoreSpectrumFps(prefs.spectrumFps));
    const analyzeFrame = () => {
      const p = prefRef.current;
      const available = p.source === 'loopback' ? loopback.stream.channels : live.current.channels;
      setSnapshot(analyzerChannels(p.channel, available).flatMap(channel => {
        const captured = p.source === 'loopback' ? loopback.stream.snapshot(channel, p.fftSize)
          : live.current.sampleRate ? rings.current[channel].snapshot(p.fftSize, live.current.sampleRate) : null;
        return captured ? [{ ...captured, channel }] : [];
      }));
    };
    let frame: number;
    const tick = (now: number) => {
      if (due(now)) analyzeFrame();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [prefs.source, prefs.channel, prefs.fftSize, prefs.decimations, prefs.spectrumFps, prefs.frozen, loopback.stream]);
  const readWaveform = useCallback(() => {
    const available = prefs.source === 'loopback' ? loopback.stream.channels : live.current.channels;
    return analyzerChannels(prefs.channel, available).flatMap(channel => {
      const captured = prefs.source === 'loopback' ? loopback.stream.waveform(channel)
        : live.current.sampleRate ? rings.current[channel].waveform(live.current.sampleRate) : null;
      return captured ? [{ ...captured, ...channelTrace(channel) }] : [];
    });
  }, [prefs.source, prefs.channel, loopback.stream]);
  const metrics = snapshot?.analysis;
  const sampleRate = prefs.source === "loopback" ? loopback.stream.rate : liveRate;
  const sourceLabel = prefs.source === "loopback" ? "PC loopback" : "Device input";
  const plotData = useMemo(() => (snapshots ?? []).map(captured => ({
    samples: captured.samples, spectrumDb: captured.analysis.spectrumDb,
    frequencies: captured.analysis.frequencies, sampleRate: captured.sampleRate,
    ...channelTrace(captured.channel),
  })), [snapshots]);
  const monitorChannels = prefs.source === 'loopback' ? loopback.stream.channels : channels;
  const metricChannel = prefs.channel === 2 ? ' · L' : '';
  const traceLegend = <span className="trace-legend">{sourceLabel} ·
    {(prefs.channel === 2 ? [0, 1] : [prefs.channel]).map(channel => <span key={channel} className="legend">
      <i style={{ background: channelTrace(channel).color }} />{channel === 0 ? 'L' : 'R'}
      {channel === 1 && monitorChannels === 1 ? ' unavailable (mono)' : ''}
    </span>)}
  </span>;
  const empty = prefs.frozen
    ? "View paused · resume to inspect samples"
    : prefs.source === "device"
      ? prefs.channel === 1 && channels === 1
        ? "Right channel unavailable · device is mono"
        : bridge.status.state === "connected"
          ? "Waiting for valid sample packets"
          : "Connect a device or select PC loopback"
      : loopback.error || (loopback.running
        ? loopback.stream.channels === 1 && prefs.channel === 1 ? 'Right channel unavailable · output is mono' : `${loopback.phase} · waiting for PC audio`
        : 'Select a playback device and start monitoring');

  const stopLocal=async(reason='')=>{
    playToken.current++;setPlaying(false);setStarting(false);
    if(reason){response.current?.fail(reason);crosstalk.current?.fail(reason);distortion.current?.fail(reason);}
    else{response.current?.cancel();crosstalk.current?.cancel();distortion.current?.cancel();}
    if(run.current){control.finish(run.current.id);run.current=null;}
    await engine.current.stop(true);
  };
  control.lost.current=()=>{void stopLocal('Playback control connection lost. Measurement stopped.');};
  const enableAudio=async()=>{
    try{
      const context=new AudioContext();
      try{await resumePlayback(context);}
      finally{await context.close();}
      setAudioError('');control.setError('');return true;
    }catch(error){control.setError(error instanceof Error?error.message:'Audio unavailable');return false;}
  };
  control.handle.current=async(action,payload,id)=>{
    if(action==='stop'){await stopLocal();return;}
    if(response.current?.state.active||crosstalk.current?.state.active||distortion.current?.state.active||run.current)
      throw new Error('A measurement is already using this device.');
    if(action==='patch'){
      const p=payload as Partial<ControlSettings>;
      if(!p||typeof p!=='object')throw new Error('Invalid playback settings');
      const next:Partial<Preferences>={};
      if(p.generator){
        const g={...prefRef.current.generator,...p.generator};
        if(!waves.includes(g.wave)||!Number.isFinite(g.frequency)||g.frequency<20||g.frequency>20000||!Number.isFinite(g.level)||g.level< -90||g.level>0)throw new Error('Invalid generator settings');
        next.generator={...g,...restoreNoise(g),multiSine:restoreMultiSine(g.multiSine)};
      }
      if(p.sweep)next.sweep=restoreSweep(p.sweep);
      if(p.multitone)next.multitone=restoreSweep(p.multitone);
      if(p.crosstalk)next.crosstalk=restoreCrosstalk(p.crosstalk);
      if(p.distortion)next.distortion=restoreDistortion(p.distortion);
      if(p.responseMode)next.responseMode=p.responseMode==='multitone'?'multitone':'sweep';
      updateLocal(next);return;
    }
    if(action==='output'){
      const id=String(payload);if(id!==''&&!outputs.some(o=>o.deviceId===id))throw new Error('Output is unavailable on this device. Setup output there first.');
      selectOutput(id);return;
    }
    if(action==='start'){if(!playing&&!starting)await togglePlayback();return;}
    run.current={id,starting:true};
    try{
      if(action==='response')await startResponse();
      if(action==='separation')await startCrosstalk();
      if(action==='distortion')await startDistortion();
      const error=action==='response'?response.current?.state.error:action==='separation'?crosstalk.current?.state.error:distortion.current?.state.error;
      if(error)throw new Error(error);
      if(run.current?.id===id)run.current.starting=false;
      if(!response.current?.state.active&&!crosstalk.current?.state.active&&!distortion.current?.state.active){control.finish(id);run.current=null;}
    }catch(error){control.finish(id);run.current=null;throw error;}
  };
  useEffect(()=>{
    if(run.current&&!run.current.starting&&!responseState.active&&!crosstalkState.active&&!distortionState.active){control.finish(run.current.id);run.current=null;}
  },[responseState.active,crosstalkState.active,distortionState.active]);
  const captureReady=bridge.status.state==='connected'&&lastPacketAge<500;
  const publishedSettings=useMemo(()=>({generator:prefs.generator,sweep:prefs.sweep,multitone:prefs.multitone,responseMode:prefs.responseMode,crosstalk:prefs.crosstalk,distortion:prefs.distortion}),
    [prefs.generator,prefs.sweep,prefs.multitone,prefs.responseMode,prefs.crosstalk,prefs.distortion]);
  control.state.current={settings:publishedSettings,
    outputs,output:effectiveOutput,routingSupported,outputAccess,outputAccessError,playing,starting,audioError,outputRate,playbackBlocked,visible:!document.hidden,
    captureReady,channels,response:responseState,separation:crosstalkState,distortion:distortionState};
  const requestAction=(action:Parameters<typeof control.command>[0])=>control.command(action);
  const setupOutput=()=>{
    if(targetOnline&&uiOutputs.length>0&&!uiSelectedOutput){
      setOutputSetupOpen(false);
      outputChoiceTrigger.current?.scrollIntoView({block:'nearest',behavior:'instant'});
      outputChoiceTrigger.current?.focus({preventScroll:true});outputChoiceTrigger.current?.click();return;
    }
    setOutputSetupOpen(true);
    // Request within the click's user activation, not after opening the popup.
    if(!remote&&routingSupported&&!discovering&&!controlsLocked&&!uiAccessReady)void discoverOutputs();
  };
  const targetOnline=!remote?control.online:control.online&&!!targetDevice?.online&&!!remoteState;
  const uiGenerator=controlPrefs.generator;
  const multiSineSettings=useMemo(()=>uiGenerator.multiSine??restoreMultiSine({}),[uiGenerator.multiSine]);
  const uiPlaying=remote?!!remoteState?.playing&&targetOnline:playing;
  const uiStarting=control.pendingAction==='start'||(remote?!!remoteState?.starting&&targetOnline:starting);
  const uiOutputs=remote?remoteState?.outputs??[]:outputs;
  const uiOutputAccess=remote?remoteState?.outputAccess??'unknown':outputAccess;
  const uiAccessReady=uiOutputAccess==='granted'||uiOutputs.length>0;
  const uiOutput=uiOutputs.find(o=>o.deviceId===control.pendingOutput)??(remote?remoteState?.output??{deviceId:'',label:''}:effectiveOutput);
  const uiSelectedOutput=targetOnline?uiOutputs.find(o=>o.deviceId===uiOutput.deviceId):undefined;
  const needsOutputChoice=targetOnline&&uiOutputs.length>0&&!uiSelectedOutput;
  const uiRoutingSupported=remote?remoteState?.routingSupported??false:routingSupported;
  const confirmedResponse=remote?remoteState?.response??idleSweep:responseState;
  const confirmedSeparation=remote?remoteState?.separation??idleCrosstalk:crosstalkState;
  const confirmedDistortion=remote?remoteState?.distortion??idleDistortion:distortionState;
  const uiResponse=control.pendingAction==='response'&&!confirmedResponse.active?{...confirmedResponse,active:true,phase:'Starting',error:''}:confirmedResponse;
  const uiSeparation=control.pendingAction==='separation'&&!confirmedSeparation.active?{...confirmedSeparation,active:true,phase:'Starting',error:''}:confirmedSeparation;
  const uiDistortion=control.pendingAction==='distortion'&&!confirmedDistortion.active?{...confirmedDistortion,active:true,phase:'Starting',error:''}:confirmedDistortion;
  const responseViewState=targetOnline?uiResponse:{...uiResponse,active:false,phase:remote?"Disconnected":uiResponse.phase,error:remote?'Playback device offline; this is its last reported result.':uiResponse.error};
  const separationViewState=targetOnline?uiSeparation:{...uiSeparation,active:false,phase:remote?"Disconnected":uiSeparation.phase,error:remote?'Playback device offline; this is its last reported result.':uiSeparation.error};
  const distortionViewState=targetOnline?uiDistortion:{...uiDistortion,active:false,phase:remote?"Disconnected":uiDistortion.phase,error:remote?'Playback device offline; this is its last reported result.':uiDistortion.error};
  const uiResponseMode=controlPrefs.responseMode;
  const uiResponseSettings=uiResponseMode==='multitone'?controlPrefs.multitone:controlPrefs.sweep;
  const uiCaptureReady=targetOnline&&!!(remote?remoteState?.captureReady:captureReady);
  const uiChannels=remote?remoteState?.channels??0:channels;
  const uiAudioError=remote?remoteState?.audioError??'':audioError;
  const uiOutputRate=remote?remoteState?.outputRate??null:outputRate;
  const controlsLocked=!targetOnline||!!control.lease||['response','separation','distortion'].includes(control.pendingAction??'');

  const cdcConnected = bridge.online && bridge.status.state === 'connected';
  const connectionNeedsDetails = !bridge.checking && !cdcConnected;
  const connectionDetailsOpen = connectionNeedsDetails || prefs.connectionExpanded;

  return (
    <div className="app-shell split-workbench">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="wave" />
          </span>
          <strong>DAC Sampler</strong>
          <span className="brand-divider" />
          <span className="brand-subtitle">Audio workbench</span>
          <span className="prototype">PROTOTYPE</span>
        </div>
        <div className="header-connection" aria-label="Device connection">
          <button className={`button small cdc-status ${bridge.checking ? '' : cdcConnected ? 'green-text' : 'amber-text'}`}
            aria-label="CDC connection and capture health" aria-expanded={connectionDetailsOpen}
            aria-controls="connection-drawer" aria-disabled={connectionNeedsDetails}
            title={connectionNeedsDetails ? 'Connection details stay open until CDC reconnects' : `${bridge.checking ? 'Checking connection' : bridge.status.message} · Click for connection settings and capture health`}
            onClick={() => { if (!connectionNeedsDetails) update({ connectionExpanded: !prefs.connectionExpanded }); }}>
            <span className={`status-dot ${bridge.checking ? '' : cdcConnected ? 'green' : 'amber'}`} />
            <span>{bridge.checking ? 'Checking connection' : !bridge.online ? 'Bridge offline' : cdcConnected ? 'CDC connected' : 'CDC disconnected'}</span>
            {cdcConnected && bridge.status.port && <span className="cdc-port">{bridge.status.port}</span>}
            <Icon name="usb" />
          </button>
          <button
            className="button small icon-button"
            onClick={() => {
              void bridge.refresh();
              bridge.reconnect();
            }}
            title="Rescan serial ports and reconnect the browser bridge"
            aria-label="Rescan serial ports and reconnect"
          >
            <Icon name="refresh" />
          </button>
        </div>
      </header>

        <section id="connection-drawer" aria-label="Connection details" className={`connection-drawer${connectionNeedsDetails ? ' disconnected-details' : ''}`} hidden={!connectionDetailsOpen}>
          <div className="connection-detail-status" role="status">
            <strong className={bridge.checking ? '' : cdcConnected ? 'green-text' : 'amber-text'}>{bridge.checking ? 'Checking connection' : bridge.online ? 'Local bridge online' : 'Local bridge offline'}</strong>
            <span>{bridge.checking ? 'Waiting for the local bridge to report device status.' : bridge.online ? bridge.status.message || 'Waiting for the USB CDC device.' : 'Start the Go bridge to reconnect. Connection details stay visible until CDC is connected.'}</span>
          </div>
        <form
          className="connection-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void bridge
              .saveConfig(draft)
              .then((ok) => setSaveNote(ok ? "Connection settings saved" : ""));
          }}
        >
          <label className="field device-field">
            <span>Serial device</span>
            <Select aria-label="Serial device"
              value={draft.port}
              disabled={!bridge.loaded}
              onValueChange={(value) => {
                const port = bridge.ports.find(
                  (p) => p.path === value,
                );
                setDraft((old) => ({
                  ...old,
                  port: value,
                  serialNumber: port?.serialNumber ?? "",
                  vid: port?.isUSB && port.vid ? port.vid : old.vid,
                  pid: port?.isUSB && port.pid ? port.pid : old.pid,
                }));
                setSaveNote("");
              }}
              data-testid="serial-port"
            >
              <option value="">Auto detect matching USB device</option>
              {draft.port &&
                !bridge.ports.some((p) => p.path === draft.port) && (
                  <option value={draft.port}>{draft.port} · unavailable</option>
                )}
              {bridge.ports.map((port) => (
                <option key={port.path} value={port.path}>
                  {port.path}
                  {port.product ? ` · ${port.product}` : ""}
                </option>
              ))}
            </Select>
          </label>
          <label className="field narrow-field">
            <span>VID</span>
            <input
              value={draft.vid}
              maxLength={4}
              placeholder="Any"
              onChange={(e) => {
                setDraft((o) => ({ ...o, vid: e.target.value.toUpperCase() }));
                setSaveNote("");
              }}
              aria-label="USB vendor ID"
            />
          </label>
          <label className="field narrow-field">
            <span>PID</span>
            <input
              value={draft.pid}
              maxLength={4}
              placeholder="Any"
              onChange={(e) => {
                setDraft((o) => ({ ...o, pid: e.target.value.toUpperCase() }));
                setSaveNote("");
              }}
              aria-label="USB product ID"
            />
          </label>
          <label className="field serial-field">
            <span>USB serial</span>
            <input
              value={draft.serialNumber}
              placeholder="Any"
              onChange={(e) => {
                setDraft((o) => ({ ...o, serialNumber: e.target.value }));
                setSaveNote("");
              }}
            />
          </label>
          <label className="field baud-field">
            <span>Baud</span>
            <input
              type="number"
              min="1"
              max="4000000"
              value={draft.baudRate}
              onChange={(e) => {
                setDraft((o) => ({ ...o, baudRate: Number(e.target.value) }));
                setSaveNote("");
              }}
            />
          </label>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={draft.autoConnect}
              onChange={(e) => {
                setDraft((o) => ({ ...o, autoConnect: e.target.checked }));
                setSaveNote("");
              }}
            />{" "}
            Auto reconnect
          </label>
          <button
            className="button small"
            type="submit"
            disabled={!bridge.loaded}
          >
            Apply
          </button>
        </form>
        <div className="connection-help">
          <span className={bridge.error ? "amber-text" : ""}>
            {bridge.error
              ? bridge.online
                ? bridge.error
                : "Start the Go bridge to discover USB devices. This page will reconnect automatically."
              : saveNote ||
                "Choose your capture port or enter its USB IDs for auto detection."}
          </span>
          <span>
            {bridge.ports.length} serial{" "}
            {bridge.ports.length === 1 ? "port" : "ports"} found
          </span>
        </div>
          <section className="stream-panel">
            <div className="eyebrow">DEVICE STREAM</div>
            <h2>Capture health</h2>
            <dl>
              <div>
                <dt>Source</dt>
                <dd>{bridge.status.port || "No device"}</dd>
              </div>
              <div>
                <dt>USB received</dt>
                <dd>{bytes(bridge.status.bytesReceived)}</dd>
              </div>
              <div>
                <dt>Decoded packets</dt>
                <dd>{packetCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Sample frames</dt>
                <dd>{frameCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Channels</dt>
                <dd>{channels || "—"}</dd>
              </div>
              <div>
                <dt>Discontinuities</dt>
                <dd className={gapCount ? "amber-text" : ""}>{gapCount}</dd>
              </div>
              <div>
                <dt>MCU overruns</dt>
                <dd className={overruns ? "amber-text" : ""}>{overruns}</dd>
              </div>
              <div>
                <dt>Resync discarded</dt>
                <dd className={resyncBytes ? "amber-text" : ""}>
                  {bytes(resyncBytes)}
                </dd>
              </div>
              <div>
                <dt>Bridge dropped</dt>
                <dd className={bridge.status.droppedBytes ? "amber-text" : ""}>
                  {bytes(bridge.status.droppedBytes)}
                </dd>
              </div>
            </dl>
            <div className="small-note">
              PC loopback is excluded from all device counters and measurements.
            </div>
          </section>
          <section className="prototype-note">
            <span className="eyebrow">MEASUREMENT NOTES</span>
            <p>
              Levels are relative to digital full scale. The sweep measures the
              complete output/cable/ADC path relative to 1 kHz, without voltage calibration.
            </p>
            <p>Playback and ADC clocks are independent.</p>
          </section>
        </section>

      <main className="workspace">
        <SplitPane className="workspace-split" axis={compact ? 'vertical' : 'horizontal'}
          firstMin={compact ? 340 : 400} secondMin={compact ? 160 : 340}
          ratio={1 - (compact ? prefs.compactWorkspaceRatio : prefs.workspaceRatio)}
          onChange={ratio => update(compact ? { compactWorkspaceRatio: 1 - ratio } : { workspaceRatio: 1 - ratio })}
          label="Measurement and live monitor sizes"
          second={<section className="measurement-pane workspace-area measurement-area" aria-label="Measurements">
            <div className="area-heading"><h1>Measurements</h1></div>
            <div className="measurement-tabs" role="tablist" aria-label="Measurement type"
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const tabs = ['response', 'separation', 'distortion'] as const;
                const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[2]
                  : tabs[(tabs.indexOf(prefs.measurementTab) + (event.key === 'ArrowRight' ? 1 : 2)) % tabs.length];
                update({ measurementTab: next });
                document.getElementById(`${next}-tab`)?.focus();
              }}>
              <button role="tab" id="response-tab" aria-controls="response-page" aria-selected={prefs.measurementTab === 'response'}
                tabIndex={prefs.measurementTab === 'response' ? 0 : -1}
                onClick={() => update({ measurementTab: 'response' })}>Frequency response{responseViewState.active ? ` · ${responseViewState.progress}/${responseViewState.total}` : ''}</button>
              <button role="tab" id="separation-tab" aria-controls="separation-page" aria-selected={prefs.measurementTab === 'separation'}
                tabIndex={prefs.measurementTab === 'separation' ? 0 : -1}
                onClick={() => update({ measurementTab: 'separation' })}>Separation{separationViewState.active ? ` · ${separationViewState.progress}/${separationViewState.total}` : ''}</button>
              <button role="tab" id="distortion-tab" aria-controls="distortion-page" aria-selected={prefs.measurementTab === 'distortion'}
                tabIndex={prefs.measurementTab === 'distortion' ? 0 : -1}
                onClick={() => update({ measurementTab: 'distortion' })}>Distortion{distortionViewState.active ? ` · ${distortionViewState.progress}/${distortionViewState.total}` : ''}</button>
            </div>
            <div className="measurement-scroll">
              <div role="tabpanel" id="response-page" aria-labelledby="response-tab" hidden={prefs.measurementTab !== 'response'}>
          <ResponsePanel settings={uiResponseSettings}
            outputAccessReady={uiOutputs.length>0} outputReady={!targetOnline || !!uiSelectedOutput} onSetupOutput={() => setupOutput()}
            mode={uiResponseMode} onModeChange={responseMode => update({ responseMode })}
            view={prefs.responseView ?? defaults.responseView} onViewChange={responseView => update({ responseView })}
            updateSettings={patch => uiResponseMode === 'multitone'
              ? update({ multitone: restoreSweep({ ...controlPrefs.multitone ?? defaults.multitone, ...patch }) })
              : update({ sweep: restoreSweep({ ...controlPrefs.sweep, ...patch }) })}
            active={responseViewState.active} phase={responseViewState.phase}
            progress={responseViewState.progress} total={responseViewState.total}
            currentHz={responseViewState.currentHz} result={responseViewState.rows} error={responseViewState.error}
            resultLabel={responseViewState.resultLabel} outputLabel={uiOutput.label}
            resultStartHz={responseViewState.startHz} resultEndHz={responseViewState.endHz}
            captureProgress={responseViewState.captureProgress} captureTotal={responseViewState.captureTotal} detail={responseViewState.detail}
            onStart={() => void requestAction('response')} onStop={() => control.command('stop')}
            canStart={!distortionViewState.active && !separationViewState.active && !!uiSelectedOutput && !discovering && uiCaptureReady && !control.lease && uiResponseSettings.channel < uiChannels} />
              </div>
              <div role="tabpanel" id="separation-page" aria-labelledby="separation-tab" hidden={prefs.measurementTab !== 'separation'}>
          <CrosstalkPanel settings={controlPrefs.crosstalk ?? defaultCrosstalk}
            outputAccessReady={uiOutputs.length>0} outputReady={!targetOnline || !!uiSelectedOutput} onSetupOutput={() => setupOutput()}
            updateSettings={patch => update({ crosstalk: restoreCrosstalk({ ...controlPrefs.crosstalk ?? defaultCrosstalk, ...patch }) })}
            state={separationViewState} onStart={() => void requestAction('separation')} onStop={() => control.command('stop')} outputLabel={uiOutput.label}
            canStart={!distortionViewState.active && !responseViewState.active && !!uiSelectedOutput && !discovering && uiCaptureReady && !control.lease && uiChannels === 2} />
              </div>
              <div role="tabpanel" id="distortion-page" aria-labelledby="distortion-tab" hidden={prefs.measurementTab !== 'distortion'}>
                <DistortionPanel settings={controlPrefs.distortion ?? defaultDistortion}
                  updateSettings={patch => update({ distortion: restoreDistortion({ ...controlPrefs.distortion ?? defaultDistortion, ...patch }) })}
                  state={distortionViewState} outputLabel={uiOutput.label}
                  outputAccessReady={uiOutputs.length>0} outputReady={!targetOnline || !!uiSelectedOutput} onSetupOutput={() => setupOutput()}
                  onStart={() => void requestAction('distortion')} onStop={() => control.command('stop')}
                  canStart={!responseViewState.active && !separationViewState.active && !!uiSelectedOutput && !discovering && uiCaptureReady && !control.lease && (controlPrefs.distortion ?? defaultDistortion).channel < uiChannels} />
              </div>
            </div>
          </section>}
          first={<div className="monitor-column workspace-area monitor-area">
            <section ref={monitorRef} className="analyzer live-monitor" aria-label="Live audio monitor"
              style={prefs.monitorHeight ? {height: prefs.monitorHeight, flex: "0 0 auto"} : undefined}>
          <div className="workspace-heading area-heading">
            <h1>Live monitor &amp; signal</h1>
            <div className="workspace-tools">
              <div className="segmented" aria-label="Analyzer source">
                {(["device", "loopback"] as const).map((source) => (
                  <button
                    key={source}
                    className={prefs.source === source ? "selected" : ""}
                    onClick={() => update({ source, loopbackMonitoring: source === 'loopback' })}
                    data-testid={`source-${source}`}
                  >
                    {source === "device" ? "Device input" : "PC loopback"}
                  </button>
                ))}
              </div>
              <button
                className={`button icon-button ${prefs.frozen ? "active" : ""}`}
                onClick={() => update({ frozen: !prefs.frozen })}
                title={
                  prefs.frozen ? "Resume analyzer view" : "Pause analyzer view"
                }
                aria-label={
                  prefs.frozen ? "Resume analyzer view" : "Pause analyzer view"
                }
              >
                <Icon name={prefs.frozen ? "play" : "pause"} />
              </button>
            </div>
          </div>
          {prefs.source === 'loopback' && <div className="loopback-routing" aria-label="PC loopback controls">
            <div className="loopback-controls">
              <Select aria-label="Loopback playback device" value={prefs.loopbackDevice?.id ?? ''}
                renderOption={(id,label)=>{
                  if (!id) return label;
                  const endpoint = loopback.devices.find(item=>item.id===id);
                  return <span className="loopback-option"><span>{endpoint?.name || prefs.loopbackDevice.name}</span>
                    {!endpoint ? <span className="device-tag offline">Unavailable</span>
                      : endpoint.default && <span className="device-tag platform">Windows default</span>}
                  </span>;
                }}
                title={prefs.loopbackDevice?.name || 'Choose the playback device to monitor'}
                onValueChange={id => { const device = loopback.devices.find(d => d.id === id); update({ loopbackDevice: { id, name: device?.name ?? '' } }); }}>
                <option value="">Choose output to monitor</option>
                {prefs.loopbackDevice?.id && !loopback.devices.some(d => d.id === prefs.loopbackDevice.id) && <option value={prefs.loopbackDevice.id}>{prefs.loopbackDevice.name} · unavailable</option>}
                {loopback.devices.map(device => <option key={device.id} value={device.id}>{device.name}{device.default ? ' · Windows default' : ''}</option>)}
              </Select>
              <button className={`button small ${loopback.running ? 'stop-button' : 'primary'}`}
                disabled={!loopback.running && (!prefs.loopbackDevice?.id || loopback.loading || !loopback.devices.some(d => d.id === prefs.loopbackDevice.id))}
                onClick={() => update({ loopbackMonitoring: !loopback.running })}>{loopback.running ? 'Stop monitoring' : 'Start monitoring'}</button>
              <button className="button icon-button" onClick={loopback.refresh} disabled={loopback.loading} title="Refresh loopback devices" aria-label="Refresh loopback devices"><Icon name="refresh" /></button>
            </div>
            <p role="status" className={loopback.error ? 'loopback-error' : ''}>{loopback.error || `${loopback.phase} · Digital playback mix; no microphone or ADC. ${loopback.stream.channels > 2 ? 'Showing the first two channels.' : 'Listening output is unchanged.'}`}</p>
          </div>}
          <div className="source-notice">
            <span className="notice-dot" />
            <strong>
              {prefs.source === "loopback" ? "PC LOOPBACK" : "LIVE DEVICE"}
            </strong>
            <span>
              {prefs.source === "loopback"
                ? "Digital audio from the selected Windows playback device. Separate from MCU measurements."
                : snapshot
                  ? lastPacketAge > 1500
                    ? "No recent samples · showing last captured block"
                    : "Uncalibrated digital samples from the USB bridge."
                  : "Waiting for live DSMP sample packets from the MCU."}
            </span>
          </div>
          <div className="metrics">
            <div className="metric">
              <span>RMS level{metricChannel}</span>
              <strong>
                {db(metrics?.rmsDb)}
                <small>dBFS</small>
              </strong>
            </div>
            <div className="metric">
              <span>Peak level{metricChannel}</span>
              <strong>
                {db(metrics?.peakDb)}
                <small>dBFS</small>
              </strong>
            </div>
            <div className="metric">
              <span>Dominant tone{metricChannel}</span>
              <strong>
                {hz(metrics?.dominantFrequency)}
                <small>Hz</small>
              </strong>
            </div>
            <div className="metric">
              <span>Sample rate</span>
              <strong>
                {sampleRate ? (sampleRate / 1000).toFixed(1) : "—"}
                <small>kHz</small>
              </strong>
            </div>
            <div className="metric">
              <span>Clipped samples{metricChannel}</span>
              <strong className={metrics?.clippedSamples ? "amber-text" : ""}>
                {metrics?.clippedSamples ?? "—"}
                <small>/ block</small>
              </strong>
            </div>
          </div>

          <section className="chart-card spectrum-card">
            <div className="chart-heading">
              <div>
                <h2>Amplitude spectrum</h2>
                <span>Hann window · {(prefs.decimations ?? DEFAULT_DECIMATIONS) ? 'multiresolution amplitude' : 'single-sided amplitude'}</span>
              </div>
              <div className="chart-controls">
                <div className="channel-control">
                  <span>Channel</span>
                  <div className="segmented compact" role="group" aria-label="Analyzer channel">
                    <button
                      className={prefs.channel === 0 ? "selected" : ""}
                      aria-pressed={prefs.channel === 0}
                      onClick={() => update({ channel: 0 })}
                    >
                      Left / mono
                    </button>
                    <button
                      className={prefs.channel === 1 ? "selected" : ""}
                      aria-pressed={prefs.channel === 1}
                      onClick={() => update({ channel: 1 })}
                    >
                      Right
                    </button>
                    <button className={prefs.channel === 2 ? 'selected' : ''}
                      aria-pressed={prefs.channel === 2} onClick={() => update({ channel: 2 })}>Both</button>
                  </div>
                </div>
                <label>
                  FFT
                  <Select aria-label="FFT"
                    value={prefs.fftSize}
                    onValueChange={(value) =>
                      update({ fftSize: Number(value) })
                    }
                  >
                    {[1024, 2048, 4096, 8192, 16384].map((n) => (
                      <option key={n} value={n}>
                        {n.toLocaleString()}
                      </option>
                    ))}
                  </Select>
                </label>
                <label title="Each stage halves the sample rate for a finer, slower bass band. High frequencies retain the original FFT.">
                  Decimations
                  <Select aria-label="Decimations" value={prefs.decimations ?? DEFAULT_DECIMATIONS}
                    onValueChange={value => update({ decimations: Number(value) })}>
                    {Array.from({ length: MAX_DECIMATIONS + 1 }, (_, n) => <option key={n} value={n}>{n === 0 ? '0 · Off' : n}</option>)}
                  </Select>
                </label>
                <label className="graph-refresh" title="Spectrum analysis and refresh rate. Higher rates use more CPU; waveform FPS is independent.">
                  FPS
                  <Select aria-label="Spectrum FPS" value={prefs.spectrumFps ?? 10}
                    onValueChange={value => update({ spectrumFps: restoreSpectrumFps(Number(value)) })}>
                    {GRAPH_FPS.map(fps => <option key={fps} value={fps}>{fps}</option>)}
                  </Select>
                </label>
                <div className="segmented compact">
                  <button
                    className={prefs.logarithmic ? "selected" : ""}
                    onClick={() => update({ logarithmic: true })}
                  >
                    Log
                  </button>
                  <button
                    className={!prefs.logarithmic ? "selected" : ""}
                    onClick={() => update({ logarithmic: false })}
                  >
                    Linear
                  </button>
                </div>
              </div>
            </div>
            <div className="axis-label">dBFS</div>
            <Plot
              kind="spectrum"
              data={plotData}
              logarithmic={prefs.logarithmic}
              windowMs={prefs.windowMs}
              empty={empty}
            />
            <div className="chart-caption">
              {traceLegend}
              <span>
                {snapshot
                  ? `${snapshot.bassBinHz.toFixed(2)} Hz / bin${snapshot.effectiveDecimations ? ' bass' : ''} · ${(snapshot.bassWindowSeconds * 1000).toFixed(0)} ms window`
                  : 'Waiting for spectrum'}
                {snapshot && snapshot.effectiveDecimations < (prefs.decimations ?? DEFAULT_DECIMATIONS)
                  ? ` · Filling bass ${snapshot.effectiveDecimations}/${prefs.decimations ?? DEFAULT_DECIMATIONS}` : ''}
                <span className="caption-separator">·</span>Frequency / Hz
              </span>
            </div>
          </section>

          <section className="chart-card waveform-card">
            <div className="chart-heading">
              <div>
                <h2>Waveform</h2>
                <span>Normalized sample amplitude</span>
              </div>
              <div className="chart-controls">
                <label title="Display magnification only; recorded samples and audio volume are unchanged.">
                  Vertical
                  <Select aria-label="Vertical" value={prefs.waveformZoom ?? 0} onValueChange={value => update({ waveformZoom: Number(value) })}>
                    {waveformZooms.map(zoom => <option key={zoom} value={zoom}>{zoom === 0 ? 'Auto-fit' : `${zoom}×`}</option>)}
                  </Select>
                </label>
                <label>
                  Time span
                  <Select aria-label="Time span"
                    value={prefs.windowMs}
                    onValueChange={(value) =>
                      update({ windowMs: Number(value) })
                    }
                  >
                    {WAVEFORM_WINDOWS_MS.map((n) => (
                      <option key={n} value={n}>
                        {n === 1000 ? '1 s' : `${n} ms`}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="graph-refresh" title="Waveform refresh rate, independent of spectrum FPS.">
                  FPS
                  <Select aria-label="Waveform FPS" value={prefs.waveformFps}
                    onValueChange={value => update({ waveformFps: restoreWaveformFps(Number(value)) })}>
                    {GRAPH_FPS.map(fps => <option key={fps} value={fps}>{fps}</option>)}
                  </Select>
                </label>
              </div>
            </div>
            <WaveformPlot
              key={`${prefs.source}:${prefs.channel}:${prefs.decimations}:${prefs.source === 'loopback' ? prefs.loopbackDevice.id : ''}`}
              read={readWaveform}
              fps={prefs.waveformFps}
              frozen={prefs.frozen}
              windowMs={prefs.windowMs}
              waveformZoom={prefs.waveformZoom ?? 0}
              empty={empty}
            />
            <div className="chart-caption">
              {traceLegend}
              <span>Time / ms</span>
            </div>
          </section>
            </section>
            <MonitorResizer monitor={monitorRef} height={prefs.monitorHeight} onChange={monitorHeight=>update({monitorHeight})}/>
            <section className="generator-panel">
            <div className="panel-heading">
              <div>
                <div className="eyebrow">GENERATOR</div>
                <h2>Test signal</h2>
              </div>
            <div className="output-buttons">
              <button
                className={`button output-button ${uiPlaying || uiStarting ? "stop-button" : "primary"}`}
                onClick={() => void requestAction(uiPlaying||uiStarting?'stop':'start')}
                disabled={!!control.lease || responseViewState.active || separationViewState.active || distortionViewState.active || (!uiPlaying && !uiStarting && (!uiSelectedOutput || discovering))}
                data-testid="audio-toggle"
              >
                <Icon name={uiPlaying || uiStarting ? "stop" : "play"} />
                {responseViewState.active || separationViewState.active || distortionViewState.active ? "Measuring" : control.pendingAction === "stop" ? "Stopping…" : uiStarting ? "Starting…" : uiPlaying ? "Stop output" : "Start output"}
              </button>
              <button
                className={`button icon-button mute-button ${uiGenerator.muted ? "active" : ""}`}
                title={
                  uiGenerator.muted ? "Unmute audio output" : "Mute audio output"
                }
                aria-label={
                  uiGenerator.muted ? "Unmute audio output" : "Mute audio output"
                }
                aria-pressed={uiGenerator.muted}
                disabled={!!control.lease || responseViewState.active || separationViewState.active || distortionViewState.active}
                onClick={() => updateGenerator({ muted: !uiGenerator.muted })}
              >
                <Icon name={uiGenerator.muted ? "mute" : "volume"} />
              </button>
            </div>
            </div>
            <p className="panel-description">Computer audio output</p>
            <PlaybackTarget control={control} configureRef={configurationAnchor} configureOpen={outputSetupOpen} onConfigure={()=>targetOnline&&!uiAccessReady?setupOutput():setOutputSetupOpen(open=>!open)} needsSetup={targetOnline&&!uiAccessReady} blocked={playbackBlocked} enable={()=>void enableAudio()} audioError={uiAudioError}
              outputHint={!uiSelectedOutput?(uiAccessReady?'Choose an output to continue.':'Choose the output wired to the ADC. Use Setup output on the playback device if access is needed.'):''}
              outputControls={<div className={`output-routing${needsOutputChoice?' needs-selection':''}`}>
              <div className="field"><span className="output-route-label">Output{!uiSelectedOutput && uiOutput.deviceId && <span className="output-route-status">Unavailable</span>}</span><div className="output-route-row">
                {needsOutputChoice&&<svg className="output-choice-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4v5m0 2v1"/></svg>}
                <Select triggerRef={outputChoiceTrigger} aria-label="Playback output"
                renderOption={(id,label,location)=>!id&&location==='trigger'?'Select output to continue':label}
                value={uiOutput.deviceId}
                disabled={controlsLocked || !uiRoutingSupported || discovering}
                title={needsOutputChoice?'Select an output to enable playback and measurements':uiOutput.label || 'Choose the named headphone endpoint wired to the ADC'}
                onValueChange={id=>control.command('output',id)} data-testid="audio-output-device">
                <option value="">Disable output</option>
                {uiRoutingSupported && uiOutput.deviceId && !uiSelectedOutput && <option value={uiOutput.deviceId}>{uiOutput.label || 'Saved output'}</option>}
                {uiOutputs.map(output => <option key={output.deviceId} value={output.deviceId}>{output.label}</option>)}
              </Select></div></div>

            </div>}
              />
            <fieldset className="control-fields" disabled={controlsLocked} inert={controlsLocked}>
            <div className="generator-shape-row">
            <div className="wave-picker" aria-label="Waveform">
              {waves.map((wave) => (
                <button
                  key={wave}
                  className={uiGenerator.wave === wave ? "selected" : ""}
                  onClick={() => updateGenerator({ wave })}
                  title={wave === "noise" ? "Band-limited white or pink noise" : wave}
                  data-testid={`wave-${wave}`}
                >
                  <WaveIcon wave={wave} />
                  <span>
                    {wave === 'multi-sine' ? 'Multi-sine' : wave === "sawtooth"
                      ? "Saw"
                      : wave.charAt(0).toUpperCase() + wave.slice(1)}
                  </span>
                </button>
              ))}
            </div>
            <div className="generator-channel-row">
              <span>Channel</span>
              <div className="segmented compact" role="group" aria-label="Generator playback channel">
                {(['left', 'right', 'both'] as const).map(outputChannel => <button key={outputChannel}
                  aria-label={outputChannel === 'left' ? 'Left' : outputChannel === 'right' ? 'Right' : 'Both'}
                  title={outputChannel === 'left' ? 'Left channel' : outputChannel === 'right' ? 'Right channel' : 'Both channels'}
                  aria-pressed={(uiGenerator.outputChannel ?? 'both') === outputChannel}
                  className={(uiGenerator.outputChannel ?? 'both') === outputChannel ? 'selected' : ''}
                  onClick={() => updateGenerator({ outputChannel })}>{outputChannel === 'left' ? 'L' : outputChannel === 'right' ? 'R' : 'Both'}</button>)}
              </div>
            </div>
            </div>
            {uiGenerator.wave === 'multi-sine' ? <MultiSineEditor settings={multiSineSettings}
              channel={uiGenerator.outputChannel ?? 'both'} level={uiGenerator.level}
              onChange={(multiSine,mix)=>updateGenerator({multiSine,...mix})} /> : <div className="generator-mode-controls">
            <div className="noise-controls" aria-hidden={uiGenerator.wave !== 'noise'} inert={uiGenerator.wave !== 'noise'}>
              <div className="segmented compact" role="group" aria-label="Noise color">
                {(['white', 'pink'] as const).map(noiseColor => <button key={noiseColor}
                  aria-pressed={(uiGenerator.noiseColor ?? 'white') === noiseColor}
                  className={(uiGenerator.noiseColor ?? 'white') === noiseColor ? 'selected' : ''}
                  onClick={() => updateGenerator({ noiseColor })}>{noiseColor === 'white' ? 'White' : 'Pink'}</button>)}
              </div>
              <label className="generator-field"><span>Low</span><div className="unit-input">
                <NumberEditor value={uiGenerator.noiseLowHz ?? 20} min={20} max={(uiGenerator.noiseHighHz ?? 20000) - 1}
                  step={100} fine={1} onCommit={noiseLowHz => updateGenerator({ noiseLowHz })} testId="noise-low" />
                <span>Hz</span></div></label>
              <label className="generator-field"><span>High</span><div className="unit-input">
                <NumberEditor value={uiGenerator.noiseHighHz ?? 20000} min={(uiGenerator.noiseLowHz ?? 20) + 1} max={20000}
                  step={100} fine={1} onCommit={noiseHighHz => updateGenerator({ noiseHighHz })} testId="noise-high" />
                <span>Hz</span></div></label>
            </div>
            <div className="tone-controls" aria-hidden={uiGenerator.wave === 'noise'} inert={uiGenerator.wave === 'noise'}>
              <div className="generator-field frequency-field">
                <span>Freq</span>
                <div className="unit-input frequency-input">
                  <NumberEditor value={uiGenerator.frequency} min={20} max={20000} step={100} fine={1}
                    onCommit={frequency=>updateGenerator({frequency})} testId="generator-frequency" ariaLabel="Generator frequency in Hz"/>
                  <span>Hz</span>
                  <Select aria-label="Frequency presets" title="Frequency presets" value={uiGenerator.frequency}
                    onValueChange={value=>updateGenerator({frequency:Number(value)})}>
                    {[100,1000,10000].map(value=><option key={value} value={value}>{value>=1000?`${value/1000}k`:value} Hz</option>)}
                  </Select>
                </div>
              </div>
              <Slider className="frequency-slider" aria-label="Generator frequency"
                aria-valuetext={`${uiGenerator.frequency} Hz`} min={20} max={20000} scale="log"
                step={1} keyboardStep={100} fineStep={1} value={uiGenerator.frequency}
                onValueChange={frequency => updateGenerator({ frequency })}
                title="20 Hz–20 kHz · logarithmic scale · arrows: 100 Hz, Shift: 1 Hz, Alt: 500 Hz" />
            </div>
            </div>}
            <div className="generator-controls">
              <label className="generator-field level-field">
                <span>{uiGenerator.wave === 'multi-sine' ? 'Ceiling' : 'Level'}</span>
                <div className="unit-input">
                  <NumberEditor
                    value={uiGenerator.level}
                    min={-90}
                    max={0}
                    step={1}
                    fine={0.1}
                    onCommit={(level) => updateGenerator({ level })}
                    testId="generator-level"
                  />
                  <span>dBFS</span>
                </div>
              </label>
              <Slider
                className="level-slider"
                aria-label="Generator peak level"
                aria-valuetext={`${uiGenerator.level} dBFS`}
                min={-90}
                max={0}
                step={0.1}
                keyboardStep={1}
                fineStep={0.1}
                value={uiGenerator.level}
                onValueChange={level => updateGenerator({ level })}
              />
              <div className="range-labels">
                <span>−90</span>
                <span>−45</span>
                <span>0 dBFS</span>
              </div>
            </div>
            </fieldset>


          </section>
          </div>}
        />
      </main>
      <PlaybackConfiguration open={outputSetupOpen} onClose={()=>setOutputSetupOpen(false)} anchor={configurationAnchor} supported={uiRoutingSupported}
        chooser={!remote&&outputChooserSupported()} busy={!remote&&discovering} needsSetup={targetOnline&&!uiAccessReady}
        access={uiOutputAccess} outputCount={uiOutputs.length} outputSelected={!!uiSelectedOutput} accessError={remote?remoteState?.outputAccessError??'':outputAccessError}
        onDiscover={()=>void discoverOutputs()} remote={remote} online={targetOnline}
        localName={control.name} onRename={control.setName} outputRate={uiOutputRate} onRefresh={()=>void refreshOutputs()}
        locked={controlsLocked} blocked={remote?!!remoteState?.playbackBlocked:playbackBlocked} onEnable={()=>void enableAudio()}/>
      <footer>
        <span>
          <span
            className={`status-dot ${prefs.source === "loopback" ? "blue" : snapshot ? "green" : ""}`}
          />
          {prefs.source === "loopback"
            ? `PC loopback · ${loopback.phase.toLowerCase()}`
            : snapshot
              ? "Device samples"
              : "Device mode · waiting for samples"}
          {prefs.frozen ? " · view paused" : ""}
        </span>
        <span className="footer-center">
          {storageError ||
            "Preferences saved locally · audio output never starts automatically"}
        </span>
        <span>USB CDC · DSMP v1</span>
      </footer>
    </div>
  );
}

function WaveIcon({ wave }: { wave: Wave }) {
  const path = {
    sine: "M1 14C5 14 5 3 9 3S13 25 17 25 21 14 25 14",
    triangle: "M1 14 7 3 19 25 25 14",
    square: "M1 22V5h12v17h12V5",
    sawtooth: "M1 23 13 4v19L25 4",
    'multi-sine': "M1 14C3 3 5 25 7 14S11 3 13 14s4 11 6 0 4-11 6 0M1 18C5 26 7 2 13 12s7 12 12-5",
    noise:
      "M1 14 3 8 5 18 7 4 9 22 11 11 13 17 15 5 17 24 19 10 21 20 23 6 25 14",
  }[wave];
  return (
    <svg
      viewBox="0 0 26 28"
      width="26"
      height="28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
