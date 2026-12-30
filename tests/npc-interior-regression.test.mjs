import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:npc-interior-regression',plugins:[{
  name:'npc-interior-regression',resolveId:id=>id==='virtual:npc-interior-regression'?id:null,
  load:id=>id==='virtual:npc-interior-regression'?['occupants','interior','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';'):null
}]});
const {output}=await b.generate({format:'esm'});
const {Occupants,Interior,sampleRoute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building({style=1,w=2,d=2,floors=4,side=0,seed=384}={}){
  const n=w*d*4*floors;
  return {slot:12,handle:12,kind:style,style,x:4,z:6,w,d,floors,side,seed,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),works:new Uint8Array(n)};
}
function roster(records){
  const a=new Uint32Array(records.length*9),f=new Float32Array(a.buffer);
  records.forEach(([id,act=0,flat=0,floor=0,phase=0,start=0,end=0,from=0],k)=>{a.set([id,act,flat,13,phase,start,end,0,floor],k*9);f[k*9+7]=from;});
  return a;
}
const point=p=>[p.x,p.y,p.z];
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const snap=b=>({...b,modules:b.modules.slice(),glass:b.glass.slice(),scars:b.scars.slice(),works:b.works.slice()});
function routeLeaves(route){
  const result=new Set();
  for(let n=0;n<=4096;n++){const leaf=sampleRoute(route,n/4096).leaf;if(leaf)result.add(leaf);}
  return result;
}

test('immutable snapshots of an already-defective civilian building rebind live doors without resetting movement',()=>{
  const house=building(),list=roster([[100,0,0,2,1,0,500,0]]);
  house.glass[0]=2;
  const i=Interior.of(house);assert.ok(i.navigationDefects());
  const g=new Occupants();g.sync(house,list,150);
  const p=g.people.get(100),route=p.route,oldLeaves=routeLeaves(route);
  assert.ok(oldLeaves.size>1,'arriving upstairs route has real doors');
  const before=point(p),f=p.cursor.fraction;
  for(const l of oldLeaves)l.open=.63;
  const next=snap(house);next.integrity=.95;
  const ni=Interior.of(next);g.sync(next,list,150);
  const newLeaves=routeLeaves(p.route),active=new Set(ni.leaves(0,ni.top));
  assert.equal(p.route,route,'geometry is identical, route should remain');
  assert.deepEqual(point(p),before);
  assert.equal(p.cursor.fraction,f);
  assert.ok([...newLeaves].every(l=>active.has(l)),'door demands must reference leaves from current rendered snapshot');
  assert.ok([...newLeaves].every(l=>l.open===.63),'door swing state preserved across immutable snapshots');
});

test('a healthy layout change reroutes an existing arrival from its actual supported position',()=>{
  const house=building(),list=roster([[100,0,0,2,1,0,500,0]]);
  const g=new Occupants();g.sync(house,list,160);
  const p=g.people.get(100),before=point(p);
  assert.ok(p.cursor.fraction>.1&&Interior.of(house).cellAt(p.x,p.z)>=0);
  const edited=snap(house);edited.seed++;
  const i=Interior.of(edited);
  assert.ok(i.support(...[p.x,p.z,p.y])!==null);
  g.sync(edited,list,160);
  assert.equal(g.people.get(100),p);
  assert.deepEqual(point(p),before,'do not move at snapshot time');
  assert.ok(!p.unplaced);
  assert.ok(p.recovery&&p.route.length>1,'replanned from the physical point rather than restarting the old entrance clock');
  assert.ok(distance(p.route[0],before)<.001);
  let maxStep=0;
  for(let t=161;t<=410;t++){
    const previous=point(p);g.update(.1,t);
    maxStep=Math.max(maxStep,distance(previous,point(p)));
  }
  assert.ok(maxStep<.5,'no physical jump on resumed route');
  assert.ok(distance(point(p),before)>.8,'body progresses along the new route');
});

