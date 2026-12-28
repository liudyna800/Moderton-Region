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
