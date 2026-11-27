import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ControlDispatch,mergePatch} from './controlDispatch';
import type {Intent} from './controlDispatch';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('first command sends immediately and later slider edits coalesce without losing distinct fields',async()=>{
 const sent:Intent[]=[];const completions:Array<()=>void>=[];
 let pending:Intent[]=[];
 const dispatch=new ControlDispatch(i=>{sent.push({...i});return new Promise<void>(r=>completions.push(r));},i=>{pending=i;},()=>assert.fail('unexpected failure'));
 dispatch.enqueue('phone','patch',{generator:{frequency:1000}});
 assert.equal(sent.length,1,'no debounce or timer before first send');
 dispatch.enqueue('phone','patch',{generator:{frequency:2000}});
 dispatch.enqueue('phone','patch',{generator:{frequency:3000,level:-24}});
 assert.equal(sent.length,1);assert.equal(pending.length,2);
 completions.shift()!();await tick();
 assert.deepEqual(sent[1].payload,{generator:{frequency:3000,level:-24}});
 completions.shift()!();await tick();assert.equal(pending.length,0);
});
test('stop bypasses a slow start and discards queued edits; reconnect never replays commands',async()=>{
 const sent:Intent[]=[];const finish:Array<()=>void>=[];
 const dispatch=new ControlDispatch(i=>{sent.push(i);return new Promise<void>(r=>finish.push(r));},()=>{},()=>{});
 dispatch.enqueue('phone','start');dispatch.enqueue('phone','patch',{generator:{level:-40}});dispatch.enqueue('phone','stop');
 assert.deepEqual(sent.map(i=>i.action),['start','stop']);
 dispatch.reset();finish.forEach(f=>f());await tick();assert.equal(sent.length,2);
});
test('rejected edits leave the pending view and subsequent commands still execute',async()=>{
 let pending:Intent[]=[];let failed=0;let calls=0;
 const dispatch=new ControlDispatch(async()=>{if(++calls===1)throw new Error('Offline');},i=>{pending=i;},()=>{failed++;});
 dispatch.enqueue('phone','patch',{generator:{frequency:100}});dispatch.enqueue('phone','output','dac');await tick();
 assert.equal(failed,1);assert.equal(calls,2);assert.deepEqual(pending,[]);
 assert.deepEqual(mergePatch({generator:{frequency:100,level:-20},sweep:{points:31}},{generator:{level:-10}}),{generator:{frequency:100,level:-10},sweep:{points:31}});
});
test('a slow cancelled start cannot reappear as starting after stop is confirmed',async()=>{
 const finish:Array<()=>void>=[];let pending:Intent[]=[];
 const dispatch=new ControlDispatch(()=>new Promise<void>(r=>finish.push(r)),i=>{pending=i;},()=>{});
 dispatch.enqueue('phone','start');dispatch.enqueue('phone','stop');
 assert.deepEqual(pending.map(i=>i.action),['stop']);
 finish[1]();await tick();assert.deepEqual(pending,[]);
 finish[0]();await tick();assert.deepEqual(pending,[]);
});
