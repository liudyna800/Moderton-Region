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
