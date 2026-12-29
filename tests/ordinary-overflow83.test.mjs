import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:reassignment',plugins:[{name:'fixture',resolveId:id=>id==='virtual:reassignment'?id:null,load:id=>id==='virtual:reassignment'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(side){
 const n=4;return {slot:12,handle:12,kind:0,style:0,x:4,z:6,w:1,d:1,floors:1,side,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function roster(ids){return Uint32Array.from(ids.flatMap(id=>[id,0,0,12,0,0,0,0,0]));}
for(let side=0;side<4;side++)test('ordinary occupied cottage retries a waiting resident when space becomes available, side '+side,()=>{
 const b=building(side),i=Interior.of(b),g=new Occupants();
 g.sync(b,roster(Array.from({length:80},(_,k)=>k+1)),0);
 const waiting=[...g.people].find(([,p])=>i.cellAt(p.x,p.z)<0);
 assert.ok(waiting,'fixture must exceed capacity');
 const [id,p]=waiting,old=[p.x,p.y,p.z];
 g.sync(b,roster([id]),12);
 assert.deepEqual([p.x,p.y,p.z],old,'existing body must not jump into available room');
 assert.ok(p.local&&p.path.length,'freed indoor space starts a real walk');
 for(let t=13;t<3000&&p.local;t++){
  const start=[p.x,p.y,p.z];g.update(.1,t);
  assert.ok(Math.hypot(p.x-start[0],p.y-start[1],p.z-start[2])<.42,'no teleport');
 }
 assert.ok(!p.local&&i.cellAt(p.x,p.z)>=0,'resident finishes inside');
});
