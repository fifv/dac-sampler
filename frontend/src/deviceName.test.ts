import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultDeviceName,playbackDeviceLabel,orderedPlaybackDevices} from './deviceName';
test('device labels distinguish browsers and platforms without affecting audio routing',()=>{
 assert.equal(defaultDeviceName('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130'),'Edge · Windows');
 assert.equal(defaultDeviceName('Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537'),'Chrome · Android');
 assert.equal(defaultDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18) AppleWebKit/600 Version/18 Mobile Safari/604'),'Safari · iPhone');
 assert.equal(defaultDeviceName('unknown'),'Browser · device');
 assert.notEqual(playbackDeviceLabel({name:'Chrome · Windows',id:'tab-abcd'}),playbackDeviceLabel({name:'Chrome · Windows',id:'tab-efgh'}));
});
test('device order is self, online, offline with deterministic ties across snapshots',()=>{
 const devices=[
  {id:'offline-a',name:'Android',online:false},
  {id:'online-b',name:'Chrome',online:true},
  {id:'self',name:'Z browser',online:false},
  {id:'online-a',name:'Chrome',online:true},
  {id:'offline-b',name:'Windows',online:false},
 ];
 const expected=['self','online-a','online-b','offline-a','offline-b'];
 for(let i=0;i<devices.length;i++){
  const snapshot=[...devices.slice(i),...devices.slice(0,i)];
  assert.deepEqual(orderedPlaybackDevices(snapshot,'self').map(d=>d.id),expected);
  assert.deepEqual(snapshot,[...devices.slice(i),...devices.slice(0,i)],'input is not mutated');
 }
});
