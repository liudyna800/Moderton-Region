import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const bundle = await rolldown({ input: new URL('../web/src/bake.ts', import.meta.url).pathname });
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function hash(x){x=Math.imul((x^(x>>>16))>>>0,0x45d9f3b);x=Math.imul((x^(x>>>16))>>>0,0x45d9f3b);return (x^(x>>>16))>>>0;}
const seeds=Array.from({length:5},(_,i)=>Array.from({length:200},(_,s)=>s).find(s=>hash(s)%5===i));
function park(seed,side=0,w=2,d=2){return {slot:4,handle:4,style:21,kind:21,x:6,z:9,w,d,floors:0,side,seed,y:3.5,progress:1,integrity:1,modules:new Uint8Array(0),scars:new Uint8Array(0),glass:new Uint8Array(0)};}
function triangles(bytes,b){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), out=[];
 for(let o=0;o<bytes.length;o+=96){
   const verts=[];
   for(let i=0;i<3;i++){
     const k=o+i*32;
     verts.push([view.getFloat32(k,true)-(b.x+b.w/2)*12, view.getFloat32(k+4,true)-b.y, view.getFloat32(k+8,true)-(b.z+b.d/2)*12]);
   }
   out.push({verts,mat:view.getUint8(o+19),normal:[view.getInt8(o+12),view.getInt8(o+13),view.getInt8(o+14)]});
 }
 return out;
}
function contains(p,t){
 let [x,z]=p;const [a,b,c]=t.verts;
 let cross=(a,b)=>(b[0]-a[0])*(z-a[2])-(b[2]-a[2])*(x-a[0]);const v=[cross(a,b),cross(b,c),cross(c,a)];
 return v.every(x=>x>=-1e-5)||v.every(x=>x<=1e-5);
}
test('five park themes have continuous wheel-friendly ring and eight entrances at actual street-cell midpoint',()=>{
  let near=0,far=0;
  for(const seed of seeds)for(let side=0;side<4;side++){
    const b=park(seed,side),r=bake({id:1,b,shell:true,rooms:false});
    assert.ok(r.far.length<r.near.length*.8,'far park must simplify decoration');
    near+=r.near.length/96;far+=r.far.length/96;
    for(const bytes of [r.near,r.far]){
      const ts=triangles(bytes,b),paving=ts.filter(t=>t.mat===20&&t.normal[1]>120&&t.verts.every(p=>p[1]>.04&&p[1]<.09));
      for(let a=0;a<Math.PI*2;a+=.07)for(const radius of [3.7,4.8,5.28,6.0]){
        assert.ok(paving.some(t=>contains([radius*Math.cos(a),radius*Math.sin(a)],t)),'continuous walking ring');
      }
      for(const [gx,gz] of [[-6,-12],[6,-12],[-6,12],[6,12],[-12,-6],[-12,6],[12,-6],[12,6]]){
        for(const scale of [.51,.6,.7,.8,.9,.99])assert.ok(paving.some(t=>contains([gx*scale,gz*scale],t)),'gate to ring '+[seed,side,gx,gz,scale]);
      }
      for(const {verts} of ts)for(const [x,y,z] of verts){
        assert.ok(Number.isFinite(x+y+z));assert.ok(Math.abs(x)<=12.01&&Math.abs(z)<=12.01,'lot footprint');
        if(y>.18&&y<1.8){const r=Math.hypot(x,z);assert.ok(r<3.24||r>6.45,'body-height clearance along ring');}
      }
    }
  }
  console.log({nearTriangles:near,farTriangles:far,ratio:far/near});
});
test('park styling remains deterministic and garden decor does not appear on unfinished lots',()=>{
  for(const seed of seeds){
    const b=park(seed),a=bake({id:1,b,shell:true,rooms:false}),other=bake({id:2,b,shell:true,rooms:false});
    assert.deepEqual(a.near,other.near);assert.deepEqual(a.far,other.far);
    const pending=bake({id:3,b:{...b,progress:.3},shell:true,rooms:false});
    assert.equal(pending.near.length,0);assert.equal(pending.far.length,0);
  }
});
