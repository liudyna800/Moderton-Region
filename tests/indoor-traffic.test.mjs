import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:indoor-traffic',plugins:[{name:'indoor-test',resolveId(id){if(id==='virtual:indoor-traffic')return id;},load(id){if(id==='virtual:indoor-traffic')return ['occupants','interior','indoor-traffic'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Occupants,Interior,IndoorTraffic}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style,w,d,floors){const n=w*d*4*floors;return {slot:12,handle:12,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}

test('spatial sweep blocks walking through resting bodies, without blocking different floors',()=>{
 const t=new IndoorTraffic(),p={x:0,y:0,z:0},a={x:1,y:0,z:0},b={x:1,y:3,z:0};
 t.reset(new Map([[1,p],[2,a],[3,b]]));
 assert.equal(t.free(1,[0,0,0],[2,0,0]),false,'cannot pass through a standing resident between frames');
 assert.equal(t.free(1,[0,0,0],[.5,0,.7]),true,'a real sidestep exists');
 assert.equal(t.free(2,[1,0,0],[1,0,.8]),true,'resident on another floor is not a blocker');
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
 g.update(.1,found+288);assert.equal(g.chats(0).length,0);assert.equal(roles().get(100),0);
});
