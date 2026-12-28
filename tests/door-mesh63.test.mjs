import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:door-mesh63',plugins:[{name:'door-mesh63',resolveId:id=>id==='virtual:door-mesh63'?id:null,load:id=>id==='virtual:door-mesh63'?['interior','mesh','door-mesh','renderer','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,MeshWriter,DoorMesh,Renderer,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function tower(side=0,slot=17){
 const w=2,d=2,floors=18,n=w*d*4*floors;
 return {slot,handle:slot+1,kind:40,style:2,x:4+slot,z:6,w,d,floors,side,seed:19+slot,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};
}
function direct(sources){
 const m=new MeshWriter();for(const s of sources)s.interior.writeLeaves(m,s.leaves);return m.data();
}
test('all visible windows of 18-storey housing preserve exact door geometry and partial upload bytes',()=>{
 let totalLeaves=0,windows=0;
 for(let side=0;side<4;side++){
  const b=tower(side),i=Interior.of(b),mesh=new DoorMesh();
  let gpu=new Uint8Array();
  const apply=(p)=>{
   if(p.full)gpu=p.bytes.slice();
   else for(const r of p.ranges)gpu.set(p.bytes.subarray(r.at,r.at+r.length),r.at);
  };
  for(let from=-1;from<18;from++){
   const leaves=i.leaves(from,from+2),sources=[{interior:i,leaves}];
   assert.ok(leaves.length);
   totalLeaves+=leaves.length;windows++;
   const first=mesh.update(sources);assert.ok(first.full);apply(first);assert.deepEqual(gpu,direct(sources));
   const same=mesh.update(sources);assert.equal(same.full,false);assert.equal(same.ranges.length,0);assert.deepEqual(gpu,direct(sources));
   const target=leaves[Math.floor(leaves.length/2)];
   for(const openness of [.125,.45,.91,1,0]){
    target.open=openness;const local=mesh.update(sources);
    assert.equal(local.full,false);assert.equal(local.ranges.length,1);assert.ok(local.ranges[0].length<gpu.length);
    apply(local);assert.deepEqual(gpu,direct(sources));
   }
  }
  // A replacement snapshot with the same floor count and an empty view
  // are both invalidation boundaries, never leave old packed door vertices.
  const replacement=new Interior({...b,seed:b.seed+1}),sources=[{interior:replacement,leaves:replacement.leaves(3,5)}];
  const repl=mesh.update(sources);assert.ok(repl.full);apply(repl);assert.deepEqual(gpu,direct(sources));
  assert.equal(mesh.update([]).bytes.length,0);mesh.clear();
 }
 console.log({windows,totalLeaves});
});
test('stationary tall housing doors submit zero upload bytes after warm-up while one hinge updates only its range',()=>{
 const i=Interior.of(tower()),leaves=i.leaves(9,11),sources=[{interior:i,leaves}],mesh=new DoorMesh(),first=mesh.update(sources),frames=240;
 let bytes=first.bytes.length,actualWrites=1;
 for(let k=0;k<frames;k++){
  if(k%24===0)leaves[2].open=(k%48?0:1);
  const p=mesh.update(sources);assert.equal(p.full,false);
  for(const r of p.ranges){bytes+=r.length;actualWrites++;}
 }
 const original=first.bytes.length*(frames+1);
 assert.ok(bytes*20<original);
 console.log({doors:leaves.length,vertices:first.bytes.length/32,frames,baselineUploadBytes:original,cachedUploadBytes:bytes,writes:actualWrites});
});
test('drawLeaves retains GPU door storage and streams task props separately',()=>{
 const b=tower(),i=Interior.of(b),from=9,cache=new DoorMesh(),uploads=[],draws=[],buffers=new Map(),gl={
  ARRAY_BUFFER:1,TRIANGLES:4,DYNAMIC_DRAW:5,STREAM_DRAW:6,
  bound:null,createBuffer(){return {};},bindVertexArray(){},
  bindBuffer(_,buffer){this.bound=buffer;},
  bufferData(_,bytes){const copy=new Uint8Array(bytes);buffers.set(this.bound,copy);uploads.push({buf:this.bound,bytes:copy.length,full:true});},
  bufferSubData(_,offset,bytes,at,length){buffers.get(this.bound).set(bytes.subarray(at,at+length),offset);uploads.push({buf:this.bound,bytes:length,full:false});},
  drawArrays(_,at,count){draws.push(count);}
 };
 const occupant={swing(){},writeTaskProps(m){m.slot=b.slot;m.box(1,2,3,2,3,4,0x123456,12);}};
 const r=Object.assign(Object.create(Renderer.prototype),{
  gl,writer:new MeshWriter(),rooms:new Map([[b.slot,{b,from}]]),doorMesh:cache,leafVbo:null,leafVao:null,taskPropVbo:null,taskPropVao:null,
  occupantGroups:new Map([[b.slot,occupant]]),noOccupants:new Occupants(),lapse:.1,clock:0,shut:new Set(),
  programs:{building:{use(){}}},buildingVao(){return {};},hud:{draws:0,triangles:0}
 });
 const cam={mode:'free',eye:[0,0,0]};r.drawLeaves(cam);
 assert.equal(draws.length,2);assert.equal(uploads.length,2);assert.deepEqual(buffers.get(r.leafVbo),direct([{interior:i,leaves:i.leaves(from,from+2)}]));
 uploads.length=0;draws.length=0;r.drawLeaves(cam);assert.equal(draws.length,2);assert.equal(uploads.length,1);assert.equal(uploads[0].buf,r.taskPropVbo);
 const leaf=i.leaves(from,from+2)[0];leaf.open=.7;uploads.length=0;r.drawLeaves(cam);
 assert.equal(uploads.length,2);assert.equal(uploads[0].buf,r.leafVbo);assert.equal(uploads[0].full,false);
 assert.deepEqual(buffers.get(r.leafVbo),direct([{interior:i,leaves:i.leaves(from,from+2)}]));
 r.rooms.clear();r.drawLeaves(cam);r.rooms.set(b.slot,{b,from});uploads.length=0;r.drawLeaves(cam);assert.equal(uploads[0].full,true);
});
