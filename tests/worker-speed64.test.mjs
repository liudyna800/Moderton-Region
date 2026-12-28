// Exercise the actual browser worker loop with a deterministic ordinary tick
// clock. Artificially long ticks reproduce a backlog without relying on a
// particular machine's FPS or native simulation speed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const workerPath=new URL('sim.worker.ts',root).pathname;
const stub='virtual:clock64',wasm='virtual:wasm64';
const bundle=await rolldown({input:workerPath,plugins:[{
 name:'worker-clock64',
 resolveId(id,from){
  if(id===stub||id===wasm)return id;
  if(from===workerPath&&id==='./sim')return stub;
  if(from===workerPath&&id.endsWith('engine.wasm?url'))return wasm;
  return null;
 },
 load(id){if(id===wasm)return "export default 'mock.wasm';";if(id!==stub)return null;
  return `export class Simulation {
   size=128;
   static async create(){return new Simulation()}
   step(n){const f=globalThis.__clock64;f.tick+=n;f.now+=f.cost}
   snapshot(){return Uint32Array.of(globalThis.__clock64.tick)}
   flags(){return Uint8Array.of(0)}
   chunks(){return Uint32Array.of(0)}
   buildings(){return Uint32Array.of(0)}
   fleetView(){return new Float32Array(0)}
   load(){globalThis.__clock64.tick=1000;return true}
  }`;
 }
}]});
const {output}=await bundle.generate({format:'esm'});
async function run(){
 const f={tick:0,now:0,cost:80,posts:[],timers:[]};
 globalThis.__clock64=f;
 f.self={postMessage(m){f.posts.push(m)}};
 const code=`const self=globalThis.__clock64.self, performance={now:()=>globalThis.__clock64.now},
 setTimeout=(fn,delay)=>{globalThis.__clock64.timers.push([fn,delay])}, fetch=async()=>({});\n`+output[0].code+'\n//'+Math.random();
 await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 await f.self.onmessage({data:{type:'init',options:{}}});
 const send=async data=>f.self.onmessage({data});
 const frame=async()=>{
  await send({type:'consumed'});
  const [fn,delay]=f.timers.shift();f.now+=delay;fn();
  const m=f.posts.at(-1);assert.equal(m.type,'frame');return m;
 };
 return {f,send,frame};
}
test('pause discards abandoned ticks rather than advancing a paused world',async()=>{
 const {f,send,frame}=await run();
 try{
  await send({type:'speed',value:50});assert.equal((await frame()).ticks,4);
  await send({type:'speed',value:0});const paused=f.tick;
  const m=await frame();assert.equal(m.ticks,0);assert.equal(m.words[0],paused);
 }finally{delete globalThis.__clock64;}
});
test('lowering the speed or restoring a saved world starts with a clean tick budget',async()=>{
 const {f,send,frame}=await run();
 try{
  await send({type:'speed',value:50});assert.equal((await frame()).ticks,4);
  await send({type:'speed',value:1});f.cost=0;assert.equal((await frame()).ticks,1);
  f.cost=80;await send({type:'speed',value:50});assert.equal((await frame()).ticks,4);
  await send({type:'load',id:7,data:new ArrayBuffer(1)});f.cost=0;
  let m=await frame();assert.equal(m.ticks,50);assert.equal(m.words[0],1050);
 }finally{delete globalThis.__clock64;}
});
