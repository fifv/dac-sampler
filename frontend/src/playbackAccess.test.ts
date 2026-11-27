import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resumePlayback,subscribePlaybackAccess,PlaybackBlockedError} from './playbackAccess';

test('direct playback succeeds without an enable step and clears a previous block',async()=>{
 const events:boolean[]=[];const off=subscribePlaybackAccess(value=>events.push(value));
 try{
  const blocked={state:'suspended',resume:async()=>{throw new DOMException('Gesture required','NotAllowedError');}};
  await assert.rejects(resumePlayback(blocked),PlaybackBlockedError);
  const allowed={state:'suspended',resume:async()=>{allowed.state='running';}};
  await resumePlayback(allowed);
  assert.deepEqual(events,[true,false]);
 }finally{off();}
});
test('pending suspended resume exposes activation recovery; interrupted or cancelled starts do not',async()=>{
 const events:boolean[]=[];const off=subscribePlaybackAccess(value=>events.push(value));
 try{
  await assert.rejects(resumePlayback({state:'suspended',resume:()=>new Promise(()=>{})},5),PlaybackBlockedError);
  assert.deepEqual(events,[true]);events.length=0;
  await assert.rejects(resumePlayback({state:'interrupted',resume:()=>new Promise(()=>{})},5),/could not start/);
  const cancelled={state:'closed',resume:async()=>{}};await resumePlayback(cancelled);
  await assert.rejects(resumePlayback({state:'suspended',resume:async()=>{throw new Error('Device unavailable');}}),/Device unavailable/);
  assert.deepEqual(events,[]);
 }finally{off();}
});
test('a resolved but still suspended resume is not reported as successful playback',async()=>{
 await assert.rejects(resumePlayback({state:'suspended',resume:async()=>{}}),PlaybackBlockedError);
});
