import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:indoor-traffic',plugins:[{name:'indoor-test',resolveId(id){if(id==='virtual:indoor-traffic')return id;},load(id){if(id==='virtual:indoor-traffic')return ['occupants','interior','indoor-traffic','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Occupants,Interior,IndoorTraffic,sampleRoute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style,w,d,floors){const n=w*d*4*floors;return {slot:12,handle:12,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}

test('spatial sweep blocks walking through resting bodies, without blocking different floors',()=>{
 const t=new IndoorTraffic(),p={x:0,y:0,z:0},a={x:1,y:0,z:0},b={x:1,y:3,z:0};
 t.reset(new Map([[1,p],[2,a],[3,b]]));
 assert.equal(t.free(1,[0,0,0],[2,0,0]),false,'cannot pass through a standing resident between frames');
 assert.equal(t.free(1,[0,0,0],[.5,0,.7]),true,'a real sidestep exists');
 assert.equal(t.free(2,[1,0,0],[1,0,.8]),true,'resident on another floor is not a blocker');
 assert.equal(t.free(1,[1,1.3,0],[1,2.6,0]),false,'vertical sweep catches a resident above, not only the initial height');
 t.move(2,.1,0,0);
 assert.equal(t.free(1,[0,0,0],[-.5,0,0]),true,'old overlap may disperse');
 assert.equal(t.free(1,[0,0,0],[.2,0,0]),false,'old overlap never deepens');
});

test('40 staggered arrivals in an apartment building wait and finish without body overlaps or task-end teleport',()=>{
 const n=40,b=building(1,2,2,4),g=new Occupants();
 let min=Infinity,doneAt=0,old=new Map(),maxStep=0;
 for(let t=0;t<=1600;t++){
  const joined=Math.min(n,1+Math.floor(t/5)),a=new Uint32Array(joined*9);
  for(let j=0;j<joined;j++){const start=j*5,end=start+150+j%b.floors*45;a.set([j+100,8,0,b.slot+1,t<end?1:0,start,end,0,j%b.floors],j*9);}
  if(t%5===0)g.sync(b,a,t,false);
  g.update(.1,t);
  const people=[...g.people];
  for(let j=0;j<people.length;j++){
   const [id,p]=people[j],q=old.get(id);
   if(q)maxStep=Math.max(maxStep,Math.hypot(p.x-q[0],p.y-q[1],p.z-q[2]));
   for(let k=0;k<j;k++){const other=people[k][1];if(Math.abs(p.y-other.y)>1.2)continue;min=Math.min(min,Math.hypot(p.x-other.x,p.z-other.z));}
  }
  old=new Map(people.map(([id,p])=>[id,[p.x,p.y,p.z]]));
  if(people.length===n&&people.every(([,p])=>!p.local&&!p.journey.phase)){doneAt=t;break;}
 }
 assert.ok(doneAt>0,'all residents reach an actual accessible reserved position');
 assert.ok(min>.489,'personal space maintained throughout entry and local finishing');
 assert.ok(maxStep<1.1,'no multi-metre positional jumps at journey end');
 assert.equal(g.people.size,n);
 console.log({n,min,maxStep,doneAt});
});

test('overflow from a known own or host flat never claims a stranger’s apartment',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants(),n=35;
 const a=new Uint32Array(n*9);for(let j=0;j<n;j++)a.set([100+j,8,1,13,0,0,0,0,0],j*9);
 g.sync(b,a,0);const [floor,unit]=i.flats()[0];
 let inFlat=0;for(const p of g.people.values()){
  const c=i.cellAt(p.spot.x,p.spot.z);if(c<0)continue;
  const r=i.room(c,p.spot.floor);assert.ok(r);
  assert.ok(r.unit<=0||p.spot.floor===floor&&r.unit===unit,'never a private stranger unit');
  if(r.unit===unit&&p.spot.floor===floor)inFlat++;
 }
 assert.ok(inFlat>0);
});

