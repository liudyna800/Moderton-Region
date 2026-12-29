import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:motion',plugins:[{name:'motion-test',resolveId(id){if(id==='virtual:motion')return id;},load(id){if(id==='virtual:motion')return ['citizen-motion','gestures','models','occupants','shaders'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {angleDelta,turnToward,unpackGait,CitizenMotion,gestureSample,Gesture,person,Occupants,AGENT_VS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function frame(yaw,id=0x100001,dist=.2,bearing=yaw/256*Math.PI*2){
 const a=new Uint32Array(38),f=new Float32Array(a.buffer);
 a[4]=1;f[32]=20;f[33]=20;f[34]=20+dist*Math.sin(bearing);f[35]=20+dist*Math.cos(bearing);a[36]=id;a[37]=yaw|(1<<8)|(123<<12)|(55<<24);return a;
}
test('body turns smoothly over the shortest arc; no snap at north or on a reversal',()=>{
 assert.ok(Math.abs(angleDelta(6.25,.03))<.07);
 assert.ok(Math.abs(angleDelta(0,turnToward(0,Math.PI,.1)))<=.581);
 const m=new CitizenMotion();
 const a=m.update(frame(254),1).slice();
 const b=m.update(frame(2),1).slice();
 assert.ok(Math.abs(b[1]-b[0])<.11);
 assert.ok(Math.abs(angleDelta(a[1],b[0]))<.001);
 const c=m.update(frame(128),.5).slice();
 assert.ok(Math.abs(c[1]-c[0])<=.651);
 assert.ok(Math.abs(angleDelta(b[0]+(b[1]-b[0])*.5,c[0]))<.001);
 let d=c;for(let i=0;i<14;i++)d=m.update(frame(128),1).slice();
 assert.ok(Math.abs(angleDelta(d[1],Math.PI))<.001,'eventually reaches new heading');
 const born=m.update(frame(64,0x200001),1).slice();
 assert.ok(Math.abs(born[0]-Math.PI/2)<.001,'reused slot does not inherit another citizen’s turn');
});
test('walking and stopping blend and stride follows the distance actually covered',()=>{
 const m=new CitizenMotion(),a=m.update(frame(0,0x100001,.2),1).slice();
 let b=m.update(frame(0,0x100001,0),1).slice(),g=unpackGait(b[2]);
 assert.equal(g[0],1);assert.ok(g[1]>0&&g[1]<1);
 assert.notEqual(a[3],b[3]);
 b=m.update(frame(0,0x100001,0),1).slice();b=m.update(frame(0,0x100001,0),1).slice();
 assert.equal(unpackGait(b[2])[1],0);
});
test('ambient emotions and actions are asynchronous, deterministic, eased and restricted to safe states',()=>{
 const all=new Set(),idle={walking:false,indoors:false,child:false,busy:false,phone:false};
 for(let seed=0;seed<130;seed++)for(let t=0;t<90;t+=.3){
   const q=gestureSample(seed,t,idle);
   assert.ok(q.amount>=0&&q.amount<=1);if(q.amount>.5)all.add(q.kind);
   assert.deepEqual(q,gestureSample(seed,t,idle));
   const walk=gestureSample(seed,t,{...idle,walking:true});
   assert.ok([Gesture.None,Gesture.Look,Gesture.Nod,Gesture.Shake].includes(walk.kind));
   assert.notEqual(gestureSample(seed,t,{...idle,indoors:true}).kind,Gesture.Spit);
   assert.equal(gestureSample(seed,t,{...idle,busy:true}).kind,Gesture.None);
 }
 assert.equal(all.size,12);
 assert.deepEqual(gestureSample(30,90,{...idle,indoors:true,phone:true}),{kind:Gesture.Phone,amount:1,progress:0});
 const m=person(),slots=new Set(m.data.filter((_,i)=>i%8===6));
 for(const k of [17,18,19,20,21,22])assert.ok(slots.has(k),'actual face and hand props');
 assert.ok(AGENT_VS.includes('chooseGesture')&&AGENT_VS.includes('phoneShown'));
});
test('indoor phone activity has actual seat/stand pose and preserves the task after mood packing',()=>{
 const b={slot:10,handle:10,kind:0,style:0,x:6,z:6,w:1,d:1,floors:1,side:0,seed:42,y:2,progress:1,integrity:1,modules:new Uint8Array(4).fill(1),glass:new Uint8Array(4),scars:new Uint8Array(4)};
 const g=new Occupants(),info=(123<<12)|(15<<24)|1;
 g.sync(b,Uint32Array.of(200,22,info,b.slot+1,0,0,0,0,0),0);
 assert.equal(g.count,1);assert.equal(g.people.get(200).act,22);assert.equal(g.words[5]>>>24&31,22);
 assert.ok([0,7].includes(g.words[5]>>>8&15));assert.ok(Number.isFinite(g.motion[0]));
});

