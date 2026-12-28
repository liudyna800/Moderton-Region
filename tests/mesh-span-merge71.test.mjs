import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:ms',plugins:[{name:'ms',resolveId(id){if(id==='virtual:ms')return id},load(id){if(id==='virtual:ms')return ['render-spans','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await bundle.generate({format:'esm'});
const {visibleSpans,visible,SPAN_VERTICES}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const vp=Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
function ref(spans,count) {
 const runs=[];let last;
 for(let i=0;i<spans.length;i+=6){
  if(!visible(vp,spans[i],spans[i+1],spans[i+2],spans[i+3],spans[i+4],spans[i+5]))continue;
  const at=i/6*SPAN_VERTICES,n=Math.min(SPAN_VERTICES,count-at);
  if(last&&last.at+last.count===at)last.count+=n;
  else runs.push(last={at,count:n});
 }
 while(runs.length>12){
  let best=0,gap=Infinity;
  for(let i=0;i+1<runs.length;i++){
   const d=runs[i+1].at-runs[i].at-runs[i].count;
   if(d<gap){gap=d;best=i;}
  }
  const a=runs[best],b=runs[best+1];a.count=b.at+b.count-a.at;runs.splice(best+1,1);
 }
 const submitted=runs.reduce((n,r)=>n+r.count,0);
 return runs.length>1&&submitted>count*.8?[{at:0,count}]:runs;
}
function fixture(n,pattern){
 const spans=new Float32Array(n*6);
 for(let i=0;i<n;i++)spans.set(pattern(i)?[-.2,-.2,-.2,.2,.2,.2]:[4,-.2,-.2,4.4,.2,.2],i*6);
 return spans;
}
test('generic mesh span merging keeps exact draw ranges for fragmented ordinary geometry',()=>{
 let seed=71;
 const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
 for(const n of [1,13,33,64,128,257,1024])for(let t=0;t<12;t++){
  const spans=fixture(n,t===0?i=>i%2===0:()=>rnd()<t/12),count=n*SPAN_VERTICES-3;
  assert.deepEqual(visibleSpans(vp,spans,count),ref(spans,count));
 }
 const n=4096,spans=fixture(n,i=>i%2===0),count=n*SPAN_VERTICES;
 // 2,048 alternating visible runs, no changed geometry or submitted order.
 const old=()=>ref(spans,count),next=()=>visibleSpans(vp,spans,count);
 assert.deepEqual(next(),old());
 for(let i=0;i<8;i++){old();next();}
 const bench=fn=>{const t=performance.now();for(let i=0;i<25;i++)fn();return performance.now()-t;};
 const before=[],after=[];for(let i=0;i<3;i++){before.push(bench(old));after.push(bench(next));}
 const median=a=>a.sort((a,b)=>a-b)[1];
 console.log({spans:n,repeats:25,oldMs:median(before),newMs:median(after)});
});