test('indoor chat timing is simulation-clock based, ordered and alternates speaker/listener flags',()=>{
 const b=building(1,2,2,2),i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0,100,0,0,13,0,0,0,0,0),0);
 let spots;
 for(let c=0;c<i.layer;c++){
  if(c===i.stairs||c===i.landing||!i.present(c,0))continue;
  let ss=i.standingSpots(c,0).filter(s=>i.leaves(0,0).every(l=>Math.hypot(l.x-s.x,l.z-s.z)>1.2));
  for(const a of ss)for(const z of ss)if(Math.hypot(a.x-z.x,a.z-z.z)>.55&&Math.hypot(a.x-z.x,a.z-z.z)<3.1){spots=[a,z];break;}
  if(spots)break;
 }
 assert.ok(spots);
 for(let j=0;j<2;j++){const p=g.people.get(100+j),s=spots[j];Object.assign(p,{x:s.x,y:s.y,z:s.z,spot:s,heading:s.heading});}
 g.talkTurn=-1;
 let found;
 for(let epoch=0;epoch<20;epoch++){
  const t=epoch*340;g.update(.1,t);
  if(g.chats(0).length){found=t;break;}
 }
 assert.notEqual(found,undefined);assert.deepEqual(g.chats(999999),[[100,101,found]]);
 function roles(){const a=new Map();for(let k=0;k<g.count;k++)a.set(g.words[k*7+4],(g.motion[k*4+1]|0)&192);return a;}
 assert.equal(roles().get(100),64);assert.equal(roles().get(101),128);
 assert.equal(g.talkTick,found);
 g.update(.1,found+36);assert.equal(g.talkTick,found+36);assert.equal(roles().get(100),128);assert.equal(roles().get(101),64);
 // A resident whose reserved room is stale must not talk through a floor.
 const p=g.people.get(101);
 assert.ok(i.present(i.cellAt(p.x,p.z),1));
 p.y+=3;
 assert.equal(g.chats(0).length,0,'actual upper-floor resident cannot speak to lower-floor neighbor');
 p.y-=3;g.talkTurn=-1;
 assert.deepEqual(g.chats(0),[[100,101,found]],'same-room chat remains possible after valid placement');
 g.update(.1,found+288);assert.equal(g.chats(0).length,0);assert.equal(roles().get(100),0);
});

function opposingTraffic(b,stairs){
 const i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0,100,0,0,13,0,0,0,0,0),0);
 let pair;
 if(stairs){
  const s0=i.standingSpots(i.landing,0),s1=i.standingSpots(i.landing,1);
  pair=[s0[0],s1[0]];
 }else{
  for(const l of i.leaves(0,0)){
   const [dx,dz]=l.side%2?[1,0]:[0,1],a=i.cellAt(l.x+dx*.5,l.z+dz*.5),c=i.cellAt(l.x-dx*.5,l.z-dz*.5);
   if(a<0||c<0||a===c)continue;
   const s0=i.standingSpots(a,0),s1=i.standingSpots(c,0);
   if(s0.length&&s1.length&&i.route(s0[0],s1[0]).length){pair=[s0[0],s1[0]];break;}
  }
 }
 assert.ok(pair?.every(Boolean),'real route between two standing spots');
 const a=g.people.get(100),c=g.people.get(101);
 for(const [p,s] of [[a,pair[0]],[c,pair[1]]])Object.assign(p,{spot:s,x:s.x,y:s.y,z:s.z,heading:s.heading});
 for(const [p,s,id] of [[a,pair[1],100],[c,pair[0],101]])g.send(p,s,id);
 let min=Infinity,maxStep=0;
 for(let t=1;t<1300;t++){
  const old=[a,c].map(p=>[p.x,p.y,p.z]);g.update(.1,t);
  if(Math.abs(a.y-c.y)<1.2)min=Math.min(min,Math.hypot(a.x-c.x,a.z-c.z));
  for(let k=0;k<2;k++){const p=[a,c][k],q=old[k];maxStep=Math.max(maxStep,Math.hypot(p.x-q[0],p.y-q[1],p.z-q[2]));}
  if(!a.local&&!c.local)return {doneAt:t,min,maxStep};
 }
 console.log('blocked pair',stairs,[a,c].map(p=>({x:p.x,y:p.y,z:p.z,fraction:p.cursor?.fraction})));
 return {doneAt:0,min,maxStep};
}
test('opposite local journeys through a door complete without clipping',()=>{
 const r=opposingTraffic(building(1,2,2,3),false);console.log(r);assert.ok(r.doneAt&&r.min>.489&&r.maxStep<1);
});
test('opposite local journeys up and down the same staircase complete without clipping',()=>{
 const r=opposingTraffic(building(1,2,2,3),true);console.log(r);assert.ok(r.doneAt&&r.min>.489&&r.maxStep<1);
});

