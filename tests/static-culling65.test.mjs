import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:cull',plugins:[{name:'cull',resolveId(id){if(id==='virtual:cull')return id},load(id){if(id==='virtual:cull')return ['static-culling','math','street'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await bundle.generate({format:'esm'});
const {propSpans,streetSpans,visibleProps,visibleStreets,visible,perspective,lookTo,mul,writeStreets}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

// Reference for the previous version; allocation-heavy callback and subarray code.
function bounds(count,span,visit){
 const out=new Float32Array(Math.ceil(count/span)*6);
 for(let at=0,j=0;at<count;at+=span,j+=6){
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let k=at;k<Math.min(count,at+span);k++){
   const [x,y,z,X,Y,Z]=visit(k);
   x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z);
   x1=Math.max(x1,X);y1=Math.max(y1,Y);z1=Math.max(z1,Z);
  }
  out.set([x0-.05,y0-.05,z0-.05,x1+.05,y1+.05,z1+.05],j);
 }
 return out;
}
function refProps(data,radius){return bounds(data.length/12,16,k=>{const at=k*12,x=data[at],y=data[at+1],z=data[at+2],r=radius*Math.max(Math.abs(data[at+4]),Math.abs(data[at+5]),Math.abs(data[at+6]))*1.03;return [x-r,y-r,z-r,x+r,y+r,z+r];})}
function refStreet(data){return bounds(data.length/6,768,k=>{const i=k*6,x=data[i],y=data[i+1],z=data[i+2];return [x,y,z,x,y,z];})}
function refRuns(vp,spans,span,count){
 const out=[];let last;
 for(let i=0;i<spans.length;i+=6){
  const b=spans.subarray(i,i+6);
  if(b.every(Number.isFinite)&&!visible(vp,...b))continue;
  const at=i/6*span,n=Math.min(span,count-at);
  if(last&&last.at+last.count===at)last.count+=n;else out.push(last={at,count:n});
 }
 while(out.length>8){
  let best=0,gap=Infinity;
  for(let i=0;i+1<out.length;i++){const d=out[i+1].at-out[i].at-out[i].count;if(d<gap){gap=d;best=i;}}
  const a=out[best],b=out[best+1];a.count=b.at+b.count-a.at;out.splice(best+1,1);
 }
 const submitted=out.reduce((n,r)=>n+r.count,0);
 return out.length>1&&submitted>count*.8?[{at:0,count}]:out;
}
const makeProps=n=>Float32Array.from({length:n*12},(_,i)=>Math.sin(i*.371)*70+i%19);
const vp=mul(perspective(1.05,1.6,.08,7000),lookTo([30,25,20],[0,-.1,1]));
test('static bounds and draw runs exactly match previous implementation including empty/tail/non-finite cases',()=>{
 for(const n of [0,1,15,16,17,1023,1024,1033]){
  const props=makeProps(n);
  if(n>20)props[20]=NaN;
  const a=propSpans(props,2.4),b=refProps(props,2.4);
  assert.deepEqual(a,b);
  assert.deepEqual(visibleProps(vp,a,n),refRuns(vp,b,16,n));
 }
 for(const n of [0,1,767,768,769,2401]){
  const st=Float32Array.from({length:n*6},(_,i)=>Math.sin(i*.371)*70+i%19);if(n>768)st[769]=Infinity;
  const a=streetSpans(st),b=refStreet(st);
  assert.deepEqual(a,b);
  assert.deepEqual(visibleStreets(vp,a,n),refRuns(vp,b,768,n));
 }
});
test('real raised street mesh reproduces identical bounds and draw runs without temporary arrays',()=>{
 const mesh=writeStreets((x,z)=>x%4===0||z%4===0?3|(31<<8):3,(x,z)=>Math.sin(x*.03)*2+Math.cos(z*.07)*.4,0,0,32);
 const a=streetSpans(mesh),b=refStreet(mesh);
 assert.deepEqual(Buffer.from(a.buffer),Buffer.from(b.buffer));
 assert.deepEqual(visibleStreets(vp,a,mesh.length/6),refRuns(vp,b,768,mesh.length/6));
 const props=makeProps(4096),pp=propSpans(props,2.4);
 assert.deepEqual(Buffer.from(pp.buffer),Buffer.from(refProps(props,2.4).buffer));
 // Each old per-item callback allocates one six-element array plus one
 // per-span array; neither is needed by the new direct scan.
 console.log({staticItems:mesh.length/6+4096,legacyTemporaryArrays:mesh.length/6+4096+Math.ceil(mesh.length/6/768)+Math.ceil(4096/16),currentTemporaryArrays:0});
 if(process.env.CULL_BENCH==='1'){
  const old=()=>{refStreet(mesh);refProps(props,2.4)},next=()=>{streetSpans(mesh);propSpans(props,2.4)};
  for(let i=0;i<25;i++){old();next();}
  const bench=fn=>{const start=performance.now();for(let i=0;i<150;i++)fn();return performance.now()-start};
  const before=[],after=[];for(let i=0;i<5;i++){if(i%2){after.push(bench(next));before.push(bench(old))}else{before.push(bench(old));after.push(bench(next))}}
  const median=a=>a.sort((a,b)=>a-b)[2];
  console.log({oldMs:median(before),newMs:median(after),rebuilds:150});
 }
});

