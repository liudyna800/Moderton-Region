import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:waiting62',plugins:[{name:'waiting62',resolveId:id=>id==='virtual:waiting62'?id:null,load:id=>id==='virtual:waiting62'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const fixture=()=>{const floors=6,n=16*floors;return {slot:17,handle:18,kind:34,style:1,x:4,z:6,w:2,d:2,floors,side:0,seed:19,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};};
function roster(count,phase,start,end,from,flat=0){
 const list=new Uint32Array(count*9),f=new Float32Array(list.buffer);
 for(let k=0;k<count;k++){
  const o=k*9, floor=[2,4,5][k%3];
  list.set([1000+k,phase===1?0:8,flat,18,phase,start,end,0,floor],o);
  f[o+7]=from;
 }
 return list;
}
function separation(g){
 const bodies=[...g.people.values()].filter(p=>!p.unplaced);let min=Infinity,near=0;
 for(let i=0;i<bodies.length;i++)for(let j=0;j<i;j++){
  const a=bodies[i],b=bodies[j];
  if(Math.abs(a.y-b.y)>=1.2)continue;
  const d=Math.hypot(a.x-b.x,a.z-b.z);min=Math.min(min,d);if(d<.489)near++;
 }
 return {count:bodies.length,min,near};
}
test('90 late-streamed ordinary arrivals register each initial route position separately',()=>{
 const b=fixture(),i=Interior.of(b),g=new Occupants(),list=roster(90,1,0,600,0);
 g.sync(b,list,60);
 assert.equal(g.people.size,90);assert.equal(g.count,90);
 let a=separation(g);console.log('initial',a);assert.equal(a.near,0);
 for(const p of g.people.values())assert.ok(p.spot.cell!==i.stairs&&p.spot.cell!==i.landing);
 for(let tick=61;tick<=120;tick++){
  g.update(.1,tick);a=separation(g);assert.equal(a.near,0,'tick '+tick);
 }
 assert.equal(g.people.size,90);assert.equal(g.count,90);
 console.log('moving',a);
});
test('fresh paused exits remain separated on assigned surviving floors, never pile on a stair landing',()=>{
 const b=fixture(),i=Interior.of(b),closed={...b,modules:b.modules.slice(),hurt:true};closed.modules[1*i.layer+i.stairs]=128;
 const g=new Occupants(),list=roster(90,3,100,100,.55);
 g.sync(closed,list,101);
 assert.equal(g.people.size,90);assert.equal(g.count,90);
 const ci=Interior.of(closed),a=separation(g);console.log('paused',a);assert.equal(a.near,0);
 const initial=[...g.people].map(([id,p])=>[id,p.x,p.y,p.z]);
 for(const p of g.people.values()){
  assert.equal(p.spot.floor,p.journey.floor);
  assert.ok(p.spot.cell!==ci.stairs&&p.spot.cell!==ci.landing);
  assert.ok(ci.clearStanding(p.x,p.z,p.y));
  assert.equal(p.routeBlocked,true);
  assert.equal(p.route.length,0);
 }
 for(let t=102;t<=180;t++){
   if(t%10===0)g.sync(closed,roster(90,3,t,t,.55),t);
   else g.update(.1,t);
 }
 assert.deepEqual([...g.people].map(([id,p])=>[id,p.x,p.y,p.z]),initial);
 const reloaded=new Occupants();reloaded.sync(closed,roster(90,3,100,100,.55),101);
 assert.deepEqual([...reloaded.people].map(([id,p])=>[id,p.x,p.y,p.z]),initial);
 const resumed=roster(90,3,180,1800,.55);
 g.sync(b,resumed,180);
 assert.deepEqual([...g.people].map(([id,p])=>[id,p.x,p.y,p.z]),initial);
 assert.ok([...g.people.values()].some(p=>p.route.length));
 for(let t=181;t<191;t++){g.update(.1,t);assert.equal(separation(g).near,0);}
 assert.equal(g.people.size,90);
});
