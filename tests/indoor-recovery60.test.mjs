import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundler=await rolldown({input:'virtual:indoor60',plugins:[{name:'indoor60',resolveId:id=>id==='virtual:indoor60'?id:null,load:id=>id==='virtual:indoor60'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundler.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function home(side=0){const w=2,d=2,floors=6,n=16*floors;return {slot:17,handle:18,kind:34,style:1,x:4,z:6,w,d,floors,side,seed:19,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};}
function roster(id,act,flat,floor,phase=0,start=0,end=0,from=0){const r=new Uint32Array([id,act,flat,18,phase,start,end,0,floor]);new Float32Array(r.buffer)[7]=from;return r;}
const pt=p=>[p.x,p.y,p.z];
const gap=(a,b)=>Math.hypot(...a.map((v,k)=>v-b[k]));
for(let side=0;side<4;side++)test('upper occupant waits on a surviving floor then walks after the stair returns '+side,()=>{
 const b=home(side),i=Interior.of(b),flat=i.flats().findIndex(f=>f[0]===4)+1,id=101,g=new Occupants();
 assert.ok(flat>0);g.sync(b,roster(id,0,flat,4),0);
 let p=g.people.get(id);assert.equal(p.spot.floor,4);
 const leaving=roster(id,0,flat,4,2,0,1000,1);
 g.sync(b,leaving,0);g.update(.1,5);
 const before=pt(p);assert.ok(p.route.length>0);
 const broken={...b,modules:b.modules.slice(),hurt:true,integrity:.99};
 broken.modules[2*i.layer+i.stairs]=128; // manually missing ordinary stair tile
 g.sync(broken,leaving,5);
 p=g.people.get(id);assert.equal(p.routeBlocked,true);assert.equal(!!p.unplaced,false);assert.deepEqual(pt(p),before);assert.equal(p.route.length,0,'stale route must be discarded');
 for(let t=6;t<=60;t++){g.update(.1,t);assert.deepEqual(pt(p),before);assert.equal(g.count,1,'visible occupant stands on valid room floor');}
 const repaired={...b,modules:b.modules.slice(),scars:b.scars.slice(),glass:b.glass.slice()};
 g.sync(repaired,leaving,60);
 assert.equal(p.routeBlocked,false);assert.equal(p.cursor.fraction,1);assert.deepEqual(pt(p),before);
 let maxStep=0;for(let t=61;t<4000;t++){
   const q=pt(p);g.update(.1,t);maxStep=Math.max(maxStep,gap(q,pt(p)));
   if(p.cursor.fraction<.0001&&gap(pt(p),p.route[0])<.08)break;
 }
 assert.ok(maxStep<.4,'no floor or room teleport during recovery: '+maxStep);
 assert.ok(gap(pt(p),p.route[0])<.08,'actual door reached after repair');
 assert.ok(Math.abs(p.y-b.y)<.08);
});
test('a removed current floor suppresses only the impossible visual body until that point exists',()=>{
 const b=home(),i=Interior.of(b),flat=i.flats().findIndex(f=>f[0]===4)+1,id=111,g=new Occupants(),list=roster(id,0,flat,4);
 g.sync(b,list,0);const p=g.people.get(id),before=pt(p),c=i.cellAt(p.x,p.z);
 const broken={...b,modules:b.modules.slice(),hurt:true};broken.modules[4*i.layer+c]=128;
 g.sync(broken,list,1);g.update(.1,2);assert.equal(g.people.size,1);assert.equal(p.unplaced,true);assert.equal(g.count,0);assert.deepEqual(pt(p),before);
 g.sync({...b,modules:b.modules.slice()},list,3);assert.equal(p.unplaced,false);assert.deepEqual(pt(p),before);assert.equal(g.count,1);
});
test('a current surviving stair position can replan without restarting at the landing',()=>{
 const b=home(),i=Interior.of(b),way=i.route({cell:i.entry,floor:0},{cell:i.landing,floor:3});
 const point=way.find(a=>i.cellAt(a[0],a[2])===i.stairs&&a[1]>b.y+3&&a[1]<b.y+6&&i.support(a[0],a[2],a[1])!==null);
 assert.ok(point);
 const reroute=i.routeAt(point,{cell:i.entry,floor:0});
 assert.ok(reroute.length>2);assert.deepEqual(reroute[0],point);
});
test('a fresh roster with no surviving assigned floor never appears at the ground door',()=>{
 const b=home(),i=Interior.of(b),flat=i.flats().findIndex(f=>f[0]===4)+1,id=121,g=new Occupants(),list=roster(id,0,flat,4);
 const broken={...b,modules:b.modules.slice(),hurt:true};broken.modules.fill(128,4*i.layer,5*i.layer);
 g.sync(broken,list,0);const p=g.people.get(id);
 assert.equal(p.unplaced,true);assert.equal(g.count,0);assert.equal(g.people.size,1);
 g.sync({...b,modules:b.modules.slice()},list,1);
 assert.equal(p.unplaced,false);assert.equal(p.spot.floor,4);
 assert.ok(Math.abs(p.y-(b.y+12))<.95);
});

function crowdRoster(n,phase=0){
 const r=new Uint32Array(n*3*9),floats=new Float32Array(r.buffer);
 for(let a=0;a<3;a++)for(let j=0;j<n;j++){
  const k=(a*n+j)*9;r.set([100+a*n+j,8,0,18,phase,0,600,0,[2,4,5][a]],k);floats[k+7]=phase===2?1:0;
 }
 return r;
}
function crowdedVisible(g){return [...g.people.entries()].filter(([,p])=>!p.unplaced);}
function crowdGap(g){
 let min=Infinity;const a=crowdedVisible(g);
 for(let j=0;j<a.length;j++)for(let k=0;k<j;k++){const p=a[j][1],q=a[k][1];if(Math.abs(p.y-q.y)<1.2)min=Math.min(min,Math.hypot(p.x-q.x,p.z-q.z));}
 return min;
}
for(let side=0;side<4;side++)test('late-stream residents never stack on a common indoor approach '+side,()=>{
 for(const n of [8,16,30])for(const tick of [60,120,200]){
  const g=new Occupants(),b=home(side),list=crowdRoster(n,1);g.sync(b,list,tick);
  assert.equal(g.people.size,3*n);assert.ok(crowdGap(g)>.488,JSON.stringify({n,tick,side,gap:crowdGap(g)}));assert.ok(g.count>0);
  const previous=new Map(crowdedVisible(g).map(([id,p])=>[id,pt(p)]));
  for(let t=tick+1;t<=tick+15;t++){g.update(.1,t);assert.ok(crowdGap(g)>.488);for(const [id,p] of crowdedVisible(g)){if(previous.has(id))assert.ok(gap(previous.get(id),pt(p))<1.1,'existing body must not jump');previous.set(id,pt(p));}}
  assert.equal(g.people.size,3*n);
 }
});
for(let side=0;side<4;side++)test('crowded upstairs residents wait on closed routes, resume after reopening '+side,()=>{
 const b=home(side),i=Interior.of(b),g=new Occupants(),n=30,rest=crowdRoster(n),leaving=crowdRoster(n,2);
 g.sync(b,rest,0);g.sync(b,leaving,0);for(let t=1;t<=30;t++)g.update(.1,t);
 const broken={...b,modules:b.modules.slice(),hurt:true,integrity:.8};broken.modules[i.layer+i.stairs]=128;
 g.sync(broken,leaving,30);const waiting=new Map(crowdedVisible(g).map(([id,p])=>[id,pt(p)]));assert.equal(waiting.size,3*n);
 for(let t=31;t<=120;t++){if(t%15===0)g.sync(broken,leaving,t,false);g.update(.1,t);assert.ok(crowdGap(g)>.488);assert.equal(g.count,3*n);for(const [id,p] of crowdedVisible(g)){assert.equal(p.routeBlocked,true);assert.deepEqual(pt(p),waiting.get(id));}}
 const repaired={...b,modules:b.modules.slice()};g.sync(repaired,leaving,120);let moved=0,previous=new Map(waiting);
 for(let t=121;t<=320;t++){g.update(.1,t);assert.ok(crowdGap(g)>.488);for(const [id,p] of crowdedVisible(g)){const last=previous.get(id);assert.ok(gap(last,pt(p))<1.1);previous.set(id,pt(p));}}
 for(const [id,p] of crowdedVisible(g)){assert.equal(p.routeBlocked,false);if(gap(pt(p),waiting.get(id))>1)moved++;}assert.ok(moved>n);assert.equal(g.people.size,3*n);
});
