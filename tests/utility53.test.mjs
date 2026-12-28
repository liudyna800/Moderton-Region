import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundled=await rolldown({input:'virtual:utility53',plugins:[{name:'utility53',resolveId:id=>id==='virtual:utility53'?id:null,load:id=>id==='virtual:utility53'?['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';'):null}]});
const {output}=await bundled.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const sizes={8:[2,2,2],9:[4,3,3],10:[4,4,4],22:[2,2,2],23:[3,3,0],24:[3,3,0],25:[2,1,1]};
const colors={8:0xb77432,9:0x587e8e,10:0x3e6c96,22:0xb98530,25:0x4b5c56};
const rgb=h=>((h&255)<<16)|(h&0xff00)|(h>>16),dirs=[[0,-1],[1,0],[0,1],[-1,0]];
function building(kind,side,seed=53,level=0){
 const [w,d,floors]=sizes[kind],n=w*d*4*floors;
 return {slot:kind,handle:kind,kind,style:kind,x:6,z:8,w,d,floors,side,seed,level,y:2.4,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function vertices(bytes,color){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];
 for(let a=0;a<bytes.length;a+=32){
  if(color!==undefined&&(d.getUint32(a+16,true)&0xffffff)!==rgb(color))continue;
  out.push([d.getFloat32(a,true),d.getFloat32(a+4,true),d.getFloat32(a+8,true)]);
 }
 return out;
}
test('utility entrances stay inside lots, maintain head clearance and matching LOD',()=>{
 let total=0;
 for(const kind of [8,9,10,22,25])for(let side=0;side<4;side++){
  const b=building(kind,side),i=Interior.of(b),[x,z]=i.front(),[dx,dz]=dirs[side],r=bake({id:1,b,shell:true,rooms:false});
  for(const bytes of [r.near,r.far]){
   const v=vertices(bytes,colors[kind]);assert.ok(v.length>24);
   for(const [a,y,c] of v){
    assert.ok([a,y,c].every(Number.isFinite));assert.ok(a>=b.x*12-.002&&a<=(b.x+b.w)*12+.002&&c>=b.z*12-.002&&c<=(b.z+b.d)*12+.002);
    const across=(a-x)*(-dz)+(c-z)*dx,depth=(a-x)*dx+(c-z)*dz;
    assert.ok(depth>=-.005&&depth<=2.4);
    if(y-b.y<2.25){assert.ok(y-b.y<.08&&Math.abs(across)>1.15,'door floor unobstructed');}
   }
   const all=vertices(bytes);
   assert.ok(all.every(p=>p.every(Number.isFinite)));
   // The preexisting crane boom has intentional high overhang; this
   // check never mistakes it for a ground-level obstacle.
   if(kind===22)assert.ok(all.filter(p=>p[1]<b.y+2.2).every(([a,,c])=>a>=b.x*12-2&&a<=(b.x+b.w)*12+2&&c>=b.z*12-2&&c<=(b.z+b.d)*12+2));
   total+=v.length;
  }
  assert.deepEqual([...new Set(vertices(r.near,colors[kind]).map(JSON.stringify))].sort(),[...new Set(vertices(r.far,colors[kind]).map(JSON.stringify))].sort());
 }
 console.log({entrances:20,accentVertices:total});
});
test('service-yard landscaping leaves the central approach clear and remains in lot at every fullness',()=>{
 let tested=0;
 for(const kind of [23,24])for(let side=0;side<4;side++)for(const level of [0,15,31]){
  const b=building(kind,side,53,level),r=bake({id:1,b,shell:true,rooms:false}),cx=(b.x+b.w/2)*12,cz=(b.z+b.d/2)*12;
  for(const bytes of [r.near,r.far]){
   const all=vertices(bytes);
   assert.ok(all.every(p=>p.every(Number.isFinite)));
   assert.ok(all.every(([x,,z])=>x>=b.x*12-.002&&x<=(b.x+b.w)*12+.002&&z>=b.z*12-.002&&z<=(b.z+b.d)*12+.002));
   for(const col of kind===23?[0x837a6d,0x756d63,0x8a6f5e]:[0x565b61,0x8c8a84,0x3d4146]){
    for(const [x,,z] of vertices(bytes,col))assert.ok(Math.abs(side%2===0?x-cx:z-cz)>=(kind===23?3.4:2.0), 'open service lane');
   }
   tested++;
  }
 }
 console.log({yardMeshes:tested});
});
test('construction and funeral fitted furniture retains actual walkable approaches',()=>{
 let routes=0,spots=0;
 for(const kind of [22,25])for(let side=0;side<4;side++){
  const b=building(kind,side),i=Interior.of(b),[fx,fz]=i.front(),[dx,dz]=dirs[side],f=i.floor(0);
  for(let cell=0;cell<i.layer;cell++){
   if(!i.planned(cell,0)||cell===i.stairs)continue;
   const way=i.route({cell:i.entry,floor:0},{cell,floor:0});assert.ok(way.length||cell===i.entry,`kind ${kind} side ${side} target ${cell} entry ${i.entry}`);
   let x=fx+dx*.8,z=fz+dz*.8,y=b.y;
   for(const [tx,,tz] of [[fx,b.y,fz],...way]){
    const steps=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),sx=(tx-x)/steps,sz=(tz-z)/steps;
    for(let k=0;k<steps;k++){x+=sx;z+=sz;const h=Interior.step([i],x,z,y,()=>b.y);assert.notEqual(h,null,'route blocked');y=h;}
   }routes++;
  }
  for(const p of f.spots.filter(p=>p.use==='work'&&!p.seated)){
   if(Interior.step([i],p.x,p.z,b.y,()=>b.y)!==null)spots++;
  }
 }
 assert.ok(routes>30&&spots>8);console.log({routes,validWorkSpots:spots});
});