test('fragmented static draw ranges preserve exact smallest-gap merges, including equal-gap ordering',()=>{
 const identity=Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
 let seed=812;
 const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
 const make=(n,pattern)=>Float32Array.from({length:n*6},(_,i)=>{
   const block=Math.floor(i/6),axis=i%6;
   const inside=pattern[block];
   return axis%3===0?(inside?-.2:3)+(axis>=3?.4:0):axis>=3?.2:-.2;
 });
 for(const n of [17,33,64,128,257,1024]){
   for(let trial=0;trial<8;trial++){
     const spans=make(n,Array.from({length:n},(_,i)=>trial===0?i%2===0:rnd()<.43));
     for(const span of [16,768]){
       const count=n*span-3;
       const fn=span===16?visibleProps:visibleStreets;
       assert.deepEqual(fn(identity,spans,count),refRuns(identity,spans,span,count));
     }
   }
 }
 // Deliberately fragmented bounds emulate alternating streets/props entering
 // and leaving the camera. Both paths now receive identical exact draw runs.
 const n=4096,spans=make(n,Array.from({length:n},(_,i)=>i%2===0)),count=n*16;
 const old=()=>{
   const out=[];let last;
   for(let i=0;i<spans.length;i+=6){
     const x0=spans[i],y0=spans[i+1],z0=spans[i+2],x1=spans[i+3],y1=spans[i+4],z1=spans[i+5];
     if(Number.isFinite(x0)&&Number.isFinite(y0)&&Number.isFinite(z0)&&Number.isFinite(x1)&&Number.isFinite(y1)&&Number.isFinite(z1)&&!visible(identity,x0,y0,z0,x1,y1,z1))continue;
     const at=i/6*16,n=Math.min(16,count-at);
     if(last&&last.at+last.count===at)last.count+=n;else out.push(last={at,count:n});
   }
   while(out.length>8){
     let best=0,gap=Infinity;
     for(let i=0;i+1<out.length;i++){
       const d=out[i+1].at-out[i].at-out[i].count;
       if(d<gap){gap=d;best=i;}
     }
     const a=out[best],b=out[best+1];a.count=b.at+b.count-a.at;out.splice(best+1,1);
   }
   const submitted=out.reduce((n,r)=>n+r.count,0);
   return out.length>1&&submitted>count*.8?[{at:0,count}]:out;
 };
 const next=()=>visibleProps(identity,spans,count);
 assert.deepEqual(next(),old());
 for(let i=0;i<12;i++){old();next();}
 const time=fn=>{const start=performance.now();for(let i=0;i<25;i++)fn();return performance.now()-start;};
 const before=[],after=[];
 for(let i=0;i<3;i++){before.push(time(old));after.push(time(next));}
 const median=v=>v.sort((a,b)=>a-b)[1];
 console.log({fragmentedSpans:n,runsBeforeMerge:n/2,repeats:25,oldMs:median(before),newMs:median(after)});
});
