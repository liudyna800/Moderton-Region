// The camera and its shadow may independently alternate compact and source
// instance buffers without an intervening simulation snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia ??=()=>({matches:false});
const root=new URL('../web/src/',import.meta.url);
const build=await rolldown({input:'virtual:actor-upload',plugins:[{name:'entry',resolveId(id){if(id==='virtual:actor-upload')return id;},load(id){if(id==='virtual:actor-upload')return ['renderer','actor-render','citizen-motion','math','protocol'].map(file=>'export * from '+JSON.stringify(new URL(file+'.ts',root).pathname)).join(';');}}]});
const {output}=await build.generate({format:'esm'});
const {Renderer,ActorBatch,CitizenMotion,ortho,lookTo,mul,HEADER,AGENT_WORDS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(){
  const r=Object.create(Renderer.prototype),uploads=[],draws=[],store=new Map();
  let bound,attrs={},actorClass;
  const gl={ARRAY_BUFFER:1,STREAM_DRAW:2,FLOAT:3,UNSIGNED_INT:4,TRIANGLES:5,
    bindBuffer(_,b){bound=b;},
    bufferData(_,v,usage,at=0,n=v.length-at){
      const bytes=new Uint32Array(v.buffer,v.byteOffset+at*4,n).slice();uploads.push(bound);store.set(bound,bytes);
    },
    vertexAttribPointer(a,_sz,_ty,_norm,_stride,at){attrs[a]=[bound,at/4];},
    vertexAttribIPointer(a,_sz,_ty,_stride,at){attrs[a]=[bound,at/4];},
    uniform3fv(){},vertexAttrib1f(){},createVertexArray(){return {};},bindVertexArray(){},
    enableVertexAttribArray(){},vertexAttribDivisor(){},
    drawArraysInstanced(_mode,_first,_vertices,n){
      const [words,at]=attrs[3],[motion,j]=attrs[6];assert.equal(attrs[4][0],words);
      assert.equal(attrs[4][1],at+4);assert.ok(store.get(words)?.length>=at+n*AGENT_WORDS);
      assert.ok(store.get(motion)?.length>=j+n*4);
      draws.push([actorClass,...Array.from({length:n},(_,k)=>[...store.get(words).subarray(at+k*AGENT_WORDS,at+(k+1)*AGENT_WORDS),...store.get(motion).subarray(j+k*4,j+(k+1)*4)])]);
    }};
  const p=()=>({use(){return this;},m(){return this;},f(){return this;},i(name,x){if(name==='u_class')actorClass=x;return this;},u(){return this;},loc(){return null;}});
  const eye=p(),shadow=p();
  Object.assign(r,{gl,flags:new Uint8Array(),ground:()=>0,big:1,alpha:.5,agentVbo:'full-w',motionVbo:'full-m',fleet:{apply(){}},citizenMotion:new CitizenMotion(),agentVaos:new Map(),modelAttribs(){},programs:{agentShadow:shadow},hud:{draws:0,triangles:0},models:Object.fromEntries(['person','personFar','car'].map(name=>[name,{count:3}])),actorPasses:['eye','shadow'].map(key=>({batch:new ActorBatch(),words:key+'-w',motion:key+'-m',uploaded:false}))});
  const snapshot=(tag)=>{
    const n=6,words=new Uint32Array(HEADER+n*AGENT_WORDS),f=new Float32Array(words.buffer);words.set([2,2,2],4);
    for(let i=0;i<n;i++){let o=HEADER+i*AGENT_WORDS;f[o]=f[o+2]=i*12;f[o+1]=f[o+3]=0;words[o+4]=0x100000+i;words[o+5]=(tag<<16)|i;}
    r.apply({words,flags:new Uint8Array(),fleet:new Float32Array(),ticks:1});return words;
  };
  const vp=(x,width)=>mul(ortho(width,160,.1,240),lookTo([x,80,0],[0,-1,0],[0,0,-1]));
  const draw=(p,v)=>{draws.length=0;r.drawAgents(p,v,0,[0,1,2]);return structuredClone(draws);};
  const expected=(words,selected)=>{const poses=new Uint32Array(r.actorMotion.buffer,r.actorMotion.byteOffset,r.actorMotion.length);
    return [0,1,2].map(cls=>[cls,...selected.filter(i=>(i>>1)===cls).map(i=>[...words.subarray(HEADER+i*AGENT_WORDS,HEADER+(i+1)*AGENT_WORDS),...poses.subarray(i*4,(i+1)*4)])]).filter(x=>x.length>1);};
  return {r,uploads,eye,shadow,snapshot,vp,draw,expected};
}

test('only draws needing the full snapshot upload it; offsets/pose bytes stay exact independently for eye and shadows',()=>{
  const {uploads,eye,shadow,snapshot,vp,draw,expected}=fixture();
  const a=snapshot(1),narrow=vp(0,4),all=vp(30,190);
  assert.deepEqual(uploads,[],'snapshots do not eagerly transfer unused instance data');
  assert.deepEqual(draw(eye,narrow),expected(a,[0]));
  assert.deepEqual(draw(shadow,narrow),expected(a,[0]));
  assert.deepEqual(uploads,['eye-w','eye-m','shadow-w','shadow-m']);
  assert.deepEqual(draw(shadow,all),expected(a,[0,1,2,3,4,5]));
  assert.deepEqual(draw(eye,all),expected(a,[0,1,2,3,4,5]));
  assert.deepEqual(uploads.slice(4),['full-w','full-m'],'first full draw uploads once across passes');
  uploads.length=0;
  snapshot(2); // Skipped snapshot is immediately superseded, as with worker catch-up.
  const c=snapshot(3);
  assert.deepEqual(draw(eye,vp(300,4)),[]);
  assert.deepEqual(uploads,[],'empty views and superseded frames never upload the full buffer');
  assert.deepEqual(draw(eye,narrow),expected(c,[0]));
  assert.deepEqual(draw(eye,all),expected(c,[0,1,2,3,4,5]));
  assert.deepEqual(uploads,['eye-w','eye-m','full-w','full-m']);
});

test('empty actor snapshots with other civilian records never enter the GPU instance streams',()=>{
  const {r,uploads,eye,shadow,vp,draw}=fixture();
  const words=new Uint32Array(HEADER+1536);
  words.fill(117,HEADER); // e.g. lighting / room records, not instances
  r.apply({words,flags:new Uint8Array(),fleet:new Float32Array(),ticks:0});
  assert.deepEqual(draw(eye,vp(10,50)),[]);assert.deepEqual(draw(shadow,vp(10,100)),[]);
  assert.deepEqual(uploads,[]);
});
