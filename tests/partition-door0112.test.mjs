import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const dir=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:partition-door',plugins:[{name:'fixture',resolveId:id=>id==='virtual:partition-door'?id:null,load:id=>id==='virtual:partition-door'?['interior','mesh','bake'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',dir).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const tint=hex=>((hex&255)<<16)|(hex&0xff00)|(hex>>>16);
const wood=new Set([0x8a5f3c,0xb98a5a].map(tint));
function b(seed,side,kind){const floors=kind===40?18:3,n=4*4*floors;return {slot:7,handle:1048583,kind,style:kind===40?2:1,w:2,d:2,floors,side,seed,x:4,z:4,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),scars:new Uint8Array(n),glass:new Uint8Array(n)};}
function find(side,dir,kind=34,floor=1) {
 // A pre-authored layout in each state, not a simulated incident.
 for(let seed=1;seed<24;seed++){
  const home=b(seed,side,kind),base=Interior.of(home);
  for(const l of base.leaves(floor,floor).filter(l=>!l.front&&l.side===dir)){
   const w={...home,scars:home.scars.slice(),hurt:true};
   w.scars[16*l.floor+l.cell]=64;
   const i=Interior.of(w);
   if(i.wallDamage(l.cell,l.floor,l.side)!=='bow')continue;
   const t=i.floor(l.floor).tears.find(t=>t.cell===l.cell&&t.side===l.side);
   if(t)return {home,base,l,w,i,t};
  }
 }
 throw Error('no authored doorway control');
}
function render(i,l,t,low){const m=new MeshWriter();m.light=low;m.small=low?.6:0;i.tear(m,t,l.floor);return m.data().slice();}
// Intersect the real written triangles along the plane normal. Both sides
// of the planned aperture should show the original wood, not concrete,
// even when viewed through the distant exposed-room mesh.
function frontBack(bytes,l,b,y,u) {
 const a=new DataView(bytes.buffer,bytes.byteOffset,bytes.length),hits=[];
 const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][l.side];
 for(let o=0;o<bytes.length;o+=96){
  const [p,q,r]=[o,o+32,o+64].map(k=>{
   const x=a.getFloat32(k,true)-l.x,z=a.getFloat32(k+8,true)-l.z;
   return [-dz*x+dx*z,a.getFloat32(k+4,true)-b.y-3*l.floor,dx*x+dz*z];
  });
  const v=q.map((n,k)=>n-p[k]),w=r.map((n,k)=>n-p[k]),det=v[0]*w[1]-w[0]*v[1];
  if(Math.abs(det)<1e-9)continue;
  const s=((u-p[0])*w[1]-(y-p[1])*w[0])/det,t=(v[0]*(y-p[1])-v[1]*(u-p[0]))/det;
  if(s>=-1e-6&&t>=-1e-6&&s+t<=1.000001)hits.push({n:p[2]+s*v[2]+t*w[2],color:a.getUint32(o+16,true)&0xffffff});
 }
 hits.sort((a,b)=>a.n-b.n);return [hits.at(0)?.color,hits.at(-1)?.color];
}
function colors(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];for(let o=0;o<bytes.length;o+=32)out.push(d.getUint32(o+16,true)&0xffffff);return out;}
test('a blocked authored doorway retains a closed, recognizable leaf instead of a steel grid on the room wall',()=>{
 for(const [kind,floor] of [[34,1],[40,12]])for(const side of [0,1,2,3])for(const dir of [0,1]){
  const {i,l,t,base}=find(side,dir,kind,floor);
  assert.ok(base.floor(l.floor).leaves.includes(l));
  assert.ok(!i.leaves(l.floor,l.floor).some(k=>k.cell===l.cell&&k.side===l.side),'blocked leaf is not independently swung by passersby');
  const n=i.next(l.cell,l.side);
  assert.ok((i.floor(l.floor).doors[l.cell]&(1<<l.side))!==0);
  assert.equal(i.wallDamage(n,l.floor,(l.side+2)%4),'bow');
  for(const low of [false,true]){
   const data=render(i,l,t,low),v=colors(data);
   assert.ok(v.some(c=>wood.has(c)),'missing authored wood across old door opening');
   assert.ok(v.some(c=>c===tint(0x9aa2a8)),'missing handle');
   assert.ok(!v.includes(0x2c394b),'false dark reinforcement grid on doorway');
   assert.ok(data.length>0&&data.length%96===0);
   for(const h of [.55,1.25,1.85])for(const u of [-.22,0,.22])
    assert.ok(frontBack(data,l,i.b,h,u).every(col=>wood.has(col)),'original leaf must be visible from both rooms');
  }
 }
});
test('paint only actual two-sided doorways; preserve ordinary animated and absent-leaf states',()=>{
 let controls=0;
 for(const side of [0,1,2,3])for(const dir of [0,1]){
  const {home,base,i,l,w,t}=find(side,dir);
  const m0=new MeshWriter();base.writeLeaves(m0,[l]);const a=m0.data().slice();
  l.open=.82;const m1=new MeshWriter();base.writeLeaves(m1,[l]);assert.notEqual(Buffer.compare(a,m1.data()),0);
  l.open=0;const m2=new MeshWriter();base.writeLeaves(m2,[l]);assert.equal(Buffer.compare(a,m2.data()),0);
  const n=i.next(l.cell,dir),missing={...w,modules:w.modules.slice()};missing.modules[l.floor*16+n]=128;
  const absent=Interior.of(missing);
  assert.equal(absent.jammedLeaf(l.cell,l.floor,dir),null);
  for(const k of [0,1]){
   const f=i.floor(l.floor);
   const wall=f.tears.find(q=>q.side===k&&i.edge(f,q.cell,l.floor,k)===1&&i.wallDamage(q.cell,l.floor,k)==='bow');
   if(wall){assert.equal(i.jammedLeaf(wall.cell,l.floor,k),null);assert.ok(!colors(render(i,l,wall,false)).some(c=>wood.has(c)));controls++;}
  }
  // A reconstructed immutable snapshot must produce exactly the same door.
  const reload=Interior.of({...home,scars:w.scars.slice(),modules:w.modules.slice(),glass:w.glass.slice()}),
    rt=reload.floor(l.floor).tears.find(q=>q.cell===t.cell&&q.side===t.side);
  assert.equal(Buffer.compare(render(i,l,t,false),render(reload,l,rt,false)),0);
 }
 // Some seeds place the marker directly next to an ordinary partition.
 assert.ok(controls>0);
});
