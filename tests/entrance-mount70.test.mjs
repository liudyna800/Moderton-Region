import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:entrymount',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:entrymount')return id},load(id){if(id==='virtual:entrymount')return ['bake','interior','protocol'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function state(side,absent){
 const n=16*5;
 const b={slot:10,handle:10,kind:34,style:1,x:3,z:7,w:2,d:2,floors:5,side,seed:42,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),scars:new Uint8Array(n),glass:new Uint8Array(n)};
 const entry=Interior.of(b).entry;
 if(absent){b.modules[entry]=127;b.scars[entry]=4<<side;}
 // Geometry is explicitly authored; no simulation/physics involved.
 return {...b,modules:b.modules.slice(),scars:b.scars.slice()};
}
function porchTriangles(bytes,b){
 const i=Interior.of(b),[px,pz]=i.front(),dirs=[[0,-1],[1,0],[0,1],[-1,0]],[ex,ez]=dirs[b.side];
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let n=0;
 for(let a=0;a+96<=bytes.length;a+=96){
  const p=Array.from({length:3},(_,j)=>[0,4,8].map(k=>d.getFloat32(a+j*32+k,true)));
  if((d.getUint8(a+19)&31)!==4||(d.getUint32(a+16,true)&0xffffff)!==0x9da5a8) continue;
  if(p.every(([x,y,z])=>y>=b.y+2.45-.001&&y<=b.y+2.60+.001&&Math.abs((x-px)*ez-(z-pz)*ex)<=1.26+.001)&&p.some(([x,,z])=>(x-px)*ex+(z-pz)*ez>.2))n++;
 }
 return n;
}
test('decorative entrance canopy is not generated when the authored mount face is completely absent',()=>{
 for(let side=0;side<4;side++){
  const intact=state(side,false),open=state(side,true),i=Interior.of(open);
  assert.equal(i.wallDamage(i.entry,0,side),'fall');
  const a=bake({id:1,b:intact,shell:true,rooms:false}),b=bake({id:2,b:open,shell:true,rooms:false});
  for(const lod of ['near','far']){
   assert.ok(porchTriangles(a[lod],intact)>0,JSON.stringify({side,lod}));
   assert.equal(porchTriangles(b[lod],open),0,JSON.stringify({side,lod}));
  }
 }
});
