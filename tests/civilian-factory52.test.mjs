import test from 'node:test';
import assert from 'node:assert/strict';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:factory',plugins:[{name:'factory',resolveId(id){if(id==='virtual:factory')return id;},load(id){if(id==='virtual:factory')return ['interior','bake'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Interior,bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(side, seed, kind=6, damaged=false){
  const w=3,d=2,floors=2,n=w*d*4*floors, modules=new Uint8Array(n).fill(1),scars=new Uint8Array(n);
  if(damaged){modules[n-1]=128;scars[n-1]=255;}
  return {slot:19,handle:19,kind,style:6,x:4,z:7,w,d,floors,side,seed,y:2.43,progress:1,integrity:damaged?.49:1,modules,scars,glass:new Uint8Array(n)};
}
function triangles(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];
 for(let at=0;at+96<=bytes.length;at+=96){
   const xyz=Array.from({length:3},(_,i)=>[0,4,8].map(o=>v.getFloat32(at+i*32+o,true)));
   const n=[12,13,14].map(o=>v.getInt8(at+o));
   const mat=v.getUint8(at+19)&31,c=v.getUint32(at+16,true)&0xffffff;
   out.push({xyz,n,mat,c});
 }
 return out;
}
function normal(q){
 const [a,b,c]=q.xyz,u=b.map((v,i)=>v-a[i]),v=c.map((v,i)=>v-a[i]);
 return [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
}
const DIR=[[0,-1],[1,0],[0,1],[-1,0]];
const almost=(a,b,e=.0001)=>Math.abs(a-b)<e;
test('ordinary factory roof and fitted cladding preserve the real facade, clear doors and LOD silhouette',()=>{
 let near=0,far=0;
 for(let side=0;side<4;side++){
   const c=building(side,42+side),i=Interior.of(c),up=c.y+6;
   const data=bake({id:1,b:c,shell:true,rooms:false});
   const v=triangles(data.near),f=triangles(data.far);
   const roof=all=>all.filter(q=>q.mat===22);
   const area=roof(v).reduce((sum,q)=>sum+normal(q)[1]/2,0);
   assert.ok(almost(area,(c.w*12-5)*(c.d*12-5),.005));
   assert.deepEqual(roof(v),roof(f));
   assert.ok(v.length<1500&&f.length<1100,'bounded static mesh budget');
   near+=v.length;far+=f.length;
   for(const q of v){
     const n=normal(q); assert.ok(n.every(Number.isFinite));
     assert.ok(q.xyz.flat().every(Number.isFinite));
     const y=q.xyz.map(p=>p[1]);
     if(q.mat!==6||!almost(q.xyz[0][0],q.xyz[1][0])&&!almost(q.xyz[0][2],q.xyz[1][2]))continue;
     // No decorative cladding crosses clear door space.
     const [fx,fz]=i.front(),[dx,dz]=DIR[side];
     const off=q.xyz.map(p=>(p[0]-fx)*dx+(p[2]-fz)*dz);
     if(!off.every(v=>almost(v,.012)))continue;
     const u=q.xyz.map(p=>(p[0]-fx)*-dz+(p[2]-fz)*dx);
     assert.ok(Math.min(...y)>=c.y+2.3||Math.max(...u)<=-.67||Math.min(...u)>=.67,'entrance remains unobstructed');
   }
 }
 console.log({near:near/4,far:far/4});
});
test('ordinary factory production work spots are in fitted reachable rooms with physical standing clearance',()=>{
 let spots=0, rooms=0, routes=0;
 for(let side=0;side<4;side++)for(const seed of [7,42,81]){
   const c=building(side,seed),i=Interior.of(c);
   for(let y=0;y<=i.top;y++){
     const f=i.floor(y);
     for(const room of f.rooms.filter(r=>r.kind==='machines')){
       if(!room.cells.some(k=>i.present(k,y)))continue;
       const use=f.spots.filter(p=>p.use==='work'&&room.cells.includes(p.cell)&&!p.seated);
       if(use.length)rooms++;
       for(const p of use){
         const way=i.route({cell:i.entry,floor:0},p);
         assert.ok(way.length,'workroom route');
         assert.ok(Interior.step([i],p.x,p.z,c.y+y*3,()=>c.y)!==null,'work spot outside solids');
         const [fx,fz]=i.front(),[dx,dz]=DIR[side];
         let [x,z,h]=[fx+dx*.8,fz+dz*.8,c.y];
         // Real walking from door through the room centre to each station.
         for(const [tx,_,tz] of [[fx,c.y,fz],...way,[p.x,p.y,p.z]]){
           const n=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),sx=(tx-x)/n,sz=(tz-z)/n;
           for(let k=0;k<n;k++){const next=Interior.step([i],x+sx,z+sz,h,()=>c.y);assert.ok(next!==null,'clear route to workstation');x+=sx;z+=sz;h=next;}
         }
         spots++;routes++;
       }
     }
   }
 }
 assert.ok(rooms>=12&&spots>=40);
 console.log({rooms,spots,routes});
});
test('civilian cladding does not cover a missing roof module',()=>{
 const c=building(0,42,6,true),i=Interior.of(c),[cx,cz]=i.centre(i.layer-1);
 for(const q of triangles(bake({id:2,b:c,shell:true,rooms:false}).near).filter(q=>q.mat===22)){
   const xs=q.xyz.map(p=>p[0]),zs=q.xyz.map(p=>p[2]);
   assert.ok(cx<Math.min(...xs)||cx>Math.max(...xs)||cz<Math.min(...zs)||cz>Math.max(...zs));
 }
});
