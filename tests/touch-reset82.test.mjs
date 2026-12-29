import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
import {bindStick,bindLift} from '../web/src/touch-controls.ts';
const b=await rolldown({input:new URL('../web/src/controls.ts',import.meta.url).pathname});
const {output}=await b.generate({format:'esm'});
const {Controls}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(){
 const events=new Map();
 globalThis.addEventListener=(event,fn)=>events.set(event,fn);
 globalThis.document={pointerLockElement:null,hidden:false,addEventListener:(event,fn)=>events.set(event,fn)};
 const element=()=>{
  const captured=new Set();
  const el={style:{},addEventListener(){},setPointerCapture:id=>captured.add(id),hasPointerCapture:id=>captured.has(id),
    releasePointerCapture:id=>{captured.delete(id);el.onlostpointercapture?.({pointerId:id});},
    getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
  return el;
 };
 const controls=new Controls({canvas:element()});
 const pad=element(),rise=element(),sink=element();
 const cancelStick=bindStick(pad,(x,y)=>Object.assign(controls.stick,{x,y}));
 const cancelLift=bindLift(rise,sink,v=>controls.lift=v);
 // Wiring used by game.ts; reset is also invoked by blur and visibility changes.
 controls.onReset=()=>{cancelStick();cancelLift();};
 const fire=(el,type,id,x=50,y=50)=>el['on'+type]({pointerId:id,clientX:x,clientY:y});
 return {controls,pad,rise,sink,fire,events};
}

test('a reset cancels both held mobile controls even when a contact is still moving',()=>{
 const {controls,pad,rise,sink,fire}=fixture();
 fire(pad,'pointerdown',101,100,50);fire(rise,'pointerdown',102);
 assert.deepEqual(controls.stick,{x:1,y:0});assert.equal(controls.lift,1);
 controls.reset();
 assert.deepEqual(controls.stick,{x:0,y:0});assert.equal(controls.lift,0);
 // Captured movement delivered after a camera change cannot resurrect input.
 fire(pad,'pointermove',101,0,50);
 assert.deepEqual(controls.stick,{x:0,y:0});
 assert.equal(pad.hasPointerCapture(101),false);
 assert.equal(rise.hasPointerCapture(102),false);
 fire(pad,'pointerdown',103,50,100);fire(sink,'pointerdown',104);
 assert.deepEqual(controls.stick,{x:0,y:1});assert.equal(controls.lift,-1);
 // Late capture loss from the old gesture must not cancel its replacement.
 fire(pad,'lostpointercapture',101);fire(rise,'lostpointercapture',102);
 assert.deepEqual(controls.stick,{x:0,y:1});assert.equal(controls.lift,-1);
});

test('window blur and a hidden tab release both held mobile captures',()=>{
 const {controls,pad,rise,sink,fire,events}=fixture();
 fire(pad,'pointerdown',1,100,50);fire(rise,'pointerdown',2);
 events.get('blur')();
 assert.equal(pad.hasPointerCapture(1),false);
 assert.equal(rise.hasPointerCapture(2),false);
 fire(pad,'pointerdown',3,0,50);fire(sink,'pointerdown',4);
 assert.deepEqual(controls.stick,{x:-1,y:0});assert.equal(controls.lift,-1);
 document.hidden=true;events.get('visibilitychange')();
 assert.equal(pad.hasPointerCapture(3),false);
 assert.equal(sink.hasPointerCapture(4),false);
 assert.deepEqual(controls.stick,{x:0,y:0});assert.equal(controls.lift,0);
});