test('local detours use direct safe segments instead of square-grid zigzags',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0,100,0,0,13,0,0,0,0,0),0);
 const p=g.people.get(100),q=g.people.get(101);
 // Find a clear diagonal in one real room. Keep the other body well away.
 let pair;
 for(let c=0;c<i.layer&&!pair;c++)for(const a of i.standingSpots(c,0)) {
  for(const z of i.standingSpots(c,0)){
   const dx=z.x-a.x,dz=z.z-a.z,d=Math.hypot(dx,dz);
   if(Math.abs(dx)<.7||Math.abs(dz)<.7||d<1.4||d>3.1)continue;
   if(Array.from({length:21},(_,k)=>k/20).every(t=>i.clearStanding(a.x+dx*t,a.z+dz*t,a.y))){pair=[a,z];break;}
  }
  if(pair)break;
 }
 assert.ok(pair);
 Object.assign(p,{x:pair[0].x,y:pair[0].y,z:pair[0].z,spot:pair[1]});
 Object.assign(q,{x:0,y:0,z:0});
 g.traffic.reset(g.people);
 const path=g.floorDetour(100,p);
 assert.ok(path&&path.length<=3,'straight valid floor shortcut avoids grid-like zigzags');
 let from=[p.x,p.y,p.z];
 for(const to of path){
  assert.ok(g.traffic.free(100,from,to));
  assert.ok(Array.from({length:21},(_,k)=>k/20).every(t=>i.clearStanding(from[0]+(to[0]-from[0])*t,from[2]+(to[2]-from[2])*t,from[1])));
  from=to;
 }
});

test('indoor travelling models face actual travel and do not drift with paused simulation ticks',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0,100,0,0,13,0,0,0,0,0),0);
 const p=g.people.get(100),q=g.people.get(101);
 let pair;
 for(let c=0;c<i.layer;c++){
  const s=i.standingSpots(c,0);if(s.length>=2&&Math.hypot(s[0].x-s[1].x,s[0].z-s[1].z)>.55){pair=[s[0],s[1]];break;}
 }
 assert.ok(pair);
 Object.assign(p,{x:pair[0].x,y:pair[0].y,z:pair[0].z,spot:pair[0],heading:0});
 Object.assign(q,{x:0,y:0,z:0});
 g.send(p,pair[1],100);
 let moved=false;
 for(let t=1;t<=20;t++){
  const old=[p.x,p.y,p.z],heading=p.heading;g.update(.1,t);
  const delta=Math.hypot(p.x-old[0],p.z-old[2]);moved||=delta>.03;
  if(delta>.015&&p.local&&p.pose===1){
   const tau=2*Math.PI,diff=(a,b)=>((b-a+Math.PI)%tau+tau)%tau-Math.PI;
   const want=Math.atan2(p.x-old[0],p.z-old[2]);
   const expected=heading+Math.max(-.58,Math.min(.58,diff(heading,want)));
   assert.ok(Math.abs(diff(expected,p.heading))<1e-6,'turns toward actual path rather than centreline');
  }
  const before=[p.x,p.y,p.z];
  for(let k=0;k<4;k++)g.update(.1,t);
  assert.deepEqual([p.x,p.y,p.z],before,'no motion with unchanged authoritative tick');
 }
 assert.ok(moved);
});

test('stair recovery can separate already overlapping heights without passing through a neighbour',()=>{
 const t=new IndoorTraffic();
 t.reset(new Map([[1,{x:0,y:0,z:0}],[2,{x:0,y:.7,z:0}]]));
 assert.equal(t.free(1,[0,0,0],[0,-.35,0]),true,'resident below can descend away from an existing overlap');
 assert.equal(t.free(2,[0,.7,0],[0,1.1,0]),true,'resident above can climb away from an existing overlap');
 assert.equal(t.free(2,[0,.7,0],[0,.3,0]),false,'climbing toward a resident is still blocked');
 assert.equal(t.free(2,[0,.7,0],[0,-.8,0]),false,'cannot pass through the other resident');
});

