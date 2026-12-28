import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const b=await rolldown({input:new URL('../web/src/occupant-render.ts',import.meta.url).pathname});
const {output}=await b.generate({format:'esm'});
const {OccupantBatch}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function source(start,count,cap=count){
 const words=new Uint32Array(7*cap),motion=new Float32Array(4*cap);
 for(let k=0;k<count*7;k++)words[k]=0x800f0000+start*63+k;
 for(let k=0;k<count*4;k++)motion[k]=Math.fround((start+k)*.03);
 return {words,motion,count};
}
function pack(batch,list){batch.begin();for(const s of list)batch.add(s);batch.finish();}
function verify(batch,list) {
 const words=list.flatMap(s=>Array.from(s.words.subarray(0,s.count*7)));
 const motion=list.flatMap(s=>Array.from(s.motion.subarray(0,s.count*4)));
 assert.equal(batch.count,words.length/7);
 assert.deepEqual(Array.from(batch.words.subarray(0,words.length)),words);
 assert.deepEqual(Array.from(batch.motion.subarray(0,motion.length)),motion);
}
test('four indoor render batches preserve every submitted actor bit, and skip identical paused uploads',()=>{
 const groups=Array.from({length:252},(_,k)=>source(k,5+k%10,15));
 const batches=Array.from({length:4},()=>new OccupantBatch());
 const lists=batches.map((_,k)=>groups.filter((_,n)=>n%4===k));
 const submit=()=>{for(let k=0;k<4;k++)pack(batches[k],lists[k]);};
 submit();batches.forEach((b,k)=>{assert.ok(b.changed);verify(b,lists[k]);});
 const total=groups.reduce((n,g)=>n+g.count,0);let uploads=0;
 for(let f=0;f<60;f++){submit();uploads+=batches.filter(b=>b.changed).length*2;}
 assert.equal(uploads,0);
 assert.equal(batches.reduce((n,b)=>n+b.count,0),total);
 // The current roster buffers are mutated in place by animation updates.
 groups[20].words[12]^=1;groups[51].motion[6]+=.02;submit();
 assert.deepEqual(batches.map(b=>b.changed),[true,false,false,true]);
 batches.forEach((b,k)=>verify(b,lists[k]));
 // Power/model changes move complete groups to the new category.
 const g=lists[1].shift();lists[2].push(g);submit();
 assert.deepEqual(batches.map(b=>b.changed),[false,true,true,false]);
 batches.forEach((b,k)=>verify(b,lists[k]));
 // Clear/repopulate, reorder and zero counts cannot leave old instances.
 lists[3].length=0;lists[0].reverse();submit();
 assert.deepEqual(batches.map(b=>b.changed),[true,false,false,true]);
 batches.forEach((b,k)=>verify(b,lists[k]));
 lists[3].push(source(900,1));submit();assert.ok(batches[3].changed);verify(batches[3],lists[3]);
 console.log({groups:groups.length,residents:total,oldDrawsPerFrame:groups.length,newDrawsPerFrame:4,oldUploadsPerFrame:groups.length*2,newPausedUploadsPerFrame:uploads/60});
});
