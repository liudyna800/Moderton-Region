import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundled=await rolldown({input:new URL('../web/src/controls.ts',import.meta.url).pathname});
const {output}=await bundled.generate({format:'esm'});
const {Controls}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(){
 const handlers=new Map(),doc=new Map(),win=new Map(),captured=new Set(),taps=[];
 globalThis.addEventListener=(name,handler)=>win.set(name,handler);
 globalThis.document={pointerLockElement:null,hidden:false,addEventListener:(name,handler)=>doc.set(name,handler)};
 const fire=(type,id,x=100,y=100)=>handlers.get(type)({type,pointerId:id,pointerType:'touch',button:0,clientX:x,clientY:y});
 const canvas={style:{},clientHeight:400,addEventListener:(name,handler)=>handlers.set(name,handler),
  setPointerCapture:id=>captured.add(id),hasPointerCapture:id=>captured.has(id),
  releasePointerCapture:id=>{captured.delete(id);fire('lostpointercapture',id)},
  getBoundingClientRect:()=>({left:0,top:0,width:400,height:400})};
 const camera={mode:'pixel',height:200,pixelStep:[1,1],x:200,z:200,zoom:200,update(){}};
 const controls=new Controls({canvas,camera,sound:{unlock(){}},renderer:{size:128,ground:()=>0},pick:()=>null});
 controls.onTap=(u,v)=>taps.push([u,v]);
 return {fire,captured,controls,taps,camera,doc,win};
}

test('opening a menu or changing camera releases every held canvas contact',()=>{
 const {fire,captured,controls,taps,camera}=fixture();
 fire('pointerdown',1,100,100);fire('pointerdown',2,200,100);
 assert.deepEqual([...captured],[1,2]);controls.reset();
 assert.equal(captured.size,0);
 const x=camera.x;
 fire('pointermove',1,160,100);fire('pointerup',1,160,100);
 fire('lostpointercapture',2,200,100);fire('pointerup',2,200,100);
 assert.equal(camera.x,x);assert.deepEqual(taps,[]);
 fire('pointerdown',3,100,100);fire('pointerup',3,100,100);
 assert.deepEqual(taps,[[.25,.25]]);
});

test('focus loss releases a canvas contact before it can trap the next UI interaction',()=>{
 const {fire,captured,controls,taps,doc,win}=fixture();
 fire('pointerdown',1);win.get('blur')();assert.equal(captured.size,0);
 fire('pointerdown',2);document.hidden=true;doc.get('visibilitychange')();assert.equal(captured.size,0);
 fire('pointerup',2);assert.deepEqual(taps,[]);
 controls.reset();assert.equal(captured.size,0);
});