test('a move that starts at the height boundary cannot enter a new overlap',()=>{
 const t=new IndoorTraffic();
 t.reset(new Map([[1,{x:0,y:0,z:0}],[2,{x:.1,y:1.2,z:0}]]));
 assert.equal(t.free(1,[0,0,0],[-.2,.2,0]),false,'starting at the height boundary is not an existing overlap');
 assert.equal(t.free(1,[0,0,0],[-.6,0,0]),true,'walking on a vertically separate surface still works');
});

test('a lone resident does not walk in place when the journey endpoint is already reached',()=>{
 const b=building(1,2,2,3),g=new Occupants();
 g.sync(b,Uint32Array.of(100,8,0,b.slot+1,1,0,150,0,0),150);
 const p=g.people.get(100);
 assert.ok(p.route.length>1);
 const before=[p.x,p.y,p.z];
 for(let t=151;t<=160;t++)g.update(.1,t);
 assert.deepEqual([p.x,p.y,p.z],before);
 assert.equal(p.pose,0,'standing while waiting for next roster update');
 assert.equal(p.gait,0,'walking blend settles to zero without displacement');
});

test('ordinary same-cell walking takes a clear direct route rather than retreating to the centre',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0),0);
 const p=g.people.get(101);let pair;
 for(let c=0;c<i.layer&&!pair;c++){
  if(c===i.stairs||c===i.landing)continue;
  const [cx,cz]=i.centre(c),spots=i.standingSpots(c,0);
  for(const a of spots)for(const z of spots){
   const d=Math.hypot(a.x-z.x,a.z-z.z),via=Math.hypot(a.x-cx,a.z-cz)+Math.hypot(z.x-cx,z.z-cz);
   if(d<.6||via<d+.35)continue;
   if(Array.from({length:33},(_,k)=>k/32).every(t=>i.clearStanding(a.x+(z.x-a.x)*t,a.z+(z.z-a.z)*t,a.y)))pair=[a,z];
  }
 }
 assert.ok(pair,'a real clear walk between generated room standing points');
 const [a,z]=pair;Object.assign(p,{spot:a,x:a.x,y:a.y,z:a.z,heading:a.heading});
 g.send(p,z,101);
 assert.deepEqual(p.local.route,[[a.x,a.y,a.z],[z.x,z.y,z.z]],'no unnecessary centre waypoint');
 let moved=0;
 for(let t=1;t<=100&&p.local;t++){const old=[p.x,p.y,p.z];g.update(.1,t);moved+=Math.hypot(p.x-old[0],p.y-old[1],p.z-old[2]);}
 assert.ok(!p.local);
 assert.ok(Math.abs(moved-Math.hypot(a.x-z.x,a.z-z.z))<.001);
});

test('same-cell shortcut is rejected when generated furniture obstructs the segment',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0),0);
 const p=g.people.get(101);let pair;
 for(let c=0;c<i.layer&&!pair;c++){
  if(c===i.stairs||c===i.landing)continue;
  const spots=i.standingSpots(c,0);
  for(const a of spots)for(const z of spots){
   const d=Math.hypot(a.x-z.x,a.z-z.z),steps=Math.max(1,Math.ceil(d/.12));
   if(d<.6||!i.clearStanding(a.x,a.z,a.y)||!i.clearStanding(z.x,z.z,z.y))continue;
   if(Array.from({length:steps+1},(_,k)=>k/steps).some(t=>!i.clearStanding(a.x+(z.x-a.x)*t,a.z+(z.z-a.z)*t,a.y)))pair=[a,z];
  }
 }
 assert.ok(pair,'actual furnishing between two valid standing points');
 const [a,z]=pair;Object.assign(p,{spot:a,x:a.x,y:a.y,z:a.z,heading:a.heading});g.send(p,z,101);
 assert.ok(p.local.route.length>2,'retain original room route rather than blindly taking shortcut');
});

