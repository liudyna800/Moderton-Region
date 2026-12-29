import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:arrival-flat',plugins:[{name:'fixture',resolveId:id=>id==='virtual:arrival-flat'?id:null,load:id=>id==='virtual:arrival-flat'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

for(let side=0;side<4;side++)test('active arrival routes to updated household activity, orientation '+side,()=>{
 const floors=5,n=16*floors,b={slot:12,handle:12,kind:34,style:1,x:4,z:6,w:2,d:2,floors,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 const i=Interior.of(b),g=new Occupants();
 const roster=(act,phase=1)=>Uint32Array.of(101,act,1,12,phase,0,600,0,0);
 g.sync(b,roster(0),0);
 const p=g.people.get(101);
 assert.notEqual(p.spot.use,'sleep');
 for(let t=1;t<=20;t++)g.update(.1,t);
 const before=[p.x,p.y,p.z];
 g.sync(b,roster(1),20,false);
 assert.deepEqual([p.x,p.y,p.z],before);
 assert.equal(p.spot.use,'sleep','updated sleep task requires a bed, not obsolete home anchor');
 let max=0;
 for(let t=21;t<=900;t++){
   const old=[p.x,p.y,p.z];if(t%15===0)g.sync(b,roster(1,t>=600?0:1),t,false);
   g.update(.1,t);max=Math.max(max,Math.hypot(...old.map((v,k)=>v-[p.x,p.y,p.z][k])));
 }
 assert.ok(Math.hypot(p.x-p.spot.x,p.y-p.spot.y,p.z-p.spot.z)<.1);
 assert.equal(p.spot.use,'sleep');assert.ok(max<.6);
});
