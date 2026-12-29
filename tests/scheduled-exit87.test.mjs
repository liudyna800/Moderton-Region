import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:indoor-traffic',plugins:[{name:'indoor-test',resolveId(id){if(id==='virtual:indoor-traffic')return id;},load(id){if(id==='virtual:indoor-traffic')return ['occupants','interior','indoor-traffic','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Occupants,Interior,IndoorTraffic,sampleRoute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style,w,d,floors){const n=w*d*4*floors;return {slot:12,handle:12,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}


for(let side=0;side<4;side++)test('scheduled departure from exterior queue reaches handoff, side '+side,()=>{
 const b={...building(1,2,2,3),side},i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(100,11,0,b.slot+1,1,0,150,0,2),0);
 const p=g.people.get(100),spot=p.spot;
 const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side],entrance=g.entrance()[0];
 const queued=[entrance[0]+dx*1.14,entrance[1],entrance[2]+dz*1.14];
 // Already-visible visitor has not entered yet when the core schedules
 // their ordinary departure. Preserve the exterior position while waiting.
 Object.assign(p,{x:queued[0],y:queued[1],z:queued[2],journey:{phase:0,start:0,end:0,from:0,floor:2},local:{route:[queued,...p.route],start:0,end:300},path:[[spot.x,spot.y,spot.z]]});
 const exit=Uint32Array.of(100,11,0,b.slot+1,2,30,100,0x3f800000,0);
 g.sync(b,exit,10);
 assert.ok(p.routeBlocked);
 for(let t=11;t<30;t++){g.update(.1,t);assert.deepEqual([p.x,p.y,p.z],queued);}
 g.sync(b,exit,30);
 assert.deepEqual([p.x,p.y,p.z],queued);
 assert.deepEqual(p.route[0],entrance,'walk to the actual doorway handoff');
 assert.deepEqual(p.route.at(-1),queued);
 let maxStep=0;
 for(let t=31;t<=100;t++){
  const before=[p.x,p.y,p.z];g.update(.1,t);
  maxStep=Math.max(maxStep,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
  assert.equal(p.y,b.y);assert.equal(i.cellAt(p.x,p.z),-1);
 }
 assert.ok(maxStep<.25);
 assert.ok(Math.hypot(p.x-entrance[0],p.z-entrance[2])<.05);
});
