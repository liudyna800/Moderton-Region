import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:exterior-queue',plugins:[{name:'fixture',resolveId:id=>id==='virtual:exterior-queue'?id:null,load:id=>id==='virtual:exterior-queue'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(side){
 const n=4;return {slot:12,handle:12,kind:0,style:0,x:4,z:6,w:1,d:1,floors:1,side,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function roster(ids){return Uint32Array.from(ids.flatMap(id=>[id,0,0,12,0,0,0,0,0]));}
for(let side=0;side<4;side++)test('waiting people remain visible outside a closed building, side '+side,()=>{
 const b=building(side),i=Interior.of(b),g=new Occupants();
 g.sync(b,roster(Array.from({length:80},(_,k)=>k+1)),0);
 const outsiders=[...g.people].filter(([,p])=>!p.unplaced&&i.cellAt(p.x,p.z)<0);
 assert.ok(outsiders.length>0,'the room is full, with residents physically waiting outdoors');
 const expected=outsiders.map(([id])=>id);
 const positions=outsiders.map(([,p])=>[p.x,p.y,p.z]);
 g.update(.1,1,false);
 const ids=Array.from({length:g.count},(_,k)=>g.words[k*7+4]);
 assert.deepEqual(ids,expected,'close the interior, keep every visible waiting resident');
 assert.deepEqual(outsiders.map(([,p])=>[p.x,p.y,p.z]),positions,'visibility must not move the queue');
 g.update(.1,2,true);
 assert.ok(g.count>expected.length,'interior occupants reappear when the room opens');
});
