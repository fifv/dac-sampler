import test from 'node:test';
import assert from 'node:assert/strict';
import { sliderKeyValue, sliderPosition, sliderValue } from './sliderMath';

test('logarithmic sliders map equal distances to equal frequency ratios', () => {
  assert.ok(Math.abs(sliderPosition(200,20,20000,'log')-1/3)<1e-12);
  assert.ok(Math.abs(sliderPosition(2000,20,20000,'log')-2/3)<1e-12);
  assert.equal(sliderValue(1/3,20,20000,'log',.001),200);
  assert.equal(sliderValue(2/3,20,20000,'log',.001),2000);
  assert.equal(sliderValue(-1,20,20000,'log',1),20);
  assert.equal(sliderValue(2,20,20000,'log',1),20000);
});
test('linear sliders preserve negative levels and fractional steps', () => {
  assert.equal(sliderValue(.5,-90,0,'linear',.1),-45);
  assert.equal(sliderValue(.731,-90,0,'linear',.1),-24.2);
  assert.equal(sliderPosition(-45,-90,0,'linear'),.5);
});
test('keyboard controls have fine/coarse adjustments, bounds and no unrelated shortcuts', () => {
  const key=(k:string,v=1000,shift=false,alt=false)=>sliderKeyValue(k,v,20,20000,100,1,shift,alt);
  assert.equal(key('ArrowRight'),1100);
  assert.equal(key('ArrowLeft',1000,true),999);
  assert.equal(key('ArrowUp',1000,false,true),1500);
  assert.equal(key('PageDown'),20);
  assert.equal(key('Home'),20); assert.equal(key('End'),20000);
  assert.equal(key('Escape'),null);
  assert.equal(sliderKeyValue('ArrowUp',-24,-90,0,1,.1,true,false),-23.9);
});
