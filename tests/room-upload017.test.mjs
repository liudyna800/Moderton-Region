import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia??=()=>({matches:false});
const root=new URL('../web/src/',import.meta.url);
const build=await rolldown({input:'virtual:rooms',plugins:[{name:'entry',resolveId(id){if(id==='virtual:rooms')return id;},load(id){if(id==='virtual:rooms')return ['renderer','room-lights'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';');}}]});
const {output}=await build.generate({format:'esm'});
const {Renderer,RoomLights}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

// Simulated integer textures implement the WebGL2 rectangle and srcOffset contract.
function city(){
 const calls=[];let bound=0;
 const meta=new Uint32Array(1024*4*4),bits=new Uint32Array(1024*8);
 const gl={pixelStorei(){},texSubImage2D(_t,_l,x,y,w,h,_format,_type,src,start=0){
   calls.push([bound,x,y,w,h]);const n=bound===8?4:1,a=n===4?meta:bits;
   for(let row=0;row<h;row++)a.set(src.subarray(start+n*w*row,start+n*w*(row+1)),(x+1024*(y+row))*n);
 }};
 const r=Object.assign(Object.create(Renderer.prototype),{gl,roomMeta:8,roomBits:9,bind(u){bound=u;},flags:new Uint8Array(4000),buildings:new Map(),roomLights:new RoomLights()});
 const roster=[];
 for(let k=0;k<180;k++){
   const slot=2*k+1400,b={slot,handle:slot+1,kind:1,style:1,x:4*k,z:50,w:4,d:4,floors:8,side:1,seed:43+k,y:2.43,progress:1,integrity:1,modules:new Uint8Array(512).fill(1),glass:new Uint8Array(512),scars:new Uint8Array(512)};
   r.flags[slot]=1;r.buildings.set(slot,b);roster.push(slot,k+1,1<<20);
 }
 const a=Uint32Array.from(roster);
 const sync=(paused=false)=>{calls.length=0;r.syncLights(a,paused);const full=new RoomLights().update(a,r.buildings,r.flags);
   assert.deepEqual(meta.subarray(0,full.meta.length),full.meta);assert.deepEqual(bits.subarray(0,full.words.length),full.words);
   return calls.slice();
 };
 return {r,a,sync,calls,meta,bits};
}

test('one changed apartment only uploads the differing mask span; unchanged pause uploads nothing',()=>{
 const {a,sync}=city();sync();
 a[3*100+2]=12<<20;
 const calls=sync();assert.equal(calls.length,1,'stable metadata is not uploaded');
 const [[unit,x,y,w,h]]=calls;assert.equal(unit,9);assert.equal(h,1);assert.ok(y>=1&&x>0);
 assert.ok(w>=1&&w<=16,'only changed lamp words in the affected building');
 assert.deepEqual(sync(true),[]);assert.deepEqual(sync(true),[]);
 a[3*100+2]=1<<20;assert.equal(sync(true).length,1);
});
test('mask changes spanning atlas rows include both ends; equal-size slot replacement repacks the metadata',()=>{
 const {r,a,sync,meta}=city();sync();
 a[3*63+2]=12<<20;a[3*64+2]=12<<20;
 const calls=sync();assert.equal(calls.length,1);assert.deepEqual(calls[0],[9,0,0,1024,2]);
 const old=a[0],next=3072,b=r.buildings.get(old);r.flags[old]=0;r.flags[next]=1;r.buildings.set(next,{...b,slot:next,handle:next+1});a[0]=next;
 const repack=sync();assert.equal(repack[0][0],8);assert.equal(meta[old*4+3],0);assert.ok(meta[next*4+3]);
});
