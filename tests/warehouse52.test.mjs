import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
async function bundle(file) {
  const b=await rolldown({input:new URL('../web/src/'+file,import.meta.url).pathname});
  const {output}=await b.generate({format:'esm'});
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
}
const {Interior}=await bundle('interior.ts'),{bake}=await bundle('bake.ts');
const rgb=h=>((h&255)<<16)|(h&0xff00)|(h>>16);
const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
function warehouse(side,seed=52){
  const total=24;
  return {slot:26,handle:26,kind:26,style:26,x:9,z:12,w:3,d:2,side,seed,floors:1,y:2.4,progress:1,integrity:1,
    modules:new Uint8Array(total).fill(1),glass:new Uint8Array(total),scars:new Uint8Array(total)};
}
function read(bytes,color){
  const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),list=[];
  for(let at=0;at<bytes.length;at+=32){
    if(color===undefined||(dv.getUint32(at+16,true)&0xffffff)===rgb(color))
      list.push([dv.getFloat32(at,true),dv.getFloat32(at+4,true),dv.getFloat32(at+8,true)]);
  }
  return list;
}
test('civilian warehouse loading apron follows the real entrance in both LODs without obstructing the door',()=>{
  for(let side=0;side<4;side++){
    const b=warehouse(side),i=Interior.of(b),[px,pz]=i.front(),[dx,dz]=dirs[side];
    const baked=bake({id:1,b,shell:true,rooms:false});
    for(const bytes of [baked.near,baked.far]){
      const points=read(bytes);assert.ok(points.every(p=>p.every(Number.isFinite)));
      assert.ok(points.every(([x,,z])=>x>=b.x*12-.002&&x<=(b.x+b.w)*12+.002&&z>=b.z*12-.002&&z<=(b.z+b.d)*12+.002));
      const apron=read(bytes,0x535e65),canopy=read(bytes,0x405567),marks=read(bytes,0xe8b743);
      assert.equal(apron.length,6);assert.ok(canopy.length>0&&marks.length>=24);
      for(const [x,y,z] of [...apron,...marks]){
        const depth=(x-px)*dx+(z-pz)*dz;
        assert.ok(depth>=1.12&&depth<=2.44);assert.ok(y-b.y<.08);
      }
      for(const [x,y,z] of canopy){assert.ok(y-b.y>=2.48);assert.ok((x-px)*dx+(z-pz)*dz>=-.002);}
      for(const [x,,z] of marks)assert.ok(Math.abs((x-px)*(-dz)+(z-pz)*dx)>=1.049);
      assert.ok(bytes.length<160000,'static exterior geometry budget');
    }
    assert.deepEqual(read(baked.far,0x535e65),read(baked.near,0x535e65));
    assert.deepEqual(read(baked.far,0xe8b743),read(baked.near,0xe8b743));
  }
});
test('warehouse furniture uses clear routes, storage racks and actual occupied working poses',()=>{
  let racks=0,pallets=0,work=0,walked=0;
  for(let side=0;side<4;side++) for(const seed of [5,52,199]){
    const b=warehouse(side,seed),i=Interior.of(b),f=i.floor(0),[fx,fz]=i.front(),[dx,dz]=dirs[side];
    assert.ok(f.rooms.some(r=>r.kind==='storage'));assert.ok(f.rooms.some(r=>r.kind==='garage'));
    const list=f.pieces.filter(p=>p.item);
    racks+=list.filter(p=>p.color===rgb(0xd68039)).length;
    pallets+=list.filter(p=>p.color===rgb(0xe8e6e0)&&p.y1-p.y0<.075).length;
    for(const p of list)for(const q of f.pieces){
      if(p.cell!==q.cell||p.item===q.item||q.y1<=b.y+.05)continue;
      const overlap=Math.min(Math.min(p.x1,q.x1)-Math.max(p.x0,q.x0),Math.min(p.y1,q.y1)-Math.max(p.y0,q.y0),Math.min(p.z1,q.z1)-Math.max(p.z0,q.z0));
      assert.ok(overlap<.015, 'independent furniture must not overlap');
    }
    for(let c=0;c<i.layer;c++){
      if(!i.planned(c,0))continue;
      const way=i.route({cell:i.entry,floor:0},{cell:c,floor:0});assert.ok(way.length);
      let x=fx+dx*.8,z=fz+dz*.8,y=b.y;
      for(const [tx,,tz] of [[fx,b.y,fz],...way]){
        const steps=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),sx=(tx-x)/steps,sz=(tz-z)/steps;
        for(let k=0;k<steps;k++){x+=sx;z+=sz;const h=Interior.step([i],x,z,y,()=>b.y);assert.notEqual(h,null,'route blocked');y=h;}
      }walked++;
    }
    for(const p of f.spots.filter(p=>p.use==='work'&&!p.seated)){
      // The spot's body is outside the luggage/rack footprint.
      assert.ok(Interior.step([i],p.x,p.z,b.y,()=>b.y)!==null);
      work++;
    }
  }
  assert.ok(racks>24&&pallets>24&&work>24&&walked===288);
  console.log({racks,pallets,work,walked});
});
