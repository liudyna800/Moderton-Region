import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const bundle=await rolldown({input:new URL('../web/src/frame-transport.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {FrameBuffers,StaticDelta,buildingRecordWords,chunkRecordWords}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function building(key, fill=1, works=false, alive=true){
 const n=alive?2*3*4*(works?4:3):0;
 const words=new Uint32Array(17+n); words[0]=key;words[1]=+alive;words[6]=2;words[7]=3;words[8]=4;words[14]=1024+key;words[16]=works?1<<16:0;
 words.fill(fill,17);return words;
}
function packet(...records){
 const out=new Uint32Array(1+records.reduce((sum,r)=>sum+r.length,0));out[0]=records.length;let at=1;
 for(const record of records){out.set(record,at);at+=record.length;}return out;
}

test('exact building delta suppresses duplicate records, not changes in any field',()=>{
 const d=new StaticDelta(buildingRecordWords);
 const a=building(5,17),b=building(8,9,true);
 assert.deepEqual(d.apply(packet(a,b)),packet(a,b));
 assert.equal(d.apply(packet(a,b)),null);
 // Alter every header/payload category without changing record length.
 for(const at of [2,3,4,5,9,10,11,12,13,14,15,17,17+24,17+48,17+72]){
   b[at]^=1;
   assert.deepEqual(d.apply(packet(a,b)),packet(b));
   assert.equal(d.apply(packet(a,b)),null);
 }
 const dead=building(5,0,false,false);
 assert.deepEqual(d.apply(packet(dead,b)),packet(dead));
 assert.equal(d.apply(packet(dead)),null);
 assert.deepEqual(d.apply(packet(a,b)),packet(a));
 d.clear();
 assert.deepEqual(d.apply(packet(a,b)),packet(a,b));
});

test('terrain delta compares complete cell and height contents, and cache eviction always resends',()=>{
 const d=new StaticDelta(chunkRecordWords,chunkRecordWords());
 const a=new Uint32Array(chunkRecordWords());a[0]=1;a[3]=0xdeadbeef;
 const b=new Uint32Array(a);b[0]=2;
 assert.deepEqual(d.apply(packet(a)),packet(a));
 assert.equal(d.apply(packet(a)),null);
 a[a.length-1]=0x80000000;
 assert.deepEqual(d.apply(packet(a)),packet(a));
 assert.deepEqual(d.apply(packet(b)),packet(b));
 assert.deepEqual(d.apply(packet(a)),packet(a));
 assert.throws(()=>d.apply(Uint32Array.of(1,0)),/Некорректный/);
});

test('dynamic buffers recycle through transferable messages preserving all bit patterns and exact lengths',()=>{
 const pool=new FrameBuffers();
 const payload=Uint32Array.of(0xffc00001,0x7fc12345,0x80000000,0x12345678);
 const flags=new Uint8Array([0,7,3]);
 const source=new Float32Array(payload.buffer);
 for(let i=0;i<100;i++){
   const w=pool.copy(payload),f=pool.copy(source),b=pool.copy(flags);
   assert.equal(w.length,4);assert.equal(f.length,4);assert.equal(b.length,3);
   const received=structuredClone({w,f,b},{transfer:[w.buffer,f.buffer,b.buffer]});
   assert.deepEqual(received.w,payload);
   assert.deepEqual(new Uint32Array(received.f.buffer,0,4),payload);
   assert.deepEqual(received.b,flags);
   pool.recycle(structuredClone([received.w.buffer,received.f.buffer,received.b.buffer],{transfer:[received.w.buffer,received.f.buffer,received.b.buffer]}));
 }
 assert.equal(pool.allocated,3);
});

test('a full pool of old camera-sized buffers adapts to a sustained larger view',()=>{
 const pool=new FrameBuffers(12),small=new Uint32Array(1024),big=new Uint32Array(180000),flags=new Uint8Array(65536),fleet=new Float32Array(12000);
 big[1]=0x7fc12345;big[big.length-1]=0xdeadbeef;flags[188]=7;new Uint32Array(fleet.buffer)[11999]=0xffc00001;
 const stale=Array.from({length:12},()=>pool.copy(small).buffer);
 pool.recycle(stale);assert.equal(pool.allocated,12);
 for(let i=0;i<50;i++){
  const w=pool.copy(big),f=pool.copy(flags),v=pool.copy(fleet);
  const received=structuredClone({w,f,v},{transfer:[w.buffer,f.buffer,v.buffer]});
  assert.equal(received.w.length,big.length);assert.equal(received.w[1],big[1]);assert.equal(received.w.at(-1),big.at(-1));
  assert.equal(received.f[188],7);assert.equal(new Uint32Array(received.v.buffer)[11999],0xffc00001);
  const buffers=[received.w.buffer,received.f.buffer,received.v.buffer];pool.recycle(structuredClone(buffers,{transfer:buffers}));
 }
 assert.equal(pool.allocated,15,'new view buffers are retained after the first frame instead of allocating forever');
 assert.equal(pool.idle.length,12,'retention stays bounded');
});

test('rejected incomplete static packet cannot mark an undelivered building as already sent',()=>{
 const d=new StaticDelta(buildingRecordWords);
 const a=building(5,12),b=building(8,24);
 assert.deepEqual(d.apply(packet(a)),packet(a));
 const incomplete=packet(b,a).slice(0,-2);
 assert.throws(()=>d.apply(incomplete),/Некорректный/);
 // The first complete record was never delivered because the packet failed.
 assert.deepEqual(d.apply(packet(b)),packet(b));
 assert.equal(d.apply(packet(b)),null);
});

test('long ordinary map packets detect a mutation at every word, including final partial groups',()=>{
 for(const len of [127,128,129,130,131,256,257]){
   const records=[new Uint32Array(len),new Uint32Array(len)];
   for(let k=0;k<2;k++){records[k][0]=k+1;for(let i=1;i<len;i++)records[k][i]=(Math.imul(i,2654435761)^0x80000000)>>>0;}
   const d=new StaticDelta(()=>len);
   assert.deepEqual(d.apply(packet(...records)),packet(...records));
   assert.equal(d.apply(packet(...records)),null);
   for(let i=1;i<len;i++){
     const k=i&1;records[k][i]^=0x7fc12345;
     assert.deepEqual(d.apply(packet(...records)),packet(records[k]));
     assert.equal(d.apply(packet(...records)),null);
   }
 }
});