test('an unfinished outside arrival redirected to another room enters through the actual door',()=>{
 for(let side=0;side<4;side++){
  const b={...building(1,2,2,3),side},i=Interior.of(b),g=new Occupants();
  g.sync(b,Uint32Array.of(100,8,0,b.slot+1,1,0,150,0,2),0);
  const p=g.people.get(100);assert.ok(p.spot.floor===2);
  const original=p.spot;
  const target=i.spotsOnFloor(1).find(s=>s.use==='stand'&&i.route({cell:i.entry,floor:0},s).length);
  assert.ok(target);
  // The prior arrival still waits outside when the core starts another
  // ordinary activity. Keep its reserved upstairs spot until redirecting.
  const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side],entrance=g.entrance()[0];
  const outside=[entrance[0]+dx*.57,entrance[1],entrance[2]+dz*.57];
  Object.assign(p,{x:outside[0],y:outside[1],z:outside[2],journey:{phase:0,start:0,end:0,from:0,floor:1},spot:original});
  assert.equal(i.cellAt(p.x,p.z),-1);
  g.send(p,target,100);
  const route=p.local.route;
  assert.deepEqual(route[0],outside);
  assert.deepEqual(route[1],entrance,'the first leg stays outside until reaching the physical door');
  assert.ok(route.some(q=>Math.hypot(q[0]-i.front()[0],q[2]-i.front()[1])<.01&&q[1]===b.y));
  assert.deepEqual(route.at(-1),[target.x,target.y,target.z]);
  let maxStep=0,doorReached=false;
  for(let t=1;t<=500&&p.local;t++){
   const before=[p.x,p.y,p.z];g.update(.1,t);
   maxStep=Math.max(maxStep,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
   if(Math.hypot(p.x-i.front()[0],p.z-i.front()[1])<.15&&Math.abs(p.y-b.y)<.1)doorReached=true;
   if(p.y>b.y+.2)assert.ok(doorReached,'cannot climb before passing the entrance');
  }
  assert.ok(!p.local&&doorReached&&maxStep<.4,'complete by physical steps through the door');
 }
});

