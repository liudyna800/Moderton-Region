import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';

const bundled=await rolldown({input:new URL('../web/src/controls.ts',import.meta.url).pathname});
const {output}=await bundled.generate({format:'esm'});
const {Controls}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(){
 const handlers=new Map();
 globalThis.addEventListener=()=>{};
 globalThis.document={pointerLockElement:null,addEventListener(){}};
 const canvas={style:{},clientHeight:400,addEventListener:(event,handler)=>handlers.set(event,handler),setPointerCapture(){},getBoundingClientRect:()=>({left:0,top:0,width:400,height:400})};
 const camera={mode:'pixel',height:200,pixelStep:[1,1],x:200,z:200,zoom:200,update(){}};
 const engine={canvas,camera,sound:{unlock(){}},renderer:{size:128,ground:()=>0},pick:()=>null};
 const controls=new Controls(engine), brush=[],taps=[];
 controls.brush=(u,v)=>brush.push([u,v]);controls.onTap=(u,v)=>taps.push([u,v]);
 return {controls,camera,brush,taps,fire:(type,id,x,y)=>handlers.get(type)({type,pointerId:id,pointerType:'touch',button:0,clientX:x,clientY:y})};
}
test('a pinch on an active terrain brush stays a camera gesture until all fingers lift',()=>{
 const {fire,brush,taps,camera}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,250,250);
 fire('pointermove',2,260,260);
 fire('pointermove',2,270,270);
 fire('pointerup',2,270,270);
 const x=camera.x;
 fire('pointermove',1,130,100);
 fire('pointerup',1,130,100);
 assert.equal(brush.length,0,'no unintended terrain stroke from the remaining pinch finger');
 assert.equal(taps.length,0);
 assert.notEqual(camera.x,x,'remaining finger can pan the map');
 fire('pointerdown',3,100,100);
 fire('pointermove',3,110,100);
 fire('pointerup',3,110,100);
 assert.equal(brush.length,1,'new single finger paints as usual');
});
test('a cancelled pinch likewise cannot start a stroke with the surviving finger',()=>{
 const {fire,brush,controls}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,250,250);
 fire('pointercancel',2,250,250);
 fire('pointermove',1,130,100);
 assert.equal(brush.length,0);
 controls.reset();
 fire('pointerdown',3,100,100);
 fire('pointermove',3,110,100);
 assert.equal(brush.length,1);
});
