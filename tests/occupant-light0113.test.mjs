import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:occupant-light',plugins:[{name:'fixture',resolveId:id=>id==='virtual:occupant-light'?id:null,load:id=>id==='virtual:occupant-light'?['renderer','room-lights','occupants','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Renderer,RoomLights,Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const b={slot:8,handle:9,kind:35,style:1,x:6,z:9,w:3,d:2,floors:9,side:1,seed:43,y:2.43,progress:1,integrity:1,hurt:false,modules:new Uint8Array(216).fill(1),glass:new Uint8Array(216),scars:new Uint8Array(216)};
const packed=(id,flat,floor,act)=>[b.slot,id,flat|floor<<12|act<<20];
const resident=(id,flat,floor,act)=>[id,act,flat,b.slot+1,0,0,0,0,floor];
test('indoor people receive the actual module lamp, not a whole-building glow, including paused changes',()=>{
 const world=new Map([[b.slot,b]]),roomLights=new RoomLights(),flags=new Uint8Array(10);flags[b.slot]=1;
 const r=Object.assign(Object.create(Renderer.prototype),{buildings:world,roomLights,flags,occupantGroups:new Map(),focusSlot:-1,noOccupants:new Occupants(),rooms:new Map([[b.slot,{from:3}]])});
 const floor=4,flat=floor*b.w*b.d+1,id=102,other=106;
 const roster=Uint32Array.from([...resident(id,flat,floor,1),...resident(other,flat+5,floor,12)]);
 r.syncOccupants(b.slot,roster,4000);
 const i=Interior.of(b),target=r.occupants.people.get(id),cook=r.occupants.people.get(other);
 assert.ok(target&&cook);assert.equal(target.spot.floor,floor);assert.equal(cook.spot.floor,floor);
 const asleep=packed(id,flat,floor,1),cooking=packed(other,flat+5,floor,12);
 const lighting=(ls)=>roomLights.updatePaused(Uint32Array.from(ls),world,flags);
 const lit=(id)=>{
  const g=r.occupants;for(let j=0;j<g.count;j++)if(g.words[j*7+4]===id)return !!((g.motion[j*4+1]|0)&65536);
  throw Error('expected visible actor');
 };
 const refresh=()=>{r.updateOccupants(0,4000);r.updateOccupants(0,4000);};
 lighting([...asleep,...cooking]);refresh();
 assert.notEqual(i.cellAt(target.x,target.z),i.cellAt(cook.x,cook.z));
 assert.equal(lit(other),true,'person in the lit kitchen receives lamp light');
 assert.equal(lit(id),false,'sleeping person in different dark bedroom does not glow');
 const g=r.occupants,actorBits=g.words.slice(),motions=g.motion.slice();
 lighting([...asleep]);refresh();assert.equal(lit(other),false,'unchanged paused resident must lose lamp when last source leaves');
 assert.deepEqual(g.words,actorBits,'no change to actors, floor or pose geometry');
 for(let j=0;j<g.count*4;j++){if(j%4===1)assert.equal(g.motion[j]&65535,motions[j]&65535);else assert.equal(g.motion[j],motions[j]);}
 lighting([...asleep,...cooking]);refresh();assert.equal(lit(other),true);
 flags[b.slot]=0;lighting([...asleep,...cooking]);refresh();assert.equal(lit(other),false);
 flags[b.slot]=1;lighting([...asleep,...cooking]);refresh();assert.equal(lit(other),true);
 // A task remains assigned upstairs while the person is moving between
 // levels. Their light follows their feet across cell/floor boundaries.
 const old={x:cook.x,y:cook.y,z:cook.z};
 cook.y-=3;r.updateOccupants(.001,4001);assert.equal(lit(other),false,'dark floor underneath, regardless of kitchen assignment');
 Object.assign(cook,old);r.updateOccupants(.001,4002);assert.equal(lit(other),true);
 cook.x=b.x*12;r.updateOccupants(.001,4003);assert.equal(lit(other),false,'exterior apron does not inherit the nearest room');
 r.rooms.clear();r.updateOccupants(.001,4004);assert.equal(g.count,1,'ordinary far LOD still omits indoor resident but submits the exterior one');assert.equal(lit(other),false);
 // Light atlas bits that don't change must not invalidate a paused image.
 const before=roomLights.mask(b.slot);
 lighting([...cooking,...asleep]);assert.equal(roomLights.mask(b.slot),before);
});
