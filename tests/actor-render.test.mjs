import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const root = new URL('../web/src/', import.meta.url);
const b = await rolldown({ input: 'virtual:actor-render',
  plugins: [{ name: 'actor-test', resolveId(id) { if (id === 'virtual:actor-render') return id; }, load(id) { if (id === 'virtual:actor-render') return ['actor-render','models','math','protocol'].map(f => 'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'); } }] });
const {output}=await b.generate({format:'esm'});
const {indexActorVertices,ActorBatch,person,personFar,car,ortho,lookTo,mul,perspective,HEADER,AGENT_WORDS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('indexed civilian actors reconstruct every original attribute bit and triangle in order', () => {
  for (const [name, model] of [['person',person()], ['personFar',personFar()], ['car',car()]]) {
    const original = new Float32Array(model.data), packed = indexActorVertices(original);
    assert.ok(packed); assert.equal(packed.indices.length, model.count);
    const a = new Uint32Array(original.buffer), b = new Uint32Array(packed.vertices.buffer);
    let cache = [], misses = 0; // representative 16-entry LRU post-transform cache
    for (let i = 0; i < packed.indices.length; i++) {
      const k = packed.indices[i], at = cache.indexOf(k);
      if (at < 0) misses++; else cache.splice(at, 1);
      cache.unshift(k); if (cache.length > 16) cache.pop();
      for (let j = 0; j < 8; j++) assert.equal(b[k*8+j], a[i*8+j]);
    }
    assert.ok(misses < model.count * .8);
    console.log(name, { originalVertices: model.count, uniqueVertices: packed.vertices.length/8, simulatedVertexInvocations: misses });
  }
});

function frame(counts) {
  const n=counts.reduce((a,b)=>a+b,0), a=new Uint32Array(HEADER+n*AGENT_WORDS), f=new Float32Array(a.buffer), m=new Float32Array(4*n);
  a.set(counts,4);
  for(let k=0;k<n;k++){
    const i=HEADER+k*AGENT_WORDS;
    f[i]=(k%81)*8-320; f[i+1]=Math.floor(k/81)*8-320;
    f[i+2]=f[i]+1;f[i+3]=f[i+1]-.5;
    a[i+4]=0xf0000000+k;a[i+5]=0xc0ffffff-k;
    for(let j=0;j<4;j++)m[k*4+j]=k*.125+j;
  }
  return [a,m];
}
test('main and shadow frusta retain intersecting animated bounds, class order and exact metadata',()=>{
  const [a,m]=frame([2200,3200,980,1]), f=new Float32Array(a.buffer), p=new ActorBatch();
  const vp=mul(ortho(96,72,.1,100),lookTo([0,50,0],[0,-1,0],[0,0,-1]));
  p.select(a,m,vp,.5,1,()=>0,[0,1,2,3]);
  assert.ok(p.total>0&&p.total<400);
  let expected=[];
  for(let k=0;k<6380;k++){
    const j=HEADER+k*AGENT_WORDS,x=(f[j]+f[j+2])/2,z=(f[j+1]+f[j+3])/2,r=k>=5400?3.4:3.9;
    if(Math.abs(x)<=48+r&&Math.abs(z)<=36+r)expected.push(k);
  }
  assert.equal(p.total,expected.length);
  for(let n=0;n<expected.length;n++){
    const i=expected[n];
    assert.deepEqual(p.words.slice(n*AGENT_WORDS,(n+1)*AGENT_WORDS),a.slice(HEADER+i*AGENT_WORDS,HEADER+(i+1)*AGENT_WORDS));
    assert.deepEqual(p.motion.slice(n*4,(n+1)*4),m.slice(i*4,(i+1)*4));
  }
  assert.ok(p.changed);p.select(a,m,vp,.5,1,()=>0,[0,1,2,3]);assert.equal(p.changed,false);
  p.invalidate();p.select(a,m,vp,.5,1,()=>0,[0,1,2,3]);assert.equal(p.changed,true);
  const shadow=new ActorBatch();shadow.select(a,m,vp,.5,1,()=>0,[2,3]);assert.equal(shadow.counts[0]+shadow.counts[1],0);
  assert.equal(shadow.total,p.counts[2]); assert.equal(p.total,expected.length);
  // Same scene from a different camera; stale selection must not hide newly visible citizens.
  const shifted=mul(ortho(96,72,.1,100),lookTo([180,50,0],[0,-1,0],[0,0,-1]));
  p.select(a,m,shifted,.5,1,()=>0,[0,1,2,3]);assert.ok(p.changed);
});

test('spheres crossing near/view edges survive, including enlarged pixel people',()=>{
  const [a,m]=frame([4,0,1]),f=new Float32Array(a.buffer),p=new ActorBatch();
  const vp=mul(perspective(Math.PI/2,1,.1,100),lookTo([0,0,0],[0,0,-1]));
  const points=[[0,.1],[11,-10],[16,-10],[50,-10],[12,-10]];
  for(let k=0;k<points.length;k++){const i=HEADER+k*AGENT_WORDS,[x,z]=points[k];f[i]=f[i+2]=x;f[i+1]=f[i+3]=z;}
  p.select(a,m,vp,.5,1.6,()=>0,[0,1,2]);
  assert.deepEqual(Array.from(p.counts),[3,0,1]);
  p.select(a,m,vp,.5,1,()=>0,[0,1,2]);
  assert.deepEqual(Array.from(p.counts),[2,0,1]);
});

test('unchanged actor snapshot, camera, interpolation and terrain avoid all ground samples; every changed input invalidates',()=>{
  const [a,m]=frame([2200,3200,980,0]), batch=new ActorBatch();
  const vp=mul(ortho(96,72,.1,100),lookTo([0,50,0],[0,-1,0],[0,0,-1]));
  let groundCalls=0;
  const ground=()=>{groundCalls++;return 0;};
  const select=()=>batch.select(a,m,vp,.5,1,ground,[0,1,2]);
  select();assert.equal(groundCalls,6380);
  const expected=batch.words.slice(0,batch.total*AGENT_WORDS);
  groundCalls=0;
  for(let i=0;i<60;i++)select();
  assert.equal(groundCalls,0);assert.equal(batch.changed,false);
  assert.deepEqual(batch.words.slice(0,batch.total*AGENT_WORDS),expected);
  vp[12]+=.1;select();assert.equal(groundCalls,0);
  batch.invalidate();select();assert.equal(groundCalls,6380);
  batch.select(a,m,vp,.7,1,ground,[0,1,2]);assert.equal(groundCalls,12760);
  batch.select(a,m,vp,.7,1.6,ground,[0,1,2]);assert.equal(groundCalls,12760);
  batch.select(a,m,vp,.7,1.6,ground,[2]);assert.equal(groundCalls,12760);
  const motion=m.slice();motion[0]+=2;
  batch.select(a,motion,vp,.7,1.6,ground,[2]);assert.equal(groundCalls,12760);
  console.log({actors:6380,oldUnchangedGroundSamplesPer60Frames:6380*60,newUnchangedGroundSamplesPer60Frames:0});
});

test('changing camera and interpolation reuses exact terrain samples for stationary citizens',()=>{
  const [a,m]=frame([2200,3200,980,0]),f=new Float32Array(a.buffer),batch=new ActorBatch();
  let calls=0, moving=0;
  for(let k=0;k<6380;k++){const i=HEADER+k*AGENT_WORDS;if(k%5){f[i+2]=f[i];f[i+3]=f[i+1];}else moving++;}
  const elevation=(x,z)=>Math.sin(x*.02)*8+Math.cos(z*.031)*3;
  const ground=(x,z)=>{calls++;return elevation(x,z);};
  const vp=mul(ortho(96,72,.1,100),lookTo([0,50,0],[0,-1,0],[0,0,-1]));
  batch.select(a,m,vp,0,1,ground,[0,1,2]);
  assert.equal(calls,6380);calls=0;
  for(let k=1;k<=10;k++){
    vp[12]+=.03; const alpha=k/10, fresh=new ActorBatch();
    batch.select(a,m,vp,alpha,1,ground,[0,1,2]);fresh.select(a,m,vp,alpha,1,elevation,[0,1,2]);
    assert.deepEqual(batch.counts,fresh.counts);
    assert.deepEqual(batch.words.slice(0,batch.total*AGENT_WORDS),fresh.words.slice(0,fresh.total*AGENT_WORDS));
    assert.deepEqual(batch.motion.slice(0,batch.total*4),fresh.motion.slice(0,fresh.total*4));
  }
  assert.equal(calls,moving*10);
  // Changed terrain or snapshot must not reuse old height cache.
  calls=0;batch.invalidate();batch.select(a,m,vp,1,1,ground,[0,1,2]);assert.equal(calls,6380);
  console.log({moving,stationary:6380-moving,oldGroundSamples:63800,newGroundSamples:moving*10});
});

test('dense and sparse civilian runs preserve every packed attribute and motion float bit',()=>{
  const [a,m]=frame([2200,3200,980,0]), f=new Float32Array(a.buffer), batch=new ActorBatch(), ground=()=>0;
  const visibleIndex=k=>k%73<15||k%73>=34&&k%73<59||k>=5400&&k%2===0;
  const vp=mul(ortho(96,72,.1,100),lookTo([0,50,0],[0,-1,0],[0,0,-1]));
  for(let k=0;k<6380;k++){
    const j=HEADER+k*AGENT_WORDS;
    f[j]=f[j+2]=visibleIndex(k)?0:250;f[j+1]=f[j+3]=0;
    m[k*4]=k%2?-0:0;m[k*4+1]=-.125*k;
  }
  const verify=(classes,all)=>{
    batch.select(a,m,vp,.5,1,ground,classes);
    const expected=[];for(let k=0;k<6380;k++)if(classes.includes(k<2200?0:k<5400?1:2)&&(all||visibleIndex(k)))expected.push(k);
    assert.equal(batch.total,expected.length);
    const packed=new Uint32Array(batch.motion.buffer), source=new Uint32Array(m.buffer);
    for(let n=0;n<expected.length;n++){
      const k=expected[n],at=HEADER+k*AGENT_WORDS;
      for(let j=0;j<AGENT_WORDS;j++)assert.equal(batch.words[n*AGENT_WORDS+j],a[at+j]);
      for(let j=0;j<4;j++)assert.equal(packed[n*4+j],source[k*4+j]);
    }
  };
  verify([0,1,2],false);verify([1,2],false);verify([0],false);
  for(let k=0;k<6380;k++){const j=HEADER+k*AGENT_WORDS;f[j]=f[j+2]=0;}
  batch.invalidate();verify([0,1,2],true);verify([2],true);
  verify([0,1,2],true);
  batch.select(a,m,vp,.5,1,ground,[0,1,2]);assert.equal(batch.changed,false);
});

test('shared scalar plane coefficients retain exact reference selection across crowded cameras',()=>{
  const [a,m]=frame([2200,3200,980,0]), f=new Float32Array(a.buffer), batch=new ActorBatch();
  let seed=0x8421;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let k=0;k<6380;k++){
    const j=HEADER+k*AGENT_WORDS;f[j]=(rnd()-.5)*500;f[j+1]=(rnd()-.5)*500;
    f[j+2]=f[j]+(rnd()-.5)*2;f[j+3]=f[j+1]+(rnd()-.5)*2;
  }
  const ground=(x,z)=>Math.sin(x*.02)*8+Math.cos(z*.031)*3;
  for(let k=0;k<24;k++){
    const alpha=rnd(),big=k%2?1:1.6,angle=rnd()*Math.PI*2;
    const vp=mul(k%2?ortho(80+k*14,60+k*14,.1,400):perspective(.7+rnd(),1.4,.1,400),
      lookTo([(rnd()-.5)*200,40+rnd()*80,(rnd()-.5)*200],[Math.cos(angle),-.65,Math.sin(angle)]));
    const classes=k%3===0?[2]:k%3===1?[0,1,2]:[1];
    batch.select(a,m,vp,alpha,big,ground,classes);
    const p=[];
    for(let l=0;l<6;l++){const j=l>>1,s=l&1?-1:1, nx=vp[3]+s*vp[j],ny=vp[7]+s*vp[4+j],nz=vp[11]+s*vp[8+j],d=Math.hypot(nx,ny,nz)||1;p.push([nx/d,ny/d,nz/d,(vp[15]+s*vp[12+j])/d]);}
    const expected=[];
    for(let i=0;i<6380;i++){
      const c=i<2200?0:i<5400?1:2;if(!classes.includes(c))continue;
      const j=HEADER+i*AGENT_WORDS,x=f[j]+(f[j+2]-f[j])*alpha,z=f[j+1]+(f[j+3]-f[j+1])*alpha,y=ground(x,z),r=c===2?3.4:3.5*big+.4;
      if(!p.some(q=>q[0]*x+q[1]*y+q[2]*z+q[3]<-r))expected.push(i);
    }
    assert.equal(batch.total,expected.length);
    for(let j=0;j<expected.length;j++){const i=expected[j];assert.deepEqual(batch.words.subarray(j*AGENT_WORDS,(j+1)*AGENT_WORDS),a.subarray(HEADER+i*AGENT_WORDS,HEADER+(i+1)*AGENT_WORDS));assert.deepEqual(batch.motion.subarray(j*4,j*4+4),m.subarray(i*4,i*4+4));}
  }
});

