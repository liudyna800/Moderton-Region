import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function house(notch){
 const w=3,d=2,nx=w*2,nz=d*2,floors=3,n=nx*nz*floors;
 const modules=new Uint8Array(n).fill(1);
 // A normal custom L-shaped plan: the same room is absent on every storey.
 if(notch)for(let y=0;y<floors;y++)modules[y*nx*nz+2]=0;
 return {slot:11,handle:11,kind:1,style:1,x:4,z:7,w,d,floors,side:2,seed:13,y:2.4,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
const close=(a,b)=>Math.abs(a-b)<.0001;
function railTriangles(bytes,b){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),top=b.y+b.floors*3,q=[];
 for(let i=0;i+96<=bytes.byteLength;i+=96){
   const xyz=[],n=[d.getInt8(i+12),d.getInt8(i+13),d.getInt8(i+14)];
   if((d.getUint8(i+19)&31)!==4)continue;
   for(let k=0;k<3;k++)xyz.push([0,4,8].map(o=>d.getFloat32(i+k*32+o,true)));
   if(xyz.every(p=>close(p[1],top)||close(p[1],top+.55))&&xyz.some(p=>close(p[1],top+.55)))q.push({xyz,n});
 }
 return q;
}
function normal({xyz:[a,b,c],n}){
 const u=b.map((x,i)=>x-a[i]),v=c.map((x,i)=>x-a[i]);
 const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
 return cross.reduce((s,x,i)=>s+x*n[i],0);
}
test('near and far roof parapets have outward triangles and preserve exposed end caps',()=>{
 for(const notch of [false,true]){
   const b=house(notch),{near,far}=bake({id:1,b,shell:true,rooms:false});
   const a=railTriangles(near,b),f=railTriangles(far,b);
   assert.ok(a.length>0&&f.length>0);
   for(const [label,set] of [['near',a],['far',f]])assert.equal(set.filter(t=>normal(t)<=0).length,0,label+' outward winding');
   assert.ok(f.length<a.length,'far still merges straight runs');
   const x0=b.x*12+2.5,z0=b.z*12+2.5,sx=(b.w*12-5)/(b.w*2),x=x0+sx*(notch?2:b.w*2),top=b.y+b.floors*3;
   // Plane at the northern rail's +X run end, not its long faces.
   for(const [label,set] of [['near',a],['far',f]])assert.ok(set.some(t=>t.n[0]===127&&t.xyz.every(p=>close(p[0],x)&&p[2]>=z0-.001&&p[2]<=z0+.221)&&t.xyz.some(p=>close(p[1],top))),label+' closed end face');
 }
});
