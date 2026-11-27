import assert from 'node:assert/strict';
import test from 'node:test';
import { builtInSines, restoreMultiSine, restoreSineTones, sineMix, sineTone } from './multiSine';

test('multi-sine settings, custom presets, routes and phases survive serialization', () => {
  const settings = restoreMultiSine({});
  settings.advanced = true; settings.name = 'Stereo bass'; settings.preset = 'custom:test';
  settings.tones = [{...sineTone(63.25),channel:'left',phase:90,levelDb:-3}, {...sineTone(125.5),channel:'right',enabled:false}];
  settings.presets = [{id:'test',name:settings.name,tones:settings.tones.map(t=>({...t})),channel:'right',level:-18}];
  assert.deepEqual(restoreMultiSine(JSON.parse(JSON.stringify(settings))), settings);
  const restored = restoreMultiSine(settings);
  restored.tones[0].frequency = 500;
  assert.equal(restored.presets[0].tones[0].frequency,63.25);
});
test('invalid stored settings are bounded; an intentionally empty list stays empty', () => {
  const settings = restoreMultiSine({tones:Array.from({length:50},()=>({id:'duplicate',frequency:NaN,levelDb:100,phase:999,channel:'bad'})),low:20000,high:10,harmonics:99});
  assert.equal(settings.tones.length,32);
  assert.equal(new Set(settings.tones.map(t=>t.id)).size,32);
  assert.ok(settings.high>settings.low);
  assert.equal(settings.harmonics,32);
  assert.deepEqual(restoreSineTones([]),[]);
  assert.equal(settings.tones[0].frequency,1000);
  assert.equal(settings.tones[0].levelDb,12);
  assert.equal(settings.tones[0].channel,'inherit');
});
test('preset builders keep exact frequencies, count, bounds and stereo assignments', () => {
  const settings = restoreMultiSine({fundamental:123.45,harmonics:5,low:40,high:16000,count:32});
  assert.deepEqual(builtInSines('bass',settings).map(t=>t.frequency),[40,80,160]);
  assert.equal(builtInSines('octaves',settings)[0].frequency,31.5);
  const harmonics = builtInSines('harmonics',settings);
  assert.equal(harmonics.length,5); assert.equal(harmonics[2].frequency,123.45*3);
  assert.equal(builtInSines('harmonics',{...settings,fundamental:10000}).length,2);
  const log = builtInSines('log',settings);
  assert.equal(log.length,32); assert.equal(log[0].frequency,40); assert.equal(log.at(-1)!.frequency,16000);
  assert.deepEqual(builtInSines('stereo',settings).map(t=>t.channel),['left','right']);
});
test('headroom preserves relative levels and bounds each stereo channel', () => {
  const tones = [
    {...sineTone(100),levelDb:12,channel:'left' as const},
    {...sineTone(1000),levelDb:6,channel:'both' as const},
    {...sineTone(2000),levelDb:-3,channel:'inherit' as const},
    {...sineTone(3000),levelDb:12,enabled:false},
  ];
  const mix = sineMix(tones,'right');
  for (const key of ['left','right'] as const) assert.ok(mix.voices.reduce((sum,v)=>sum+v[key],0)<=1+1e-12);
  assert.ok(Math.abs(mix.voices[0].left/mix.voices[1].left-10**(6/20))<1e-12);
  assert.equal(mix.voices[2].left,0); assert.equal(mix.voices[3].left,0);
  assert.equal(sineMix(tones.map(t=>({...t,enabled:false}))).attenuationDb,0);
  assert.equal(sineMix([{...sineTone(),levelDb:-6}]).attenuationDb,0,'quiet tones are not boosted');
});