test('a streamed resting resident never spawns inside an existing body whose destination changed',()=>{
  const house=building({floors:1}),i=Interior.of(house),g=new Occupants();
  g.sync(house,roster([[100]]),0);
  const resident=g.people.get(100),initial=resident.spot;
  let other=0;
  for(let id=101;id<350;id++){
    const solo=new Occupants();solo.sync(house,roster([[id]]),0);
    const s=solo.people.get(id).spot;if(distance([s.x,s.y,s.z],[initial.x,initial.y,initial.z])<.05){other=id;break;}
  }
  assert.ok(other,'find a genuine deterministic colliding intended anchor');
  const dest=i.standingSpots(initial.cell,initial.floor).find(s=>distance([s.x,s.y,s.z],point(resident))>1);
  assert.ok(dest);
  g.send(resident,dest,100);
  const before=point(resident);
  assert.ok(resident.local);
  // Task reservation changed, but resident still physically occupies its old chair.
  g.sync(house,roster([[100],[other]]),0);
  const newcomer=g.people.get(other);
  assert.equal(g.people.size,2);
  assert.ok(!newcomer.unplaced,'alternative physical position is available');
  assert.ok(distance(point(resident),before)<.001,'existing resident must not be repositioned to avoid overlap');
  assert.ok(Math.hypot(newcomer.x-resident.x,newcomer.z-resident.z)>=.489||Math.abs(newcomer.y-resident.y)>=1.2,'new resident gets a physically free anchor');
});

test('equal departure timestamps hold the authoritative fraction until a real remaining duration arrives',async()=>{
  const {journeyFraction}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
  const blocked={phase:2,start:200,end:200,from:.61,floor:2};
  for(const t of [0,199,200,201,5000])assert.equal(journeyFraction(blocked,t),.61);
  const resumed={...blocked,start:5100,end:5400};
  assert.equal(journeyFraction(resumed,5100),.61);
  assert.ok(journeyFraction(resumed,5200)<.61);
  assert.equal(journeyFraction(resumed,5400),0);
  const house=building(),g=new Occupants();
  g.sync(house,roster([[100,0,0,2]]),0);
  const p=g.people.get(100);
  const departure=roster([[100,0,0,2,2,0,500,1]]);
  g.sync(house,departure,0);
  g.update(.1,60);
  const pointAtPause=point(p);
  const from=p.cursor.fraction;
  g.sync(house,roster([[100,0,0,2,2,60,60,from]]),60);
  for(let t=61;t<=150;t++)g.update(.1,t);
  assert.deepEqual(point(p),pointAtPause);
  assert.equal(g.count,1,'valid body remains visible while held');
  g.sync(house,roster([[100,0,0,2,2,151,600,from]]),151);
  assert.deepEqual(point(p),pointAtPause);
  let maxStep=0;
  for(let t=152;t<=220;t++){const old=point(p);g.update(.1,t);maxStep=Math.max(maxStep,distance(old,point(p)));}
  assert.ok(distance(point(p),pointAtPause)>.2);
  assert.ok(maxStep<.4);
});

test('losing a civil route abandons stale walk and keeps a physically supported waiting body',()=>{
  // A legal floor-plan edit can remove connectivity without damage flags:
  // no visible stairs to the upper floor in an ordinary single-floor house.
  const house=building({floors:1}),g=new Occupants(),i=Interior.of(house);
  g.sync(house,roster([[100]]),0);
  const p=g.people.get(100),old=p.spot;
  const first=i.standingSpots(old.cell,old.floor).find(s=>distance([s.x,s.y,s.z],point(p))>.6);
  assert.ok(first);g.send(p,first,100);assert.ok(p.local);
  const before=point(p);
  const impossible={...first,floor:1,y:house.y+3};
  g.send(p,impossible,100);
  assert.ok(p.routeBlocked);
  assert.ok(!p.unplaced);
  assert.equal(p.local,undefined,'cannot continue obsolete movement while waiting');
  assert.deepEqual(point(p),before);
  g.update(.1,20);
  assert.deepEqual(point(p),before);
  assert.equal(g.count,1);
});
