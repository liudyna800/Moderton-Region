import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:public53',plugins:[{name:'public53',resolveId:id=>id==='virtual:public53'?id:null,load:id=>id==='virtual:public53'?['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function make(kind,side){
  const [w,d,floors]=kind===12?[3,2,2]:kind===13||kind===14?[2,1,2]:kind===15?[2,2,3]:[3,2,3],count=w*d*4*floors;
  return {slot:1,handle:1,kind,style:kind,x:5,z:7,w,d,floors,side,seed:43,y:2.2,progress:1,integrity:1,modules:new Uint8Array(count).fill(1),glass:new Uint8Array(count),scars:new Uint8Array(count)};
}
const directions=[[0,-1],[1,0],[0,1],[-1,0]];
function signs(bytes,b,i){
 const out=[];const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
 const [x,z]=i.front(),[ex,ez]=directions[b.side];
 for(let k=0;k+96<=bytes.length;k+=96){
   if((v.getUint8(k+19)&31)!==9)continue;
   const tri=[];
   for(let j=0;j<3;j++){const a=k+j*32;
     const p=[v.getFloat32(a,true),v.getFloat32(a+4,true),v.getFloat32(a+8,true)];
     const norm=[v.getInt8(a+12),v.getInt8(a+13),v.getInt8(a+14)];
     tri.push({p,norm});
   }
   if(!tri.every(({p})=>Math.abs((p[0]-x)*ex+(p[2]-z)*ez-.325)<.003))continue;
   assert.ok(tri.every(({p,norm})=>p[1]>b.y+2.6&&p[1]<b.y+3.18&&norm[0]===ex*127&&norm[1]===0&&norm[2]===ez*127));
   assert.ok(tri.every(({p})=>p[0]>=b.x*12&&p[0]<=(b.x+b.w)*12&&p[2]>=b.z*12&&p[2]<=(b.z+b.d)*12));
   const a=tri[0].p,q=tri[1].p,r=tri[2].p;
   const cross=(q[1]-a[1])*(r[2]-a[2])-(q[2]-a[2])*(r[1]-a[1]);
   const crossZ=(q[0]-a[0])*(r[1]-a[1])-(q[1]-a[1])*(r[0]-a[0]);
   assert.ok(cross*ex+crossZ*ez>0,'letter triangle faces street');
   out.push(tri.map(({p})=>p));
 }
 return out;
}
test('public building signs have the same actual outward mesh in near and far, stay above entrances and within their lot',()=>{
 let n=0;
 for(const kind of [12,13,14,15,16])for(let side=0;side<4;side++){
   const b=make(kind,side),i=Interior.of(b),{near,far}=bake({id:1,b,shell:true,rooms:false});
   const a=signs(near,b,i),f=signs(far,b,i);
   assert.ok(a.length>40,'readable sign present');
   assert.deepEqual(a,f);
   assert.equal(new Set(a.map(t=>JSON.stringify(t))).size,a.length,'no duplicate sign triangles');
   assert.ok(far.length<near.length+100*96,'far triangle budget remains bounded');
   n+=a.length;
 }
 console.log({signTriangles:n,styles:5,sideVariants:20});
});
test('public reception / school furniture keeps room entrances and routes to activity cells',()=>{
 let paths=0,walked=0,rooms=0;
 for(const kind of [12,13,14,15,16])for(let side=0;side<4;side++){
   const b=make(kind,side),i=Interior.of(b);
   const front=i.front(),[ex,ez]=directions[side];
   assert.notEqual(Interior.step([i],front[0]-ex*.35,front[1]-ez*.35,b.y,()=>b.y),null,'front entrance remains walkable');
   for(let y=0;y<b.floors;y++){
     const f=i.floor(y);rooms+=f.rooms.length;
     for(const room of f.rooms.filter(r=>r.kind!=='armory'&&r.kind!=='stairs'))for(const cell of room.cells){
       if(!i.planned(cell,y)||cell===i.stairs)continue;
       const way=i.route({cell:i.entry,floor:0},{cell,floor:y});
       let [x,z,h]=[front[0]+ex*.8,front[1]+ez*.8,b.y];
       for(const [tx,,tz] of [[front[0],b.y,front[1]],...way]){
         const n=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),[sx,sz]=[(tx-x)/n,(tz-z)/n];
         for(let k=0;k<n;k++){
           const next=Interior.step([i],x+sx,z+sz,h,()=>b.y);
           assert.notEqual(next,null,'physical clearance in '+room.kind);
           x+=sx;z+=sz;h=next;
         }
       }
       assert.ok(Math.abs(h-b.y-y*3)<.05,'correct floor height');
       walked++;
     }
     for(const s of f.spots){
       if(!['study','work','eat','sit'].includes(s.use)||i.room(s.cell,y)?.kind==='armory')continue;
       const route=i.route({cell:i.entry,floor:0},{cell:s.cell,floor:y});
       assert.ok(route.length||s.cell===i.entry&&y===0,'accessible room');
       paths++;
     }
   }
 }
 assert.ok(paths>80&&walked>80);
 console.log({paths,walked,rooms});
});
