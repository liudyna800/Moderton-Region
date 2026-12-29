import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url).pathname;
const bu=await rolldown({input:'virtual:range',plugins:[{name:'range',resolveId:id=>id==='virtual:range'?id:null,load:id=>id==='virtual:range'?['render-spans.ts','math.ts'].map(p=>'export * from '+JSON.stringify(root+p)).join(';'):null}]});
const {output}=await bu.generate({format:'esm'});
const {visibleStatic,visible,boxVisibility,lookTo,mul,perspective,ortho}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const id=Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
const clip=x=>Float32Array.of(x-.1,-.1,-.1,x+.1,.1,.1);
const range=(k,x)=>({nearAt:k*24,nearCount:24,farAt:k*12,farCount:12,nearClip:clip(x),farClip:clip(x)});
function old(vp,ranges,far,at,count){
 const runs=[];let last,submitted=0;
 for(const r of ranges){
  const n=far?r.farCount:r.nearCount;if(!n)continue;
  const b=far?r.farClip:r.nearClip;
  if(b&&!visible(vp,b[0],b[1],b[2],b[3],b[4],b[5]))continue;
  const pos=far?r.farAt:r.nearAt;submitted+=n;
  if(last&&last.at+last.count===pos)last.count+=n;else runs.push(last={at:pos,count:n});
 }
 return runs.length>12||runs.length>1&&submitted>count*.8?[{at,count}]:runs;
}
test('a fragmented ordinary static batch stops scanning at the thirteenth visible run',()=>{
 let reads=0;
 const rows=Array.from({length:540},(_,k)=>new Proxy(range(k,k%2?5:0),{get(o,p){if(p==='nearClip')reads++;return o[p]}}));
 assert.deepEqual(visibleStatic(id,rows,false,0,540*24),[{at:0,count:540*24}]);
 assert.equal(reads,25);
});
test('exact draw ranges match prior ordering, fallback and camera clipping',()=>{
 const cameras=[id,mul(ortho(80,30,1,200),lookTo([0,30,0],[0,-1,.01])),mul(perspective(1.2,1.6,.1,300),lookTo([10,10,20],[0,-.2,-1]))];
 let n=0;
 for(let seed=0;seed<400;seed++){
  const rows=Array.from({length:seed%3?31:540},(_,k)=>range(k,Math.sin(k*19.1+seed)*70));
  for(const vp of cameras)for(const far of [true,false]){
   const count=rows.length*(far?12:24);
   assert.deepEqual(visibleStatic(vp,rows,far,0,count),old(vp,rows,far,0,count));n++;
  }
 }
 console.log({exact:n});
});
if(process.env.STATIC81_BENCH==='1')test('ordinary facade batch CPU benchmark',()=>{
 for(const size of [16,80,540]){
 const rows=Array.from({length:size},(_,k)=>range(k,k%2?5:0));
 for(let k=0;k<500;k++){old(id,rows,false,0,size*24);visibleStatic(id,rows,false,0,size*24)}
 const a=[],b=[];
 for(let i=0;i<9;i++)for(const current of i%2?[true,false]:[false,true]){
 const f=current?visibleStatic:old,planes=boxVisibility(id),t=performance.now();let sum=0;
 for(let j=0;j<10000;j++)sum+=f(id,rows,false,0,size*24,planes).length;
 (current?b:a).push(performance.now()-t);assert.ok(sum>0);
 }
 a.sort((x,y)=>x-y);b.sort((x,y)=>x-y);console.log({size,old:a[4],fixed:b[4],saving:100*(1-b[4]/a[4])});
 }
});
