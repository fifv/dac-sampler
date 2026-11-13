import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureCrosstalk, measureCrosstalkBlock, summarizeCrosstalk, crosstalkWindowSize } from './crosstalkDsp';
import { CrosstalkRunner, defaultCrosstalk, restoreCrosstalk } from './crosstalkRunner';
import type { GeneratorSettings } from './audio';
import type { SamplePacket } from './protocol';

const sine = (hz: number, amplitude: number, length: number, phase = 0, offset = 0) =>
  Float32Array.from({ length }, (_, i) => offset + amplitude * Math.sin(2 * Math.PI * hz * i / 48000 + phase));
test('shared-clock fit measures delayed leakage at bass, mid and treble without FFT scalloping', () => {
  for (const hz of [20, 100, 1000, 17777, 20000]) {
    const n = crosstalkWindowSize(hz, 48000), actual = hz * 1.001;
    const reading = measureCrosstalk(sine(actual, .1, n, .37, .01), sine(actual, .0001, n, 1.8, -.02), 48000, hz);
    assert.equal(reading.resolved, true, `${hz} must resolve`);
    assert.ok(Math.abs(reading.crosstalkDb + 60) < .03, `${hz}: ${reading.crosstalkDb}`);
  }
});
test('silence and noise are marked unresolved rather than infinite separation', () => {
  let seed = 31;
  const noise = Float32Array.from({length:4096}, () => { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return (seed/2**32-.5)*.001; });
  for (const samples of [new Float32Array(4096), noise]) {
    const reading = measureCrosstalk(sine(1000.2,.1,4096),samples,48000,1000);
    assert.equal(reading.resolved, false);
    assert.ok(Number.isFinite(reading.floorDb));
  }
});
test('strong crossfeed resolves, and wrong tones or clipping reject', () => {
  const main = sine(1000,.1,4096);
  const reading = measureCrosstalk(main,sine(1000,.05,4096,1),48000,1000);
  assert.ok(Math.abs(reading.crosstalkDb + 6.0206) < .01);
  assert.throws(() => measureCrosstalk(main,sine(1000,1.1,4096),48000,1000), /clipped/);
  assert.throws(() => measureCrosstalk(main,new Float32Array(4096),48000,2000), /match/);
});
test('nearby unrelated interference does not masquerade as resolved leakage', () => {
  const reading = measureCrosstalk(sine(1000,.1,16384),sine(990,.001,16384,.7),48000,1000);
  assert.equal(reading.resolved,false);
});
class Audio {
  sampleRate = 48000;
  onRouteLost: ((message: string) => void) | null = null;
  settings: GeneratorSettings = { wave:'sine', frequency:1000, level:-24, muted:true };
  starts: GeneratorSettings[] = [];
  stops = 0;
  polarities: number[] = [];
  pending: (() => void) | null = null;
  delay = false;
  async start(settings: GeneratorSettings) { this.starts.push(settings); this.settings = settings;
    if (this.delay) await new Promise<void>(resolve => { this.pending = resolve; }); }
  update(settings: GeneratorSettings) { this.settings = settings; this.polarities.push(settings.polarity ?? 1); }
  async stop() { this.stops++; this.settings = { ...this.settings, muted: true }; }
}
function packets(audio: Audio, swapped = false) {
  let first = 0;
  return (): SamplePacket => {
    const hz = audio.settings.frequency * 1.0005;
    const leftDriven = audio.settings.outputChannel === 'left';
    const channels = [0,1].map(channel => {
      const isMain = channel === (leftDriven ? 0 : 1);
      return Float32Array.from({length:256}, (_, i) => (audio.settings.polarity ?? 1) * (isMain ? .1 : leftDriven ? .0001 : .001) * Math.sin(2*Math.PI*hz*(first+i)/48000 + (isMain ? 0 : .7)));
    });
    if (swapped) channels.reverse();
    const packet: SamplePacket = { sampleRate:48000, channels:2, frameCount:256, sequence:first/256,
      firstSampleIndex:BigInt(first),overrunCount:0,format:1,discontinuity:false,samples:channels };
    first += 256; return packet;
  };
}
test('runner alternates stereo routing, measures both directions and supports swapped ADC wiring', async () => {
  for (const leftAdc of [0,1]) {
    const audio = new Audio(), runner = new CrosstalkRunner(() => {}, audio);
    await runner.start({...defaultCrosstalk,startHz:1000,endHz:2000,points:3,leftAdc},'named','Test',48000);
    const packet = packets(audio,leftAdc===1);
    assert.equal(audio.starts[0].muted,true);
    for(let i=0;i<6000 && runner.state.active;i++) runner.feed(packet());
    assert.equal(runner.state.phase,'Complete');
    assert.equal(runner.state.rows.length,6);
    for (const row of runner.state.rows) assert.ok(Math.abs(row.crosstalkDb - (row.direction==='L → R'?-60:-40)) < .05);
    assert.equal(audio.stops,1);
    assert.ok(audio.polarities.includes(-1));
    assert.ok(runner.state.rows.every(row=>row.blocks!>=4 && row.integrationSeconds!>=2));
  }
});
test('single tone and stopped startup do not leave playback active', async () => {
  const audio = new Audio(), runner = new CrosstalkRunner(() => {}, audio);
  await runner.start({...defaultCrosstalk,startHz:1000,endHz:1000},'named','Test',48000);
  const packet = packets(audio);
  for(let i=0;i<2000 && runner.state.active;i++) runner.feed(packet());
  assert.equal(runner.state.rows.length,2);
  audio.delay=true;
  const pending = runner.start(defaultCrosstalk,'named','Test',48000);
  runner.cancel(); audio.pending!(); await pending;
  assert.equal(audio.settings.muted,true); assert.equal(runner.state.active,false);
});
test('packet gaps, mono, clipping on either channel, route loss and watchdog stop capture', async () => {
  for (const failure of ['gap','mono','clipLeft','clipRight','route','stall','timeout']) {
    let now=0; const audio=new Audio(), runner=new CrosstalkRunner(()=>{},audio,()=>now);
    await runner.start(defaultCrosstalk,'named','Test',48000);
    const packet=packets(audio)();
    if(failure==='gap') packet.discontinuity=true;
    if(failure==='mono') {packet.channels=1;packet.samples.pop();}
    if(failure==='clipLeft') packet.samples[0][0]=1;
    if(failure==='clipRight') packet.samples[1][0]=1;
    if(failure==='route') audio.onRouteLost!('Route lost');
    else if(failure==='stall') {now=1600;runner.watch();}
    else if(failure==='timeout') {now=17000;runner.feed(packet);runner.watch();}
    else runner.feed(packet);
    assert.equal(runner.state.phase,'Failed',failure); assert.equal(audio.settings.muted,true);
  }
  assert.deepEqual(restoreCrosstalk(undefined),defaultCrosstalk);
});

