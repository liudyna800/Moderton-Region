import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:indoor-cpu62',plugins:[{name:'indoor-cpu62',resolveId:id=>id==='virtual:indoor-cpu62'?id:null,load:id=>id==='virtual:indoor-cpu62'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function home(side=0,floors=9){
 const w=2,d=2,n=w*d*4*floors;
 return {slot:17,handle:18,kind:35,style:1,x:4,z:6,w,d,floors,side,seed:19,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};
}
function edgeCounter(i){
 for(let y=0;y<i.b.floors;y++)i.outline(y);
 let calls=0;const edge=i.edge.bind(i);i.edge=(...a)=>{calls++;return edge(...a);};return ()=>calls;
}
test('repeated routes share ordered search work and match uncached routes, including unreachable floors',()=>{
 let queries=0,saved=0,uncached=0;
 for(let side=0;side<4;side++)for(const gap of [false,true]){
  const b=home(side),i=Interior.of(b);
  const fixture={...b,modules:b.modules.slice()};
  if(gap)fixture.modules[3*i.layer+i.stairs]=128;
  const shared=new Interior(fixture),cold=new Interior(fixture),a=edgeCounter(shared),c=edgeCounter(cold);
  const origin={cell:shared.entry,floor:0};
  for(let y=0;y<fixture.floors;y++)for(let cell=0;cell<shared.layer;cell++){
   const goal={cell,floor:y};
   cold.routeSearches.clear();cold.routes.clear();
   assert.deepEqual(shared.route(origin,goal),cold.route(origin,goal));
   queries++;
  }
  saved+=a();uncached+=c();
  assert.ok(shared.routeSearches.size<=16);
 }
 assert.ok(saved*12<uncached,'expected at least a 12x reduction in corridor searches');
 console.log({queries,sharedEdgeChecks:saved,uncachedEdgeChecks:uncached});
});
test('room suitability is cached across stationary residents and resets on a new snapshot',()=>{
 const b=home(),i=new Interior(b),room=i.outline(1).rooms.find(r=>r.cells.length>0&&i.fit(r.cells[0],1));
 assert.ok(room);
 let checks=0;const slab=i.slab.bind(i);i.slab=(...a)=>{checks++;return slab(...a);};
 const value=i.fit(room.cells[0],1);
 for(let k=0;k<500;k++)assert.equal(i.fit(room.cells[k%room.cells.length],1),value);
 assert.equal(checks,0);
 const newer={...b,modules:b.modules.slice(),scars:b.scars.slice()};newer.scars[i.layer+room.cells[0]]=3;
 const j=new Interior(newer);assert.equal(j.fit(room.cells[0],1),false);
});
function roster(b,n,phase=0){
 const r=new Uint32Array(n*9),f=new Float32Array(r.buffer);
 for(let k=0;k<n;k++){r.set([101+k,0,k%4+1,b.slot+1,phase,0,1000,0,1+k%2],k*9);f[k*9+7]=phase>1?1:0;}
 return r;
}
const picture=o=>({
 count:o.count,words:Array.from(o.words.slice(0,o.count*7)),motion:Array.from(o.motion.slice(0,o.count*4)),
 points:[...o.people.values()].map(p=>[p.x,p.y,p.z,p.heading,p.pose,p.gait,p.gaze,p.stride]),
 demand:[...o.doorDemand].map(([l,v])=>[l.x,l.z,l.floor,v]),
});
test('paused frames reuse exact resident picture and invalidate when floor view, roster or tick changes',()=>{
 const b=home(),o=new Occupants();let passes=0,original=o.refreshChats.bind(o);o.refreshChats=(...a)=>{passes++;return original(...a);};
 o.sync(b,roster(b,36,2),0,false);
 o.update(0,0);o.update(0,0);const before=picture(o);
 const control=new Occupants();control.sync(b,roster(b,36,2),0,false);control.update(0,0);control.update(0,0);
 for(let k=0;k<120;k++){
  o.update(0,0);control.pausedPicture=undefined;control.update(0,0);
  assert.deepEqual(picture(o),before);assert.deepEqual(picture(o),picture(control));
 }
 assert.equal(passes,2);
 o.update(0,0,true,[0,0]);assert.equal(passes,3);
 o.update(0,0,true,[1,1]);assert.equal(passes,4);
 o.sync(b,roster(b,35,2),0,false);o.update(0,0,true,[1,1]);assert.equal(passes,5);
 assert.equal(o.people.size,35);
 o.update(.1,1,true,[1,1]);assert.equal(passes,6);
 o.update(0,1,true,[1,1]);assert.equal(passes,7);
 o.clear();o.update(0,1,true,[1,1]);assert.equal(passes,8);assert.equal(o.count,0);
 console.log({identicalPausedFrames:120,fullUpdates:2,avoidedFullUpdates:120});
});
