import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia??=()=>({matches:false});
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:chunks',plugins:[{name:'chunks',resolveId:id=>id==='virtual:chunks'?id:null,load:id=>id==='virtual:chunks'?['chunk-view','renderer','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Renderer,ChunkView,visible,ortho,lookTo,mul}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function old(cells,s,eye,px,vp,shadow) {
 const rows=cells.map(c=>{const x0=c.x*s,z0=c.z*s;
  return {c,x0,z0,s,dist:px??Math.hypot(Math.max(x0-eye[0],0,eye[0]-x0-s),Math.max(z0-eye[2],0,eye[2]-z0-s),Math.max(0,eye[1]-c.hi)*.8)}});
 const filter=(m,main)=>rows.filter(({c,x0,z0})=>visible(m,x0,main?Math.min(c.lo,0):c.lo,z0,x0+s,c.hi+45,z0+s));
 return [filter(vp,true).sort((a,b)=>a.dist-b.dist),filter(shadow,false)];
}
const top=(at,width=50)=>mul(ortho(width,width,.1,300),lookTo([at,100,at],[0,-1,0],[0,0,-1]));
test('chunk selection reuses unchanged eyes and independent shadows without touching terrain; motion, zoom, bounds and scene replacement match the old pass',()=>{
 const cache=new ChunkView(),makeCells=()=>{
  return Array.from({length:144},(_,i)=>({id:i,x:i%12,z:Math.floor(i/12),lo:Math.sin(i)*4,hi:10+15*Math.cos(i)}));
 };
 let cells=makeCells(),reads=0;
 const wrap=()=>cells.map(c=>new Proxy(c,{get(t,p){if(p==='hi'||p==='lo')reads++;return t[p];}}));
 let input=wrap(),vp=top(45),sun=top(65),eye=[55,80,50],px=null;
 for(let t=0;t<320;t++){
  if(t%9===0)vp.set(top(15+(t*11)%72,5+t%60));
  if(t%7===0)sun.set(top(10+(t*7)%70,16+t%60));
  if(t%3===0)eye[2]=70*Math.cos(t/25);
  if(t%13===0){cells[t%144].hi+=20;cache.invalidate();}
  if(t===111){cells=makeCells();input=wrap();}
  px=t%21<9?null:t%4===0?301:70;
  const [ref,refShadow]=old(cells,8,eye,px,vp,sun);
  const clean=a=>a.map(({c,x0,z0,s,dist})=>[c.id,x0,z0,s,dist]);
  const eyeRows=cache.select(input,8,vp,eye,px),shadowRows=cache.casters(sun);
  assert.deepEqual(clean(eyeRows),clean(ref));assert.deepEqual(clean(shadowRows),clean(refShadow));
  reads=0;assert.equal(cache.select(input,8,vp.slice(),[...eye],px),eyeRows);assert.equal(cache.casters(sun.slice()),shadowRows);assert.equal(reads,0);
 }
});
test('streaming extrema invalidate both passes even when the new shared height was written by the adjacent packet',()=>{
 let invalid=0;
 const cs=Array.from({length:4},(_,i)=>({x:i%2,z:i>>1,lo:0,hi:0,received:true}));
 const r=Object.assign(Object.create(Renderer.prototype),{size:64,per:2,chunks:cs,heights:new Float32Array(65*65),cells:new Uint32Array(64*64),chunkView:{invalidate:()=>invalid++},gl:{pixelStorei(){},bindTexture(){},texSubImage2D(){}}});
 function packet(id,v,n){const d=new Uint32Array(2+1024+1089);d[0]=1;d[1]=id;new Float32Array(d.buffer)[1026+n]=v;return d;}
 r.applyChunks(packet(0,0,32));assert.equal(invalid,0);
 r.applyChunks(packet(0,16,32));assert.equal(invalid,1);
 r.applyChunks(packet(1,16,0));assert.equal(invalid,2,'second box also records the new maximum');
 r.applyChunks(packet(1,16,0));assert.equal(invalid,2);
});
