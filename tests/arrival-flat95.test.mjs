import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:arrival-flat',plugins:[{name:'fixture',resolveId:id=>id==='virtual:arrival-flat'?id:null,load:id=>id==='virtual:arrival-flat'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
for(let side=0;side<4;side++)test('active arrival follows reassigned apartment, orientation '+side,()=>{
 const floors=5,n=16*floors,b={slot:12,handle:12,kind:34,style:1,x:4,z:6,w:2,d:2,floors,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 const i=Interior.of(b),g=new Occupants();
 const roster=(flat,floor)=>Uint32Array.of(101,13,flat,12,1,0,600,0,floor);
 g.sync(b,roster(1,0),0);
 const p=g.people.get(101);
 for(let t=1;t<=20;t++)g.update(.1,t);
 const before=[p.x,p.y,p.z],flat=i.flatUnit(10,2);
 assert.ok(flat);g.sync(b,roster(10,2),20,false);
 assert.deepEqual([p.x,p.y,p.z],before);
 assert.equal(p.spot.floor,2,'active arrival must no longer walk toward the old apartment');
 assert.equal(i.room(p.spot.cell,2).unit,flat[1]);
 let max=0;
 for(let t=21;t<=900;t++){
   const old=[p.x,p.y,p.z];if(t%15===0)g.sync(b,roster(10,2),t,false);
   g.update(.1,t);max=Math.max(max,Math.hypot(...old.map((v,k)=>v-[p.x,p.y,p.z][k])));
 }
 assert.ok(Math.abs(p.y-b.y-6)<.1);assert.equal(i.room(i.cellAt(p.x,p.z),2).unit,flat[1]);
 assert.ok(max<.6);
});