test('a resident redirected halfway up an ordinary staircase follows the stair flight to the new room',()=>{
 for(let side=0;side<4;side++){
  const b={...building(1,2,2,3),side},i=Interior.of(b),g=new Occupants();
  g.sync(b,Uint32Array.of(100,8,0,b.slot+1,0,0,0,0,2),0);
  const p=g.people.get(100),old=p.spot;
  const flight=i.route({cell:i.landing,floor:0},{cell:i.landing,floor:1});
  const point=flight.find(q=>i.cellAt(q[0],q[2])===i.stairs&&q[1]>b.y+.5&&q[1]<b.y+2.5);
  assert.ok(point,'normal staircase waypoint');
  const target=i.spotsOnFloor(0).find(s=>s.use==='stand'&&i.routeAt(point,s).length);
  assert.ok(target,'a reachable lower-floor room');
  Object.assign(p,{x:point[0],y:point[1],z:point[2],spot:old});
  g.send(p,target,100);
  assert.equal(p.spot,target,'new activity must reserve its new destination even midway up stairs');
  assert.deepEqual(p.local.route[0],point);
  assert.deepEqual(p.local.route.at(-1),[target.x,target.y,target.z]);
  let maxStep=0;
  for(let t=1;t<=500&&p.local;t++){
   const before=[p.x,p.y,p.z];g.update(.1,t);
   maxStep=Math.max(maxStep,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
  }
  assert.ok(!p.local&&maxStep<.4,'new staircase route completes without positional jumps');
 }
});

test('an ordinary departure begins at the occupied staircase point, not the reserved room',()=>{
 for(let side=0;side<4;side++){
  const b={...building(1,2,2,3),side},i=Interior.of(b),g=new Occupants();
  g.sync(b,Uint32Array.of(100,8,0,b.slot+1,0,0,0,0,2),0);
  const p=g.people.get(100),spot=p.spot;
  const flight=i.route({cell:i.landing,floor:0},{cell:i.landing,floor:1});
  const point=flight.find(q=>i.cellAt(q[0],q[2])===i.stairs&&q[1]>b.y+.5&&q[1]<b.y+2.5);
  assert.ok(point);
  Object.assign(p,{x:point[0],y:point[1],z:point[2],path:[[spot.x,spot.y,spot.z]],local:{route:[point,[spot.x,spot.y,spot.z]],start:0,end:200}});
  const tick=10;
  g.sync(b,Uint32Array.of(100,8,0,b.slot+1,2,tick,tick+300,0x3f800000,0),tick);
  assert.deepEqual(p.route.at(-1),point,'departure path must end at actual stair position when reversed');
  assert.deepEqual([p.x,p.y,p.z],point,'no positional jump at transition');
  const entrance=g.entrance()[0];
  assert.deepEqual(p.route[0],entrance);
  let maxStep=0;
  for(let t=tick+1;t<=tick+300;t++){
   const before=[p.x,p.y,p.z];g.update(.1,t);
   maxStep=Math.max(maxStep,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
  }
  assert.ok(maxStep<.4,'must descend without positional jumps');
  assert.ok(Math.hypot(p.x-entrance[0],p.y-entrance[1],p.z-entrance[2])<.05,'finish at actual exterior doorway');
 }
});

test('a queued arrival whose ordinary visit ends outside never walks back to the upstairs reservation',()=>{
 for(let side=0;side<4;side++){
  const b={...building(1,2,2,3),side},i=Interior.of(b),g=new Occupants();
  g.sync(b,Uint32Array.of(100,11,0,b.slot+1,1,0,150,0,2),0);
  const p=g.people.get(100),spot=p.spot;
  assert.equal(spot.floor,2);
  const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side],entrance=g.entrance()[0];
  const queued=[entrance[0]+dx*1.14,entrance[1],entrance[2]+dz*1.14];
  // The local visual approach may still be queued at the entrance when
  // the core marks the visit complete. Reconstruct that already-visible
  // state explicitly, keeping the old upstairs reservation.
  Object.assign(p,{x:queued[0],y:queued[1],z:queued[2],journey:{phase:0,start:0,end:0,from:0,floor:2},local:{route:[queued,...p.route],start:0,end:300},path:[[spot.x,spot.y,spot.z]]});
  assert.equal(i.cellAt(p.x,p.z),-1);
  const tick=10;
  g.sync(b,Uint32Array.of(100,11,0,b.slot+1,2,tick,tick+30,0x3f800000,0),tick);
  assert.deepEqual(p.route.at(-1),queued,'start from the actual outside position');
  assert.deepEqual(p.route[0],entrance,'end at the exterior handoff point');
  assert.deepEqual([p.x,p.y,p.z],queued);
  let maxStep=0;
  for(let t=tick+1;t<=tick+30;t++){
   const before=[p.x,p.y,p.z];g.update(.1,t);
   maxStep=Math.max(maxStep,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
   assert.equal(p.y,b.y);
   assert.equal(i.cellAt(p.x,p.z),-1,'never enter a building while finishing an outside visit');
  }
  assert.ok(maxStep<.4);
  assert.ok(Math.hypot(p.x-entrance[0],p.z-entrance[2])<.05);
 }
});

test('a visitor turning back abandons the forward detour instead of walking farther into the building',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 const arrival=Uint32Array.of(100,11,0,b.slot+1,1,0,300,0,2,101,8,0,b.slot+1,0,0,0,0,0);
 g.sync(b,arrival,0);
 const p=g.people.get(100),other=g.people.get(101);
 Object.assign(other,{x:0,y:0,z:0});
 let candidate;
 for(let f=.03;f<.9;f+=.005){
  const at=sampleRoute(p.route,f),[x,y,z]=at.point,cell=i.cellAt(x,z);
  if(at.leaf||cell<0||cell===i.stairs||Math.abs(y-b.y-Math.round((y-b.y)/3)*3)>.08)continue;
  for(const off of [.4,-.4]){
   const nx=x+Math.cos(at.heading)*off,nz=z-Math.sin(at.heading)*off;
   if(i.cellAt(nx,nz)!==cell||!i.clearStanding(nx,nz,y))continue;
   Object.assign(p,{x:nx,y,z:nz,cursor:{route:p.route,fraction:f,tick:100,offset:off}});
   g.traffic.reset(g.people);
   const d=g.routeDetour(100,p,p.route,1,false);
   if(d&&d.fraction>f+.001){candidate=d;break;}
  }
  if(candidate)break;
 }
 assert.ok(candidate,'actual safe detour in an ordinary apartment corridor');
 const c=p.cursor,oldOffset=c.offset,from=[p.x,p.y,p.z];
 Object.assign(c,{detour:candidate.path,detourFraction:candidate.fraction,detourOffset:candidate.offset,laneChoice:oldOffset,laneUntil:150});
 const exit=arrival.slice();exit[4]=2;exit[5]=100;exit[6]=400;
 new Float32Array(exit.buffer)[7]=c.fraction;
 g.sync(b,exit,100,false);
 assert.deepEqual([p.x,p.y,p.z],from,'changing direction never changes the position');
 assert.equal(c.detour,undefined,'old forward detour must be discarded');
 assert.equal(c.detourFraction,undefined);
 assert.equal(c.detourOffset,undefined);
 assert.equal(c.laneChoice,undefined);
 assert.equal(c.offset,-oldOffset,'lateral offset changes sign with the reversed heading');
 let max=0;
 for(let t=101;t<=500;t++){
  const before=[p.x,p.y,p.z];g.update(.1,t);
  max=Math.max(max,Math.hypot(p.x-before[0],p.y-before[1],p.z-before[2]));
 }
 assert.ok(max<.4,'reversal proceeds at walking speed');
 const entrance=g.entrance()[0];
 assert.ok(Math.hypot(p.x-entrance[0],p.y-entrance[1],p.z-entrance[2])<.05,'visitor reaches exterior');
});

test('unplaced resident cannot answer a private apartment door before appearing',()=>{
 const b=building(1,2,2,3),i=Interior.of(b),g=new Occupants();
 const l=i.leaves(0,0).find(l=>l.unit>0);
 assert.ok(l);
 const c=Array.from({length:i.layer},(_,c)=>c).find(c=>i.room(c,l.floor)?.unit===l.unit&&i.standingSpots(c,l.floor).length);
 assert.notEqual(c,undefined);
 const spot=i.standingSpots(c,l.floor)[0];
 g.sync(b,Uint32Array.of(101,0,0,13,0,0,0,0,0),0);
 const p=g.people.get(101);Object.assign(p,{x:spot.x,y:spot.y,z:spot.z,spot,act:0,unplaced:false,noInitialPosition:false});
 assert.equal(g.answers(l),true,'an actual awake resident can answer');
 p.unplaced=true;p.noInitialPosition=true;
 assert.equal(g.answers(l),false,'an unplaced placeholder is not a physical resident');
 p.unplaced=false;p.noInitialPosition=false;
 assert.equal(g.answers(l),true,'access returns upon actual placement');
 p.act=1;
 assert.equal(g.answers(l),false,'sleeping resident does not answer');
});

test('landing admission counts active bodies in the actual floor area and follows movement',()=>{
 const traffic=new IndoorTraffic(),body=(x,y,z)=>({x,y,z});
 const people=new Map([[1,body(0,0,0)],[2,body(.4,0,.5)],[3,body(1,0,1)],[4,body(1.5,0,1.5)],[5,body(.5,3,.5)],[6,body(3,0,.5)]]);
 const active=new Set([2,3,4,5,6]);
 traffic.reset(people);
 const crowded=()=>traffic.crowded(1,0,0,2,2,0,3,id=>active.has(id));
 assert.equal(crowded(),true);
 active.delete(4);assert.equal(crowded(),false,'resting body does not reserve landing admission');
 // Unlike admission, ordinary collision still checks stationary bodies.
 assert.equal(traffic.at(1,1.5,0,1.5),false);
 active.add(4);traffic.move(4,2,0,1.5);assert.equal(crowded(),false,'crossing out of half-open bounds frees a place');
 traffic.move(6,1.9,0,1.5);assert.equal(crowded(),true);
 traffic.move(5,1.2,1.2,1);active.delete(4);active.delete(6);assert.equal(crowded(),false);
});
