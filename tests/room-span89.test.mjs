import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:room',plugins:[{name:'room',resolveId(id){if(id==='virtual:room')return id},load(id){if(id==='virtual:room')return ['render-spans','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await b.generate({format:'esm'});
const {visibleSpans,visible,mergeDrawRanges,SPAN_VERTICES,perspective,lookTo,mul}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function reference(vp,spans,count){
 const runs=[];let last;
 for(let i=0;i<spans.length;i+=6){
  if(!visible(vp,...spans.subarray(i,i+6)))continue;
  const at=i/6*SPAN_VERTICES,n=Math.min(SPAN_VERTICES,count-at);
  if(last&&last.at+last.count===at)last.count+=n;
  else runs.push(last={at,count:n});
 }
 mergeDrawRanges(runs,12);
 const submitted=runs.reduce((sum,r)=>sum+r.count,0);
 return runs.length>1&&submitted>count*.8?[{at:0,count}]:runs;
}
test('room span visibility preserves exact draw ranges at every threshold and on nonfinite/signed-zero inputs',()=>{
 const vp=mul(perspective(1.05,1.6,.08,7000),lookTo([20,15,20],[0,-.1,1]));
 for(const n of [1,23,47,48,49,64,256])for(const mode of [0,1,2]){
  const a=new Float32Array(n*6);
  for(let i=0;i<n;i++){
   const x=mode===0?20+(i%5-2)*.5:i%2?20:120,y=15,z=35+i%15;
   a.set([x,y,z,x+2,y+3,z+2],i*6);
  }
  if(mode===2&&n>5){a[3]=-0;a[5]=0;a[6]=NaN;a[12]=Infinity;a[18]=-Infinity;}
  const count=n*SPAN_VERTICES-3;
  assert.deepEqual(visibleSpans(vp,a,count),reference(vp,a,count));
 }
});
test('large interior visibility reads the camera planes once, not for each span',()=>{
 const vp=mul(perspective(1.05,1.6,.08,7000),lookTo([20,15,20],[0,-.1,1]));
 const n=256,a=new Float32Array(n*6);
 for(let i=0;i<n;i++)a.set([20,15,35,22,18,37],i*6);
 let reads=0;
 const tracked=new Proxy(vp,{get(target,key){if(typeof key==='string'&&/^\d+$/.test(key))reads++;return target[key];}});
 assert.deepEqual(visibleSpans(tracked,a,n*SPAN_VERTICES),reference(vp,a,n*SPAN_VERTICES));
 assert.equal(reads,48); // six planes, four sums of two matrix values
});
