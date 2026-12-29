import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:{entry:'virtual:room-lights'},plugins:[{name:'test-entry',resolveId(id){if(id==='virtual:room-lights')return id;},load(id){if(id==='virtual:room-lights')return ['room-lights','interior','occupants'].map(p=>'export * from '+JSON.stringify(new URL(p+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {RoomLights,Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const make=(slot,style=1,floors=8,w=2,d=2)=>{const n=w*d*4*floors;return {slot,handle:slot+1,kind:style,style,x:6,z:9,w,d,floors,side:1,seed:43,y:2.43,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};};
const packet=(slot,id,flat,floor,act,phase=0)=>[slot,id,flat|floor<<12|act<<20|phase<<26];
const at=(upload,b,c,y)=>{const m=upload.meta.subarray(b.slot*4,b.slot*4+4),index=y*b.w*b.d*4+c;return !!m[3]&&!!(upload.words[m[3]+(index>>>5)]&(1<<(index&31)));};

test('each facade module uses the same room mask as its interior, even beyond 64 cells and 3 floors',()=>{
 const b=make(1025,1,12,5,4),i=Interior.of(b),flags=new Uint8Array(b.slot+1);flags[b.slot]=1;
 const flat=i.flats().findIndex(([y])=>y===7)+1;assert.ok(flat>0);
 const id=616,act=12,room=i.activityRoom(id,act,flat,7);assert.equal(room.floor,7);
 const atlas=new RoomLights(),roster=Uint32Array.from(packet(b.slot,id,flat,7,act)),world=new Map([[b.slot,b]]);
 const upload=atlas.update(roster,world,flags);assert.ok(upload);assert.ok(room.cells.some(c=>c>=0));
 const expected=new Set([...room.cells,...i.circulation(7)]);
 for(let y=0;y<b.floors;y++)for(let c=0;c<i.layer;c++)assert.equal(at(upload,b,c,y),y===7&&expected.has(c)&&i.present(c,y)&&!i.unlit(c,y));
 // Actual renderer selects a spot in the same assigned room.
 const people=new Occupants();
 people.sync(b,Uint32Array.from([id,act,flat,b.slot+1,0,0,0,0,7]),10);
 const p=people.people.get(id);assert.equal(p.spot.floor,room.floor);assert.ok(room.cells.includes(p.spot.cell));
 assert.equal(atlas.update(roster,world,flags),null,'unchanged state is not uploaded again');
 flags[b.slot]=0;
 const blackout=atlas.update(roster,world,flags);assert.ok(blackout);assert.equal(blackout.meta[b.slot*4+3],0);
 flags[b.slot]=1;assert.ok(atlas.update(roster,world,flags));
 const empty=atlas.update(new Uint32Array(),world,flags);assert.equal(empty.meta[b.slot*4+3],0);
});

test('sleeping residents do not illuminate bedrooms; entering sleepers only illuminate circulation',()=>{
 const b=make(9,0,2,1,1),i=Interior.of(b),flags=new Uint8Array(10);flags[9]=1;
 const a=new RoomLights(),world=new Map([[9,b]]);
 const s=a.update(Uint32Array.from(packet(9,94,1,1,1)),world,flags);
 assert.ok(s.words.every(n=>n===0));
 const entering=a.update(Uint32Array.from(packet(9,94,1,1,1,1)),world,flags);
 const room=i.activityRoom(94,1,1,1);
 if(entering)for(const c of room.cells)if(!i.circulation(room.floor).includes(c))assert.equal(at(entering,b,c,room.floor),false);
});

test('room roster permutations with identical lights avoid allocating the million-byte atlas',()=>{
 const b=make(1025,1,12,5,4),i=Interior.of(b),flags=new Uint8Array(b.slot+1);flags[b.slot]=1;
 const flat=i.flats().findIndex(([y])=>y===7)+1;
 const p=packet(b.slot,616,flat,7,12),q=packet(b.slot,617,flat,7,12);
 const a=new RoomLights(),world=new Map([[b.slot,b]]);
 const forward=Uint32Array.from([...p,...q]),reverse=Uint32Array.from([...q,...p]);
 const original=a.update(forward,world,flags);assert.ok(original);
 const U=globalThis.Uint32Array;let atlasAllocations=0;
 globalThis.Uint32Array=new Proxy(U,{construct(target,args){if(args[0]===65536*4)atlasAllocations++;return Reflect.construct(target,args);}});
 try{
  for(let n=0;n<100;n++)assert.equal(a.update(n%2?forward:reverse,world,flags),null,'same light mask stays unchanged');
 }finally{globalThis.Uint32Array=U;}
 assert.equal(atlasAllocations,0,'no temporary 1 MiB metadata atlas for unchanged lights');
 flags[b.slot]=0;const clear=a.update(forward,world,flags);assert.ok(clear);assert.equal(clear.meta[b.slot*4+3],0);
 flags[b.slot]=1;const restore=a.update(reverse,world,flags);assert.ok(restore);assert.deepEqual(restore.meta,original.meta);assert.deepEqual(restore.words,original.words);
});

test('light metadata updates for a replacement building even if its room mask is identical',()=>{
 const b=make(1025,1,12,5,4),i=Interior.of(b),flags=new Uint8Array(b.slot+1);flags[b.slot]=1;
 const flat=i.flats().findIndex(([y])=>y===7)+1,roster=Uint32Array.from(packet(b.slot,616,flat,7,12));
 const a=new RoomLights(),world=new Map([[b.slot,b]]);
 const before=a.update(roster,world,flags);assert.ok(before);
 const moved={...b,x:b.x+4,z:b.z+1,y:b.y+3};world.set(b.slot,moved);
 const actual=a.update(roster,world,flags),expected=new RoomLights().update(roster,world,flags);
 assert.ok(actual);assert.deepEqual(actual.meta,expected.meta);assert.deepEqual(actual.words,expected.words);
 assert.notEqual(actual.meta[b.slot*4],before.meta[b.slot*4]);
 assert.equal(a.update(roster,world,flags),null);
});

test('changing lights in a compact city allocate only the metadata rows actually used',()=>{
 const world=new Map(),flags=new Uint8Array(541),awake=[],asleep=[];
 for(let slot=1;slot<=540;slot++){
  const b=make(slot,1,5,2,2);world.set(slot,b);flags[slot]=1;
  for(let j=0;j<10;j++){
   awake.push(...packet(slot,slot*10+j,1,0,12));
   asleep.push(...packet(slot,slot*10+j,1,0,1));
  }
 }
 const active=Uint32Array.from(awake),sleep=Uint32Array.from(asleep),a=new RoomLights();
 const initial=a.update(active,world,flags);assert.ok(initial);assert.equal(initial.metaRows,1);
 const U=globalThis.Uint32Array;let full=0,row=0;
 globalThis.Uint32Array=new Proxy(U,{construct(target,args){if(args[0]===65536*4)full++;if(args[0]===1024*4)row++;return Reflect.construct(target,args);}});
 try{
  const off=a.update(sleep,world,flags);assert.ok(off);assert.ok(off.words.every(n=>n===0));assert.equal(off.metaRows,1);
  const restored=a.update(active,world,flags);assert.ok(restored);assert.deepEqual(restored.meta,initial.meta);assert.deepEqual(restored.words,initial.words);
 }finally{globalThis.Uint32Array=U;}
 assert.equal(full,0,'never allocate a full atlas for one row');assert.equal(row,2,'one packed row per changed update');
});

test('metadata row growth and shrink clear a formerly high building slot exactly',()=>{
 const b=make(4,0,2,1,1),high=make(3073,0,2,1,1),flags=new Uint8Array(high.slot+1);flags[b.slot]=flags[high.slot]=1;
 const a=new RoomLights(),world=new Map([[b.slot,b],[high.slot,high]]),lo=packet(b.slot,1,1,0,12),hi=packet(high.slot,2,1,0,12);
 const low=a.update(Uint32Array.from(lo),world,flags);assert.equal(low.metaRows,1);
 const both=a.update(Uint32Array.from([...lo,...hi]),world,flags);assert.equal(both.metaRows,4);assert.ok(both.meta[high.slot*4+3]);
 const clear=a.update(Uint32Array.from(lo),world,flags);assert.equal(clear.metaRows,4);assert.ok(clear.meta.subarray(1024*4).every(n=>n===0));
 assert.deepEqual(clear.meta.subarray(0,1024*4),low.meta);assert.deepEqual(clear.words,low.words);
 assert.equal(a.update(Uint32Array.from(lo),world,flags),null);const restored=a.update(Uint32Array.from([...lo,...hi]),world,flags);assert.deepEqual(restored,both);
});

test('night roster skips stationary sleeper room lookups but still lights all actual awake and transit rooms',()=>{
 const world=new Map(),flags=new Uint8Array(541),records=[];
 for(let slot=1;slot<=540;slot++){
  const b=make(slot,1,5,2,2);world.set(slot,b);flags[slot]=1;
  for(let j=0;j<10;j++) records.push(packet(slot,slot*10+j,1+j%4,j%5,j<8?1:12,j===7||j===9?1:0));
 }
 const flat=Uint32Array.from(records.flat()),reversed=Uint32Array.from(records.slice().reverse().flat());
 const atlas=new RoomLights(),original=Interior.prototype.activityRoom;
 let calls=0,stationary=0;
 Interior.prototype.activityRoom=function(id,act,...rest){
  calls++;if(act===1&&id%10!==7)stationary++;return original.call(this,id,act,...rest);
 };
 let actual;
 try{
  actual=atlas.update(flat,world,flags);
  assert.equal(calls,540*3);assert.equal(stationary,0);
  calls=0;assert.equal(atlas.update(reversed,world,flags),null);assert.equal(calls,540*3);
 }finally{Interior.prototype.activityRoom=original;}
 // Calculate the authoritative expected bits using the original room
 // lookup for every ordinary person (including the stationary sleepers).
 for(const b of world.values()){
  const i=Interior.of(b),cells=new Set(),floors=new Set();
  for(let j=0;j<10;j++){
   const act=j<8?1:12,phase=j===7||j===9?1:0;
   const room=original.call(i,b.slot*10+j,act,1+j%4,j%5);
   if(!room)continue;
   if(act!==1)for(const c of room.cells)cells.add(room.floor*i.layer+c);
   if(act!==1||phase)floors.add(room.floor);
   if(phase)for(let y=0;y<=room.floor;y++)floors.add(y);
  }
  for(const y of floors)for(const c of i.circulation(y))cells.add(y*i.layer+c);
  for(let y=0;y<b.floors;y++)for(let c=0;c<i.layer;c++)assert.equal(at(actual,b,c,y),cells.has(y*i.layer+c)&&i.present(c,y));
 }
});

test('an unchanged paused 5400-resident frame checks each referenced building once without regrouping residents',()=>{
 class CountedMap extends Map { reads=0; get(k){this.reads++;return super.get(k);} has(k){this.reads++;return super.has(k);} }
 const world=new CountedMap(),flags=new Uint8Array(542),records=[];
 for(let slot=1;slot<=540;slot++){
  world.set(slot,make(slot,1,5,2,2));flags[slot]=1;
  for(let j=0;j<10;j++)records.push(...packet(slot,slot*10+j,1+j%4,j%5,j<8?1:12));
 }
 const roster=Uint32Array.from(records),atlas=new RoomLights();
 const initial=atlas.updatePaused(roster,world,flags);assert.ok(initial);
 world.reads=0;
 assert.equal(atlas.updatePaused(roster.slice(),world,flags),null,'fresh buffer with identical data keeps atlas unchanged');
 assert.equal(world.reads,540,'one dependency check per building, not per resident');
 // A recycled source buffer can change contents without changing identity.
 roster[2]=(roster[2]&~(63<<20))|(12<<20);
 const changed=atlas.updatePaused(roster,world,flags);assert.ok(changed);
 assert.equal(atlas.updatePaused(roster,world,flags),null);
 // A powered-off building or a missing slot can later become a lit source,
 // even while the resident roster itself stays exactly the same.
 flags[1]=0;const blackout=atlas.updatePaused(roster,world,flags);assert.ok(blackout);assert.equal(blackout.meta[4+3],0);
 flags[1]=1;assert.ok(atlas.updatePaused(roster,world,flags).meta[4+3]);
 const old=world.get(540);world.delete(540);
 const missing=atlas.updatePaused(roster,world,flags);assert.ok(missing);assert.equal(missing.meta[540*4+3],0);
 world.set(540,{...old,x:old.x+1});const newSource=atlas.updatePaused(roster,world,flags);assert.ok(newSource);assert.ok(newSource.meta[540*4+3]);
 assert.equal(newSource.meta[540*4]&65535,old.x+1);
 // Renderer invalidates the paused cache before consuming an active frame.
 atlas.invalidatePaused();assert.ok(atlas.update(Uint32Array.from(records),world,flags));
 assert.ok(atlas.updatePaused(roster,world,flags));
});

test('active roster checks a powered building only once before grouping its residents',()=>{
 class CountedMap extends Map { hasCalls=0;has(k){this.hasCalls++;return super.has(k);} }
 const world=new CountedMap(),flags=new Uint8Array(31),records=[];
 for(let slot=1;slot<=30;slot++){
  world.set(slot,make(slot,1,12,5,4));flags[slot]=1;
  for(let j=0;j<180;j++)records.push(packet(slot,slot*180+j,1+j%5,j%12,12));
 }
 const roster=Uint32Array.from(records.flat()),a=new RoomLights();
 const first=a.update(roster,world,flags);assert.ok(first);assert.equal(world.hasCalls,30);
 world.hasCalls=0;
 assert.equal(a.update(Uint32Array.from(records.slice().reverse().flat()),world,flags),null);
 assert.equal(world.hasCalls,30);
 flags[12]=0;
 const off=a.update(roster,world,flags);assert.ok(off);assert.equal(off.meta[12*4+3],0);
 flags[12]=1;const restored=a.update(roster,world,flags);assert.deepEqual(restored,first);
});

test('overlapping awake residents only check presence once for each already-lit module',()=>{
 const b=make(9,0,2,1,1),i=Interior.of(b),flags=new Uint8Array(10);flags[9]=1;
 const world=new Map([[9,b]]),roster=[],cells=new Set();
 // Warm immutable room and circulation outlines; all subsequent presence
 // checks are for the same actual lighting mask, not room construction.
 for(let id=1;id<=180;id++){
  roster.push(...packet(9,id,1,0,12));
  const room=i.activityRoom(id,12,1,0);assert.ok(room);
  for(const c of room.cells)cells.add(room.floor*i.layer+c);
  for(const c of i.circulation(room.floor))cells.add(room.floor*i.layer+c);
 }
 const baseline=new RoomLights().update(Uint32Array.from(roster),world,flags);
 const original=Interior.prototype.present;let calls=0,actual;
 Interior.prototype.present=function(c,y){calls++;return original.call(this,c,y);};
 try{actual=new RoomLights().update(Uint32Array.from(roster),world,flags);}
 finally{Interior.prototype.present=original;}
 assert.deepEqual(actual,baseline);
 assert.ok(cells.size>0);assert.equal(calls,cells.size);
 for(let y=0;y<b.floors;y++)for(let c=0;c<i.layer;c++)assert.equal(at(actual,b,c,y),cells.has(y*i.layer+c));
});

test('consecutive resident records reuse group eligibility, but interleaved slots and restored power are still handled',()=>{
 class CountedMap extends Map { hasCalls=0;has(k){this.hasCalls++;return super.has(k);} }
 const world=new CountedMap([[1,make(1)],[2,make(2)]]),flags=new Uint8Array(4);flags.fill(1);
 const records=[];
 // Six runs, including a slot that is not yet streamed.
 for(const slot of [1,3,2,3,1,2])for(let j=0;j<180;j++)records.push(...packet(slot,records.length+1,1,j%5,12));
 const roster=Uint32Array.from(records),a=new RoomLights();
 const before=a.update(roster,world,flags);assert.ok(before);
 assert.equal(world.hasCalls,4,'two present groups and two missing runs, not one lookup per missing resident');
 assert.equal(before.meta[3*4+3],0);
 // Later frame: newly streamed slot and power change must invalidate eligibility.
 world.set(3,make(3));flags[2]=0;world.hasCalls=0;
 const after=a.update(roster,world,flags);assert.ok(after);assert.equal(world.hasCalls,2);
 assert.equal(after.meta[2*4+3],0);assert.ok(after.meta[3*4+3]);
 assert.deepEqual(after,new RoomLights().update(roster,world,flags));
 flags[2]=1;assert.deepEqual(a.update(roster,world,flags),new RoomLights().update(roster,world,flags));
});

test('long paused light packets compare every word including the unrolled tail',()=>{
 const world=new Map([[1,make(1,1,4,2,2)],[2,make(2,1,4,2,2)]]),flags=new Uint8Array([0,1,1]);
 for(const count of [41,42,43,44,45,46,47,48,49]){
  const roster=Uint32Array.from(Array.from({length:count},(_,j)=>packet(1,j+1,1,0,12)).flat());
  const atlas=new RoomLights(),original=atlas.update.bind(atlas);let updates=0;
  atlas.update=(...args)=>{updates++;return original(...args);};
  atlas.updatePaused(roster,world,flags);
  for(let k=0;k<roster.length;k++){
   const copy=roster.slice();
   if(k%3===0)copy[k]=2;
   else if(k%3===1)copy[k]+=10000;
   else copy[k]=(copy[k]&~(63<<20))|(1<<20);
   const before=updates;
   atlas.updatePaused(copy,world,flags);assert.equal(updates,before+1,'changed word '+k+' of '+roster.length);
   assert.equal(atlas.updatePaused(copy,world,flags),null);assert.equal(updates,before+1);
   atlas.updatePaused(roster,world,flags);
  }
 }
});
