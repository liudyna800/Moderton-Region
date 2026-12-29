import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:crowd-index',plugins:[{name:'crowd-index',resolveId:id=>id==='virtual:crowd-index'?id:null,load:id=>id==='virtual:crowd-index'?'export * from '+JSON.stringify(new URL('crowd.ts',base).pathname):null}]});
const {output}=await bundle.generate({format:'esm'});
const {SpotReservations}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

// Original 0.0.76 implementation as exact reference.
class OldReservations{
 cells=new Map();byId=new Map();
 bin(x){return Math.floor(x/.62);}
 key(floor,x,z){return floor+':'+x+':'+z;}
 clear(){this.cells.clear();this.byId.clear();}
 release(id){
  const s=this.byId.get(id);if(!s)return;
  const key=this.key(s.floor,this.bin(s.x),this.bin(s.z)),g=this.cells.get(key);
  g?.delete(id);if(!g?.size)this.cells.delete(key);this.byId.delete(id);
 }
 reserve(id,s){
  this.release(id);const key=this.key(s.floor,this.bin(s.x),this.bin(s.z));
  let g=this.cells.get(key);if(!g)this.cells.set(key,g=new Map());g.set(id,s);this.byId.set(id,s);
 }
 free(s,id){
  const x=this.bin(s.x),z=this.bin(s.z);
  for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++)for(const [other,p] of this.cells.get(this.key(s.floor,x+dx,z+dz))??[]){
   if(other===id)continue;
   const gap=s.seated&&p.seated?.41:.50;
   if((s.x-p.x)**2+(s.z-p.z)**2<gap*gap)return false;
  }
  return true;
 }
}
const spot=(x,z,floor,seated=false)=>({x,z,y:floor*3,floor,cell:0,seated,heading:0,use:'stand'});
test('candidate lookup creates no compound string keys; released floors and rows do not accumulate',()=>{
 const r=new SpotReservations();
 const oldGet=Map.prototype.get;let strings=0;
 Map.prototype.get=function(k){if(typeof k==='string')strings++;return oldGet.call(this,k);};
 try{
  for(let i=0;i<128;i++)r.reserve(i,spot(i*.65,-i*.12,i%8));
  for(let i=0;i<128;i++){
   assert.equal(r.free(spot(i*.65,-i*.12,i%8),i),true);
   assert.equal(r.free(spot(i*.65,-i*.12,i%8),i+1000),false);
   r.reserve(i,spot(i*3,0,20+i,true));
  }
  for(let i=0;i<128;i++)r.release(i);
 }finally{Map.prototype.get=oldGet;}
 assert.equal(strings,0);
 assert.equal(r.floors.size,0);
});
test('numeric bins preserve exact decisions for cross-bin edges, seating, levels, repeated ids and migration',()=>{
 const a=new OldReservations(),b=new SpotReservations();let checks=0;
 let seed=7734;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
 for(let i=0;i<10000;i++){
  const id=Math.floor(random()*500),s=spot(Math.floor(random()*35)*.62+(i%2?.001:-.001),Math.floor(random()*28)*.62-10,i%8-2,i%3===0);
  if(i%29===0){a.clear();b.clear();}
  else if(i%5===0){a.release(id);b.release(id);}
  else if(i%3===0){a.reserve(id,s);b.reserve(id,s);}
  for(const query of [s,spot(s.x+.409,s.z,s.floor,true),spot(s.x-.5,s.z,s.floor)]) {
   assert.equal(b.free(query,id),a.free(query,id));checks++;
  }
 }
 // Standard coordinates near origin (including signed zero and negative bins).
 for(const x of [-.62,-.001,-0,0,.001,.62,1.24]){
  const s=spot(x,-.001,1,true);a.reserve(991,s);b.reserve(991,s);
  for(const d of [-.5,-.41,-.409,0,.409,.41,.5]){
   assert.equal(b.free(spot(x+d,-.001,1,true),992),a.free(spot(x+d,-.001,1,true),992));checks++;
  }
 }
 console.log({exactChecks:checks});
});
if(process.env.CROWD_INDEX_BENCH==='1')test('CPU benchmark: dense apartment and spread multi-storey civilian spot candidates',()=>{
 for(const density of ['dense','spread','small']){
  const count=density==='dense'?180:density==='spread'?700:8,side=density==='dense'?7:density==='spread'?40:8,floors=density==='small'?1:8;
  const spots=Array.from({length:count},(_,i)=>spot((i%side)*.62,Math.floor(i/side)%side*.62,i%floors,i%3===0));
  const candidates=Array.from({length:Math.max(20,count*12)},(_,i)=>spot(Math.sin(i*1.93)*side*.41+side*.27,Math.cos(i*.73)*side*.41+side*.31,i%(floors+1),i%3===0));
  function run(C){
   const a=new C();for(let i=0;i<count;i++)a.reserve(i,spots[i]);let sum=0;
   for(let j=0;j<15;j++){
    for(let i=0;i<candidates.length;i++)sum+=+a.free(candidates[i],i%count);
    for(let i=0;i<count;i+=4){a.release(i);a.reserve(i,spots[(i+j)%count]);}
   }
   return sum;
  }
  const expected=run(OldReservations);
  for(let i=0;i<10;i++){assert.equal(run(OldReservations),expected);assert.equal(run(SpotReservations),expected);}
  const old=[],next=[];
  for(let i=0;i<9;i++)for(const mode of i%2?[true,false]:[false,true]){
   const t=performance.now();let sum=0,reps=density==='small'?80:4;
   for(let j=0;j<reps;j++)sum+=run(mode?SpotReservations:OldReservations);
   (mode?next:old).push(performance.now()-t);assert.equal(sum,reps*expected);
  }
  old.sort((a,b)=>a-b);next.sort((a,b)=>a-b);
  console.log({density,count,queries:candidates.length*15,oldMs:old[4],newMs:next[4],reductionPct:100*(1-next[4]/old[4])});
 }
});
