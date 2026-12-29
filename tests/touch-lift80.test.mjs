import assert from 'node:assert/strict';
import test from 'node:test';
import {bindLift} from '../web/src/touch-controls.ts';
function fixture(){
 const buttons=[1,-1].map(()=>({setPointerCapture(){}}));
 let lift=0;
 bindLift(buttons[0],buttons[1],v=>lift=v);
 const fire=(button,event,pointerId)=>buttons[button]['on'+event]({pointerId});
 return {fire,lift:()=>lift};
}
test('a second contact cannot stop an already held ascent',()=>{
 const f=fixture();
 f.fire(0,'pointerdown',11);assert.equal(f.lift(),1);
 f.fire(1,'pointerdown',12);assert.equal(f.lift(),1);
 f.fire(1,'pointerup',12);assert.equal(f.lift(),1);
 f.fire(0,'pointerup',11);assert.equal(f.lift(),0);
});
test('stale capture-loss cannot stop a new descent',()=>{
 const f=fixture();
 f.fire(0,'pointerdown',11);f.fire(0,'pointerup',11);
 f.fire(1,'pointerdown',12);assert.equal(f.lift(),-1);
 f.fire(0,'lostpointercapture',11);assert.equal(f.lift(),-1);
 f.fire(0,'lostpointercapture',12);assert.equal(f.lift(),-1);
 f.fire(1,'pointercancel',12);assert.equal(f.lift(),0);
});
