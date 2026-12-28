import test from 'node:test';
import assert from 'node:assert/strict';
import { rolldown } from 'rolldown';
const b=await rolldown({input:new URL('../web/src/daylight.ts',import.meta.url).pathname});
const {output}=await b.generate({format:'esm'});
const {daylight}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const mag=v=>Math.hypot(...v);
test('solar and lunar positions are opposite, continuous and 24-hour periodic',()=>{
 for(let t=0;t<24;t+=.05){
   const a=daylight(t),b=daylight(t+.001),next=daylight(t+24);
   assert.ok(Math.abs(mag(a.solar)-1)<1e-10);
   assert.ok(Math.abs(mag(a.lunar)-1)<1e-10);
   assert.ok(a.solar.every((x,i)=>x===-a.lunar[i]));
   assert.ok(mag(a.solar.map((x,i)=>x-b.solar[i]))<.001);
   assert.ok(mag(a.solar.map((x,i)=>x-next.solar[i]))<1e-10);
   for(const name of ['col','solarCol','sky','ground','fog']){
     assert.ok(a[name].every(x=>Number.isFinite(x)&&x>=0));
     assert.ok(mag(a[name].map((x,i)=>x-b[name][i]))<.01);
   }
 }
});
test('day and night are lit by the correct bodies, direct light fades through twilight',()=>{
 const noon=daylight(12),midnight=daylight(0);
 assert.ok(noon.solar[1]>.9&&noon.lunar[1]<-.9&&noon.dir===noon.solar);
 assert.ok(midnight.lunar[1]>.9&&midnight.solar[1]<-.9&&midnight.dir===midnight.lunar);
 assert.equal(noon.night,0);assert.equal(midnight.night,1);
 assert.ok(mag(noon.col)>1.5&&mag(midnight.col)<.5);
 assert.ok(mag(noon.sky)>mag(midnight.sky)*5);
 for(const h of [6,18]){
  const at=daylight(h);
  assert.ok(mag(at.col)<.001);
  for(const d of [-.001,.001])assert.ok(mag(daylight(h+d).col)<.001);
 }
});
