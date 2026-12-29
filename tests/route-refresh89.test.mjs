import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:exterior-queue',plugins:[{name:'fixture',resolveId:id=>id==='virtual:exterior-queue'?id:null,load:id=>id==='virtual:exterior-queue'?['interior','occupants','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants,sampleRoute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
for(let side=0;side<4;side++)test('ordinary snapshot refresh preserves a delayed arrival cursor, side '+side,()=>{
 const n=4*4*3,b={slot:12,handle:12,kind:34,style:1,x:4,z:6,w:2,d:2,floors:3,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 const g=new Occupants(),list=Uint32Array.from([1,2].flatMap(id=>[id,11,0,12,1,0,150,0,2]));
 g.sync(b,list,0);
 for(let t=1;t<=40;t++)g.update(.1,t);
 const before=[...g.people.values()].map(p=>({position:[p.x,p.y,p.z],route:p.route,cursor:p.cursor,fraction:p.cursor.fraction}));
 assert.ok(before.some(p=>p.fraction>0));
 const fresh={...b},newLeaves=Interior.of(fresh).leaves(0,b.floors-1);
 g.sync(fresh,list,40,false);
 for(const [k,p] of [...g.people.values()].entries()){
  assert.equal(p.route,before[k].route,'same geometry must retain existing path');
  assert.equal(p.cursor,before[k].cursor);
  assert.equal(p.cursor.fraction,before[k].fraction);
  assert.deepEqual([p.x,p.y,p.z],before[k].position);
  let doors=0; for(let k=0;k<=1000;k++){const leaf=sampleRoute(p.route,k/1000).leaf;if(leaf){assert.ok(newLeaves.includes(leaf),'route must open current snapshot leaf');doors++;}}assert.ok(doors>0);
 }
});