test('standing pedestrians retain their previous heading through zero-step route updates',()=>{
  const m=new CitizenMotion(),a=m.update(frame(64,0x100001,.2),1).slice();
  for(let k=0;k<12;k++){const f=m.update(frame(k*19,0x100001,0),1).slice();assert.ok(Math.abs(angleDelta(f[1],a[1]))<.001);}
  const moved=m.update(frame(128,0x100001,.2),1).slice();
  assert.ok(Math.abs(angleDelta(moved[1],a[1]))>.1);
});

test('faces actual net travel rather than the last simulation-step heading',()=>{
 const m=new CitizenMotion();
 let f=m.update(frame(0,0x100001,.12,0),1).slice();
 for(let k=0;k<16;k++) {
   f=m.update(frame(k%2?64:192,0x100001,.12,0),1).slice();
   assert.ok(Math.abs(angleDelta(f[1],0))<.02,'straight travel must not wiggle');
 }
 for(let k=0;k<16;k++)f=m.update(frame(0,0x100001,.12,Math.PI/2),1).slice();
 assert.ok(Math.abs(angleDelta(f[1],Math.PI/2))<.01,'genuine turn follows actual travel');
});
test('tiny avoidance offsets do not cause shuffling or repeated 180 degree turns',()=>{
 const m=new CitizenMotion();
 m.update(frame(0,0x100001,.1),1);
 for(let k=0;k<12;k++){
  const f=m.update(frame(k%2?128:64,0x100001,.006),1).slice();
  assert.ok(Math.abs(angleDelta(f[1],0))<.01);
  if(k>3)assert.ok(unpackGait(f[2])[1]<.01);
 }
});
test('stride phase accumulates full travelled distance through dropped render frames',()=>{
 const m=new CitizenMotion();
 let f=m.update(frame(0,0x100001,.15),1).slice();
 const start=f[3],dist=.15;
 for(let k=1;k<=9;k++){
   f=m.update(frame(0,0x100001,dist),.23).slice();
   assert.ok(Math.abs(angleDelta(f[3],start+k*dist*Math.PI*2/1.18))<.002);
 }
});
test('newly streamed moving pedestrians face net motion immediately, including after visibility gaps',()=>{
 const m=new CitizenMotion(), east=Math.PI/2, west=3*Math.PI/2;
 // Last raw direction may be an avoidance step opposite net motion over snapshot.
 const first=m.update(frame(192,0x100001,.2,east),1).slice();
 assert.ok(Math.abs(angleDelta(first[0],east))<.001,'fresh actor faces actual travel');
 assert.ok(Math.abs(angleDelta(first[1],east))<.001);
 assert.equal(unpackGait(first[2])[1],1,'correctly aligned fresh actor does not shuffle');
 m.update(new Uint32Array(32),1);
 const reappeared=m.update(frame(64,0x100001,.2,west),1).slice();
 assert.ok(Math.abs(angleDelta(reappeared[0],west))<.001,'restreamed actor initializes from actual travel');
 const stationary=m.update(frame(64,0x200001,0),1).slice();
 assert.ok(Math.abs(angleDelta(stationary[0],east))<.001,'stationary new actor retains authoritative orientation');
});

test('near-stopped crossing queues ignore alternating centimetre corrections but sustained slow walking turns',()=>{
 const m=new CitizenMotion();m.update(frame(0,0x100001,.12,0),1);
 for(let k=0;k<20;k++){
  const p=m.update(frame(k%2?64:192,0x100001,.022,k%2?Math.PI/2:-Math.PI/2),1).slice();
  assert.ok(Math.abs(angleDelta(p[1],0))<.025,'small opposing corrections should not turn the waiting body');
  if(k>3)assert.equal(unpackGait(p[2])[1],0,'waiting body should not shuffle');
 }
 let p;for(let k=0;k<22;k++)p=m.update(frame(64,0x100001,.022,Math.PI/2),1).slice();
 assert.ok(Math.abs(angleDelta(p[1],Math.PI/2))<.07,'coherent slow walking still turns toward its route');
});