test('complex averaging resolves -80 dB leakage beside much stronger 990 Hz interference', () => {
  let seed=17;
  const blocks=[];
  for(let block=0;block<8;block++) {
    const n=16384, first=block*(n+9600), sign=block%2 ? -1 : 1;
    const main=Float32Array.from({length:n},(_,i)=>sign*.3*Math.sin(2*Math.PI*1000.3*(first+i)/48000));
    const leak=Float32Array.from({length:n},(_,i)=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return sign*.00003*Math.sin(2*Math.PI*1000.3*(first+i)/48000+.8)
        +.0002*Math.sin(2*Math.PI*990*(first+i)/48000)+.00005*(seed/2**32-.5);
    });
    blocks.push(measureCrosstalkBlock(main,leak,48000,1000));
  }
  const result=summarizeCrosstalk(blocks,1000);
  assert.equal(result.resolved,true);
  assert.ok(Math.abs(result.crosstalkDb+80)<.6,`${result.crosstalkDb}`);
  assert.ok(result.floorDb < -85,`${result.floorDb}`);
});

test('phase-alternated integration rejects near and coincident unrelated tones', () => {
  for(const interferer of [990,999,1000]) {
    const blocks=[];
    for(let block=0;block<8;block++) {
      const n=16384,first=block*(n+9600),sign=block%2 ? -1 : 1;
      const main=Float32Array.from({length:n},(_,i)=>sign*.1*Math.sin(2*Math.PI*1000*(first+i)/48000));
      const quiet=Float32Array.from({length:n},(_,i)=>.001*Math.sin(2*Math.PI*interferer*(first+i)/48000+.4));
      blocks.push(measureCrosstalkBlock(main,quiet,48000,1000));
    }
    assert.equal(summarizeCrosstalk(blocks,1000).resolved,false,`${interferer} Hz`);
  }
});

test('longer integration lowers random-noise uncertainty without reporting noise as separation', () => {
  let seed=51;
  const blocks=[];
  for(let block=0;block<24;block++) {
    const main=sine(1000.2,.1,16384,block*.73);
    const quiet=Float32Array.from({length:16384},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return .001*(seed/2**32-.5);});
    blocks.push(measureCrosstalkBlock(main,quiet,48000,1000));
  }
  const short=summarizeCrosstalk(blocks.slice(0,4),1000),long=summarizeCrosstalk(blocks,1000);
  assert.equal(short.resolved,false);assert.equal(long.resolved,false);
  assert.ok(long.floorDb < short.floorDb-5,`${short.floorDb} → ${long.floorDb}`);
});
