import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:occupants60',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:occupants60')return id;},load(id){if(id==='virtual:occupants60')return ['renderer','occupants','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Renderer,Occupants,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(){const w=3,d=2,floors=3,n=w*d*4*floors;return {slot:25,handle:26,kind:5,style:5,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function roster(b,ids){const list=new Uint32Array(ids.length*9);ids.forEach((id,k)=>list.set([id,2,0,b.slot+1,0,0,0,0,1],k*9));return list;}
test('same building revision retains actual resident, replaced slot clears actor identity, exited resident disappears',()=>{
 const b=building(),r=Object.assign(Object.create(Renderer.prototype),{buildings:new Map([[b.slot,b]]),occupantGroups:new Map(),focusSlot:-1,noOccupants:new Occupants(),rooms:new Map([[b.slot,{from:0}]])});
 r.syncOccupants(b.slot,roster(b,[101,102]),0);r.updateOccupants(0,0);const g=r.occupants,p=g.people.get(101);assert.ok(Interior.of(b).cellAt(p.x,p.z)>=0);assert.equal(g.count,2);
 const revised={...b,scars:b.scars.slice()};revised.scars[0]=1;r.buildings.set(b.slot,revised);r.syncOccupants(b.slot,roster(b,[101,102]),1);r.updateOccupants(0,1);assert.equal(g.people.get(101),p);
 const next={...b,handle:b.handle+0x100000,x:b.x+20,z:b.z+20};r.buildings.set(b.slot,next);r.syncOccupants(b.slot,roster(next,[101]),2);r.updateOccupants(0,2);const now=g.people.get(101),i=Interior.of(next);
 assert.ok(i.cellAt(now.x,now.z)>=0);assert.notEqual(now,p);assert.equal(g.people.size,1);assert.equal(g.count,1);assert.ok(!g.people.has(102));assert.equal(g.words[4],101);
 r.syncOccupants(b.slot,new Uint32Array(0),3);r.updateOccupants(0,3);assert.equal(r.occupantGroups.size,0);assert.equal(r.occupants.count,0);
});

test('changing the fire flag silences an ongoing indoor conversation even on a paused unchanged roster',()=>{
 const b=building();b.kind=1;b.style=1;
 const f=new Uint8Array(64);
 const r=Object.assign(Object.create(Renderer.prototype),{flags:f,buildings:new Map([[b.slot,b]]),occupantGroups:new Map(),focusSlot:-1,noOccupants:new Occupants(),rooms:new Map([[b.slot,{from:0}]])});
 const list=roster(b,[100,101]);list[1]=list[10]=0;list[8]=list[17]=0;
 r.syncOccupants(b.slot,list,0);r.updateOccupants(0,0);
 const g=r.occupants,i=Interior.of(b);
 let spots;
 for(let c=0;c<i.layer&&!spots;c++){
  if(c===i.stairs||c===i.landing||!i.present(c,0))continue;
  const safe=i.standingSpots(c,0).filter(s=>i.leaves(0,0).every(l=>Math.hypot(l.x-s.x,l.z-s.z)>1.2));
  for(const a of safe)for(const z of safe)if(Math.hypot(a.x-z.x,a.z-z.z)>.55&&Math.hypot(a.x-z.x,a.z-z.z)<3.1){spots=[a,z];break;}
 }
 assert.ok(spots);
 for(let j=0;j<2;j++){const p=g.people.get(100+j),s=spots[j];Object.assign(p,{x:s.x,y:s.y,z:s.z,spot:s,heading:s.heading});}
 let t;g.talkTurn=-1;
 for(let turn=0;turn<20;turn++){const at=turn*340;r.updateOccupants(.1,at);if(g.chats(0).length){t=at;break;}}
 assert.notEqual(t,undefined);r.updateOccupants(0,t);r.updateOccupants(0,t);
 const roles=()=>Array.from({length:g.count},(_,n)=>(g.motion[n*4+1]|0)&192).sort((a,b)=>a-b);
 assert.deepEqual(roles(),[64,128]);
 f[b.slot]=2;r.syncOccupants(b.slot,list,t);r.updateOccupants(0,t);
 assert.equal(g.people.size,2,'preserve actual occupants, not clear or hide the group');
 assert.deepEqual(g.chats(0),[],'existing pair must stop on confirmed fire, not next roster update');
 assert.deepEqual(roles(),[0,0],'a paused buffer must not retain speaking poses');
 r.updateOccupants(.1,t+340);assert.deepEqual(g.chats(0),[],'no new chat during fire');
 f[b.slot]=0;r.syncOccupants(b.slot,list,t);r.updateOccupants(.1,t);
 assert.deepEqual(g.chats(0),[[100,101,t]],'nonfire conversation behavior returns');
});
