import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:cancelled-exit',plugins:[{name:'fixture',resolveId:id=>id==='virtual:cancelled-exit'?id:null,load:id=>id==='virtual:cancelled-exit'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
for(let side=0;side<4;side++)test('cancelled departure returns to room from actual position, orientation '+side,()=>{
 const n=16*3,b={slot:12,handle:12,kind:34,style:1,x:4,z:6,w:2,d:2,floors:3,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 const i=Interior.of(b),f=i.flats().findIndex(q=>q[0]===2)+1,g=new Occupants();
 const roster=(phase)=>{const a=Uint32Array.of(1,13,f,12,phase,0,phase?200:0,0,2);new Float32Array(a.buffer)[7]=1;return a;};
 g.sync(b,roster(0),0);
 const p=g.people.get(1),target=[p.x,p.y,p.z];
 g.sync(b,roster(2),0,false);
 for(let t=1;t<=90;t++)g.update(.1,t);
 const point=[p.x,p.y,p.z];assert.ok(Math.hypot(...point.map((v,k)=>v-target[k]))>1);
 g.sync(b,roster(0),90,false);
 assert.deepEqual([p.x,p.y,p.z],point);
 assert.ok(p.local,'cancelled exit must resume an actual indoor walk');
 let max=0;
 for(let t=91;t<=900;t++){
  if(t%15===0){const local=p.local;g.sync(b,roster(0),t,false);assert.equal(p.local,local,"unchanged roster must not restart return walk");}
  const old=[p.x,p.y,p.z];g.update(.1,t);
  max=Math.max(max,Math.hypot(p.x-old[0],p.y-old[1],p.z-old[2]));
  if(!p.local)break;
 }
 assert.ok(!p.local);assert.ok(Math.hypot(...[p.x,p.y,p.z].map((v,k)=>v-target[k]))<.05);
 assert.ok(max<.6);
});