test('civilian mesh indexing retains exact bit patterns without per-vertex temporary views',()=>{
  const rows=[
    [0,0x80000000,0x7fc00001,0x7fc00002,0x7f800000,0xff800000,42,0xffffffff],
    [0x80000000,0,0x7fc00001,0x7fc00002,0x7f800000,0xff800000,42,0xffffffff],
    [0,0x80000000,0x7fc00001,0x7fc00002,0x7f800000,0xff800000,42,0xffffffff],
    [0,0x80000000,0x7fc00002,0x7fc00001,0x7f800000,0xff800000,42,0xffffffff],
  ];
  const prefix=(row)=>row.slice(0,7).reduce((h,v)=>Math.imul(h^v,16777619),2166136261);
  // Construct a distinct row with an exactly equal 32-bit hash.
  const collision=rows[0].slice();collision[6]=43;collision[7]=(prefix(rows[0])^rows[0][7]^prefix(collision))>>>0;
  rows.push(collision,rows[0],collision);
  const bits=Uint32Array.from(rows.flat()), input=new Float32Array(bits.buffer);
  const subarray=Uint32Array.prototype.subarray;
  let views=0,packed;
  try{
    Uint32Array.prototype.subarray=function(...args){views++;return subarray.apply(this,args);};
    packed=indexActorVertices(input);
  }finally{Uint32Array.prototype.subarray=subarray;}
  assert.deepEqual(Array.from(packed.indices),[0,1,0,2,3,0,3]);
  const raw=new Uint32Array(packed.vertices.buffer,packed.vertices.byteOffset,packed.vertices.length);
  assert.deepEqual(Array.from(raw),[...rows[0],...rows[1],...rows[3],collision].flat());
  assert.equal(views,0);
});
