import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
globalThis.matchMedia ??= () => ({ matches: false });
const bundle = await rolldown({ input: new URL('../web/src/renderer.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { Renderer } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

const N = 32, STRIDE = 12;
function fixture(per = 1) {
  let bound, texture = null, buffers = new Map(), textures = [];
  const stat = { uploads: 0, bytes: 0, creates: 0, deletes: 0 };
  const reset = () => { stat.uploads=stat.bytes=stat.creates=stat.deletes=0; textures.length=0; };
  const gl = {
    ARRAY_BUFFER: 1, STATIC_DRAW: 2, FLOAT: 3, TEXTURE_2D: 4, UNPACK_ALIGNMENT: 5,
    RGBA_INTEGER: 6, UNSIGNED_BYTE: 7, RED: 8,
    createBuffer() { stat.creates++; const b={}; buffers.set(b,null); return b; },
    deleteBuffer(b) { stat.deletes++; buffers.delete(b); },
    createVertexArray() { stat.creates++; return {}; },
    deleteVertexArray() { stat.deletes++; },
    bindBuffer(_,b) { bound=b; },
    bufferData(_,x) { stat.uploads++; stat.bytes+=x.byteLength; buffers.set(bound,x.slice()); },
    bindVertexArray() {}, enableVertexAttribArray() {}, vertexAttribPointer() {}, vertexAttribDivisor() {},
    pixelStorei() {}, bindTexture(_,t) { texture=t; },
    texSubImage2D(...args) { textures.push([texture,args[2],args[3],args[8].byteLength]); }
  };
  const size=per*N, cells=new Uint32Array(size*size), heights=new Float32Array((size+1)**2);
  const chunks=Array.from({length:per*per},(_,i)=>({x:i%per,z:Math.floor(i/per),lo:0,hi:0,street:null,props:[],propsDirty:true,streetDirty:true,received:false}));
  const r=Object.create(Renderer.prototype);
  Object.assign(r,{gl,per,size,cells,heights,chunks,cellTex:'cells',heightTex:'heights',
    models:Object.fromEntries(['broadleaf','conifer','lamp','signal','chunk','broadleafFar','coniferFar'].map((name)=>[name,{name,count:6,vbo:{}}])),
    ground:(x,z)=>{
      const gx=Math.min(size-0.001,Math.max(0,x/12)),gz=Math.min(size-0.001,Math.max(0,z/12));
      const xi=Math.floor(gx),zi=Math.floor(gz),fx=gx-xi,fz=gz-zi,w=size+1;
      const a=heights[zi*w+xi],b=heights[zi*w+xi+1],c=heights[(zi+1)*w+xi],d=heights[(zi+1)*w+xi+1];
      return fx>=fz?a+(b-a)*fx+(d-b)*fz:a+(d-c)*fx+(c-a)*fz;
    }
  });
  const packet=(world,high,ids=chunks.map((_,i)=>i))=>{
    const d=new Uint32Array(1+ids.length*(1+N*N+(N+1)**2)), f=new Float32Array(d.buffer);
    d[0]=ids.length;let at=1;
    for(const i of ids){
      const {x,z}=chunks[i];d[at++]=i;
      for(let y=0;y<N;y++)for(let u=0;u<N;u++)d[at++]=world[(z*N+y)*size+x*N+u];
      for(let y=0;y<=N;y++)for(let u=0;u<=N;u++)f[at++]=high[(z*N+y)*(size+1)+x*N+u];
    }
    return d;
  };
  const rebuild=(ids=chunks.map((_,i)=>i))=>{for(const i of ids)if(chunks[i].propsDirty||chunks[i].streetDirty)r.buildProps(chunks[i]);};
  const snapshot=()=>chunks.map(c=>({street:c.street?buffers.get(c.street.vbo):null,props:c.props.map(p=>({name:p.model.name,data:buffers.get(p.vbo)}))}));
  return {r,stat,reset,textures,chunks,packet,rebuild,snapshot,size};
}
function populated(size){
  const world=new Uint32Array(size*size).fill(3), high=new Float32Array((size+1)**2).fill(4);
  for(let z=0;z<size;z++)for(let x=0;x<size;x++) {
    if(z%8===4||x%8===4) world[z*size+x] = 3 | ((z%8===4&&x%8===4?31:z%8===4?26:21)<<8);
    else if((x+z)%3===0) world[z*size+x]=4;
  }
  return {world,high};
}
test('rubble-only update retains identical pavement, trees, and lamp buffers; complete visual byte output matches clean rebuild',()=>{
  const v=fixture(), {world,high}=populated(v.size);
  v.r.applyChunks(v.packet(world,high));v.rebuild();
  const before=v.chunks[0].street, propBefore=new Map(v.chunks[0].props.map(p=>[p.model.name,p.vbo]));
  v.reset();
  // No changed bytes: no WebGL calls or dirty geometry.
  v.r.applyChunks(v.packet(world,high));v.rebuild();
  assert.equal(v.textures.length,0);assert.equal(v.stat.uploads,0);assert.equal(v.stat.creates,0);
  // Protected terrain had no trees. Its replacement adds the rubble batch without changing others.
  const cell=1*32+1; world[cell]=3|(64<<8);v.r.applyChunks(v.packet(world,high));v.rebuild();
  v.reset();world[cell]=8;
  v.r.applyChunks(v.packet(world,high));v.rebuild();
  assert.equal(v.textures.length,1);assert.equal(v.textures[0][0],'cells');
  assert.equal(v.chunks[0].street,before);assert.equal(v.stat.uploads,1);
  assert.equal(v.stat.creates,2);assert.equal(v.stat.deletes,0);
  for(const p of v.chunks[0].props)if(p.model.name!=='chunk')assert.equal(p.vbo,propBefore.get(p.model.name));
  assert.equal(v.chunks[0].props.find(p=>p.model.name==='chunk').count,26);
  const fresh=fixture();fresh.r.applyChunks(fresh.packet(world,high));fresh.rebuild();
  assert.deepEqual(v.snapshot(),fresh.snapshot());
});
test('road and shared terrain corner invalidation keeps previously cached geometry identical to a full rebuild',()=>{
  const v=fixture(2), {world,high}=populated(v.size);
  v.r.applyChunks(v.packet(world,high));v.rebuild();
  // Road crossing a chunk border is removed; endcap on its neighbour must update.
  world[4*v.size+32]=8;
  // Vertex exactly on both chunk borders changes ground elevations.
  high[32*(v.size+1)+32]=7;
  v.r.applyChunks(v.packet(world,high));v.rebuild();
  const fresh=fixture(2);fresh.r.applyChunks(fresh.packet(world,high));fresh.rebuild();
  assert.deepEqual(v.snapshot(),fresh.snapshot());
});
test('changing rubble across 24 frames avoids unrelated street and prop GPU work',()=>{
  const a=fixture(),b=fixture(),{world,high}=populated(a.size);
  const cell=1*32+1; world[cell]=3|(64<<8);
  for(const v of [a,b]){v.r.applyChunks(v.packet(world,high));v.rebuild();v.reset();}
  const baseline=structuredClone(world);
  let fast=0,full=0;
  for(let k=0;k<24;k++){
    world[cell]=k%2?baseline[cell]:8;
    let t=performance.now();a.r.applyChunks(a.packet(world,high));a.rebuild();fast+=performance.now()-t;
    t=performance.now();b.r.applyChunks(b.packet(world,high));b.r.freeProps(b.chunks[0]);b.chunks[0].propsDirty=true;b.chunks[0].streetDirty=true;b.rebuild();full+=performance.now()-t;
  }
  assert.deepEqual(a.snapshot(),b.snapshot());
  assert.ok(a.stat.bytes < b.stat.bytes*.1,'GPU upload bytes must drop at least 90%');
  assert.ok(a.stat.creates < b.stat.creates*.2,'avoid recreating unrelated GL resources');
  console.log({iterations:24,incrementalUploadBytes:a.stat.bytes,fullUploadBytes:b.stat.bytes,incrementalGLObjects:a.stat.creates,fullGLObjects:b.stat.creates,incrementalCpuMs:fast.toFixed(1),fullCpuMs:full.toFixed(1)});
});
