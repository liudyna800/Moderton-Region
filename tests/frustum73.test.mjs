import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:frustum',plugins:[{name:'frustum',resolveId(id){if(id==='virtual:frustum')return id},load(id){if(id==='virtual:frustum')return ['static-culling','math','render-spans','street'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await bundle.generate({format:'esm'});
const {boxVisibility,visible,visibleProps,visibleStreets,propSpans,streetSpans,mergeDrawRanges,perspective,ortho,mul,lookTo,writeStreets}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const views=Array.from({length:12},(_,k)=>mul(k%2?ortho(160+k*24,120+k*13,.1,1600):perspective(1.05,1.6,.08,7000),lookTo([128+k*11,30+k*8,128-k*7],[Math.sin(k+.2),-.3,Math.cos(k+.2)])));
// Same scan and merging as 0.0.72; only matrix-plane extraction differs.
function oldRuns(vp,spans,span,count){
 const out=[];let last;
 for(let i=0;i<spans.length;i+=6){
  const x0=spans[i],y0=spans[i+1],z0=spans[i+2],x1=spans[i+3],y1=spans[i+4],z1=spans[i+5];
  if(Number.isFinite(x0)&&Number.isFinite(y0)&&Number.isFinite(z0)&&Number.isFinite(x1)&&Number.isFinite(y1)&&Number.isFinite(z1)&&!visible(vp,x0,y0,z0,x1,y1,z1))continue;
  const at=i/6*span,n=Math.min(span,count-at);
  if(last&&last.at+last.count===at)last.count+=n;else out.push(last={at,count:n});
 }
 mergeDrawRanges(out,8);
 const submitted=out.reduce((n,r)=>n+r.count,0);
 return out.length>1&&submitted>count*.8?[{at:0,count}]:out;
}
test('precomputed frustum exactly preserves the double-precision box predicate, including boundary and mutable source matrices',()=>{
 let checks=0;
 for(const vp of views){
  const box=boxVisibility(vp);
  for(let k=0;k<2000;k++){
   const x=64+Math.sin(k*1.91)*800,y=10+Math.sin(k*.33)*40,z=64+Math.cos(k*.59)*800;
   const b=[x,y,z,x+(k%8),y+(k%7),z+(k%15)];
   assert.equal(box(...b),visible(vp,...b));checks++;
  }
 }
 // A matrix whose plane sums cannot be represented exactly as float32.
 const vp=Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,2**-24,0,0,1]);
 const snap=boxVisibility(vp);
 for(const x of [-1-2**-23,-1-2**-24,-1,-1+2**-24,1-2**-24])assert.equal(snap(x,0,0,x,0,0),visible(vp,x,0,0,x,0,0));
 const old=vp.slice();vp[12]=100;
 assert.equal(snap(0,0,0,0,0,0),visible(old,0,0,0,0,0,0));
 assert.equal(boxVisibility(vp)(0,0,0,0,0,0),visible(vp,0,0,0,0,0,0));
 assert.notEqual(snap(0,0,0,0,0,0),boxVisibility(vp)(0,0,0,0,0,0));
 console.log({exactBoxChecks:checks+8});
});

test('large neutral district: streets and scenery preserve every draw range and non-finite fail-open behavior',()=>{
 const groups=[];
 for(let k=0;k<25;k++){
  const props=new Float32Array(1027*12),ox=k%5*96,oz=Math.floor(k/5)*96;
  for(let n=0;n<1027;n++)props.set([ox+n%32*3,0,oz+Math.floor(n/32)*3,0,1,1,1,0,0,0,0,1],n*12);
  if(k===4)props[13]=NaN;
  const roads=writeStreets((x,z)=>x%4===0||z%4===0?3|(31<<8):3,()=>2,Math.floor(ox/12),Math.floor(oz/12),8);
  groups.push([propSpans(props,2.4),props.length/12,streetSpans(roads),roads.length/6]);
 }
 let checks=0;
 for(const vp of views){const prepared=boxVisibility(vp);for(const [props,pc,roads,rc] of groups){
  assert.deepEqual(visibleProps(vp,props,pc,prepared),oldRuns(vp,props,16,pc));
  assert.deepEqual(visibleStreets(vp,roads,rc,prepared),oldRuns(vp,roads,768,rc));checks+=2;
 }}
 console.log({drawRangeChecks:checks,sceneryInstances:groups.reduce((s,g)=>s+g[1],0),streetVertices:groups.reduce((s,g)=>s+g[3],0)});
 if(process.env.FRUSTUM_BENCH==='1'){
  function run(next){let total=0;for(const vp of views){const prepared=boxVisibility(vp);for(const [props,pc,roads,rc] of groups){total+=(next?visibleProps(vp,props,pc,prepared):oldRuns(vp,props,16,pc)).length;total+=(next?visibleStreets(vp,roads,rc,prepared):oldRuns(vp,roads,768,rc)).length;}}return total;}
  for(let i=0;i<15;i++){run(false);run(true);}
  const old=[],next=[];
  for(let i=0;i<7;i++){for(const mode of i%2?[true,false]:[false,true]){const t=performance.now();let n=0;for(let j=0;j<30;j++)n+=run(mode);(mode?next:old).push(performance.now()-t);assert.ok(n>0);}}
  old.sort((a,b)=>a-b);next.sort((a,b)=>a-b);console.log({oldMs:old[3],newMs:next[3],speedup:old[3]/next[3],districtPasses:30*views.length});
 }
});
