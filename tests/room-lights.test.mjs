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
