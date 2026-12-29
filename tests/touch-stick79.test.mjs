import assert from 'node:assert/strict';
import test from 'node:test';
import {bindStick} from '../web/src/touch-controls.ts';
function fixture(){
  const captured=new Set(), updates=[];
  const pad={setPointerCapture:id=>captured.add(id),hasPointerCapture:id=>captured.has(id),getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
  bindStick(pad,(x,y)=>updates.push([x,y]));
  const fire=(type,id,x=50,y=50)=>{
    if(type==='pointerup'||type==='pointercancel'||type==='lostpointercapture')captured.delete(id);
    pad['on'+type]({pointerId:id,clientX:x,clientY:y});
  };
  return {fire,updates};
}
test('the movement stick belongs to its first contact until release',()=>{
  const {fire,updates}=fixture();
  fire('pointerdown',1,50,0);
  assert.deepEqual(updates.at(-1),[0,-1]);
  fire('pointerdown',2,50,100);
  fire('pointermove',2,0,50);
  fire('pointerup',2);
  fire('lostpointercapture',2);
  assert.deepEqual(updates,[[0,-1]],'a second contact must not redirect or release the stick');
  fire('pointermove',1,100,50);
  assert.deepEqual(updates.at(-1),[1,0]);
  fire('pointerup',1);
  assert.deepEqual(updates.at(-1),[0,0]);
});
test('late capture loss from an old stick contact must not stop a new one',()=>{
  const {fire,updates}=fixture();
  fire('pointerdown',1,100,50);
  fire('pointerup',1);
  fire('pointerdown',2,50,100);
  fire('lostpointercapture',1);
  assert.deepEqual(updates.at(-1),[0,1]);
  fire('pointercancel',2);
  assert.deepEqual(updates.at(-1),[0,0]);
});

test('a held joystick hidden by a camera or menu change cannot create non-finite movement',()=>{
 const captured=new Set(),updates=[];
 let visible=true;
 const pad={setPointerCapture:id=>captured.add(id),releasePointerCapture:id=>captured.delete(id),hasPointerCapture:id=>captured.has(id),getBoundingClientRect:()=>({left:0,top:0,width:visible?100:0,height:visible?100:0})};
 bindStick(pad,(x,y)=>updates.push([x,y]));
 const fire=(type,id,x=50,y=50)=>pad['on'+type]({pointerId:id,clientX:x,clientY:y});
 fire('pointerdown',1,100,50);
 assert.deepEqual(updates.at(-1),[1,0]);
 visible=false;
 fire('pointermove',1,90,50);
 assert.deepEqual(updates.at(-1),[0,0]);
 assert.equal(captured.has(1),false);
 visible=true;
 fire('pointerdown',2,0,50);
 assert.deepEqual(updates.at(-1),[-1,0],'a new touch can steer after the previous hidden gesture is cancelled');
 fire('lostpointercapture',1);
 assert.deepEqual(updates.at(-1),[-1,0]);
});
