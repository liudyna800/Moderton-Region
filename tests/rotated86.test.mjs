import {rolldown}from'rolldown';
const root=new URL('../web/src/',import.meta.url);const bundle=await rolldown({input:'virtual:diag63',plugins:[{name:'diag63',resolveId:id=>id==='virtual:diag63'?id:null,load:id=>id==='virtual:diag63'?['occupants','interior','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});const{output}=await bundle.generate({format:'esm'});const{Occupants,Interior,routeLength}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const floors=9,n=72,b={slot:12,handle:12,kind:35,style:1,x:4,z:6,w:2,d:2,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(16*floors).fill(1),glass:new Uint8Array(16*floors),scars:new Uint8Array(16*floors)};

import assert from 'node:assert/strict';import test from 'node:test';
for(let side=0;side<4;side++)test('72 arrivals side '+side,()=>{const b1={...b,side};const i=Interior.of(b1),flats=i.flats();
 const g=new Occupants();let maxJump=0,overlap=0,finished=0;let old=new Map();
 for(let t=0;t<=3200;t++){
  const joined=Math.min(n,1+Math.floor(t/5)),list=new Uint32Array(joined*9),v=new Float32Array(list.buffer);
  for(let k=0;k<joined;k++){const start=k*5,flat=k%flats.length,floor=flats[flat][0],end=start+22+32+floor*48;
   const phase=t<end?1:0;list.set([100+k,13,flat+1,13,phase,phase?start:0,phase?end:0,0,floor],k*9);v[k*9+7]=phase?0:1;}
  if(t%5===0)g.sync(b1,list,t,false);
  g.update(.1,t);const people=[...g.people].filter(([,p])=>!p.unplaced);
  for(let j=0;j<people.length;j++){const[id,p]=people[j],a=old.get(id);if(a)maxJump=Math.max(maxJump,Math.hypot(p.x-a[0],p.y-a[1],p.z-a[2]));for(let k=0;k<j;k++){const q=people[k][1];if(Math.abs(p.y-q.y)<1.2&&Math.hypot(p.x-q.x,p.z-q.z)<.489)overlap++;}}
  old=new Map(people.map(([id,p])=>[id,[p.x,p.y,p.z]]));
  if(joined===n&&people.length===n&&people.every(([,p])=>!p.local&&!p.journey.phase)){finished=t;break;}
 }
 assert.equal(g.people.size,n);assert.ok([...g.people.values()].every(p=>!p.local&&!p.journey.phase&&!p.routeBlocked&&!p.unplaced));assert.ok([...g.people.values()].every(p=>p.act===13));assert.equal(overlap,0);assert.ok(maxJump<1.1);
 console.log({side,n,finished,overlap,maxJump});
});
