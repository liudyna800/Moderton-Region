import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundled=await rolldown({input:root.pathname+'camera.ts'});const {output}=await bundled.generate({format:'esm'});
const {Camera}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const ground=()=>0;
test('switching between pixel and orbit views preserves zoom over repeated round trips',()=>{
 for(const initial of [45,60,70,260,900,1500]){
  const c=new Camera();c.zoom=initial;
  for(let k=0;k<20;k++){c.switchTo('pixel',ground);c.switchTo('iso',ground);assert.equal(c.zoom,initial);}
 }
});
test('zooming in pixel view transfers changed scale, including through free camera',()=>{
 const c=new Camera();c.zoom=300;
 c.switchTo('pixel',ground);assert.equal(c.zoom,180);
 c.zoom=360;c.switchTo('free',ground);assert.equal(c.zoom,600);
 c.switchTo('pixel',ground);assert.equal(c.zoom,360);
 c.switchTo('iso',ground);assert.equal(c.zoom,600);
});
test('switching to free view before the next render respects the newest orbit orientation',()=>{
 const c=new Camera();c.x=150;c.z=200;c.zoom=160;
 c.yaw=0;c.pitch=.8;c.update(ground);
 // The drag changes the orientation between animation frames.
 c.yaw=1.2;c.pitch=.65;
 const expected=[-Math.sin(c.yaw)*Math.cos(c.pitch),-Math.sin(c.pitch),-Math.cos(c.yaw)*Math.cos(c.pitch)];
 c.switchTo('free',ground);
 const expectedEye=[150-160*expected[0],-160*expected[1],200-160*expected[2]];
 for(let k=0;k<3;k++)assert.ok(Math.abs(c.eye[k]-expectedEye[k])<1e-9,`eye axis ${k}: ${c.eye[k]} vs ${expectedEye[k]}`);
 assert.ok(Math.abs(c.lookPitch+.65)<1e-9);
});
test('returning from free view before a render uses the most recent look angle',()=>{
 const c=new Camera();c.switchTo('free',ground);
 c.eye=[500,100,600];c.lookYaw=0;c.lookPitch=-.3;c.update(ground);
 c.lookYaw=Math.PI/2;c.lookPitch=-.5;
 const dx=Math.sin(c.lookYaw)*Math.cos(c.lookPitch),dz=Math.cos(c.lookYaw)*Math.cos(c.lookPitch);
 c.switchTo('iso',ground);
 assert.ok(Math.abs(c.x-(500+dx*60))<1e-9);
 assert.ok(Math.abs(c.z-(600+dz*60))<1e-9);
});
test('viewing the free camera without flying keeps the map landmark on return',()=>{
 for(const from of ['iso','pixel']){
  for(const zoom of [45,260,900,1500]){
   const c=new Camera();const terrain=(x,z)=>.1*x+.04*z;c.x=430;c.z=570;c.zoom=zoom;
   c.switchTo(from,terrain);const mapZoom=c.zoom;
   for(let i=0;i<3;i++){
    c.update(terrain);c.switchTo('free',terrain);c.update(terrain);
    c.switchTo(from,terrain);c.update(terrain);
    assert.deepEqual([c.x,c.z,c.zoom],[430,570,mapZoom]);
   }
  }
 }
});
test('a real translation or rotation in free view still chooses the new neighbourhood',()=>{
 for(const movement of ['translate','turn']){
  const c=new Camera();c.x=230;c.z=315;c.switchTo('free',ground);c.update(ground);
  if(movement==='translate')c.eye[0]+=75;else c.lookYaw+=.8;
  const d=c.lookDirection(),x=c.eye[0]+60*d[0],z=c.eye[2]+60*d[2];
  c.switchTo('pixel',ground);
  assert.ok(Math.abs(c.x-x)<1e-8&&Math.abs(c.z-z)<1e-8);
 }
});
