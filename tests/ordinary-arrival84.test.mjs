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
function mixed(ids,arrival){
 return Uint32Array.from([...ids.flatMap(id=>[id,0,0,12,0,0,0,0,0]),arrival,0,0,12,1,0,1000,0,0]);
}
for(let side=0;side<4;side++)test('an active ordinary arrival retries its room when space frees, side '+side,()=>{
 const b=building(side),i=Interior.of(b),g=new Occupants();
 const ids=Array.from({length:80},(_,k)=>k+1),id=101;
 g.sync(b,mixed(ids,id),0);
 const p=g.people.get(id),old=[p.x,p.y,p.z];
 assert.ok(i.cellAt(p.spot.x,p.spot.z)<0,'fixture must force arriving resident to wait outside');
 g.sync(b,mixed([],id),12,false);
 assert.deepEqual([p.x,p.y,p.z],old,'no teleport on reassignment');
 assert.ok(i.cellAt(p.spot.x,p.spot.z)>=0,'the target must now be a real indoor spot');
 assert.ok(p.recovery&&p.route.length,'an active arrival has a real route into the room');
 for(let t=13;t<1000;t++){
   const before=[p.x,p.y,p.z];g.update(.1,t);
   assert.ok(Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2])<.42,'no teleport');
 }
 assert.ok(i.cellAt(p.x,p.z)>=0,'resident finishes inside');
});
