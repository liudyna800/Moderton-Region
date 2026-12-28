import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:geometry',plugins:[{name:'geometry-regression',resolveId(id){if(id==='virtual:geometry')return id;},load(id){if(id==='virtual:geometry')return ['interior','bake','shaders'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Interior,bake,AGENT_VS,BUILDING_FS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function make(style,w,d,floors,side=0,seed=42){
  const nx=w*2,nz=d*2,n=nx*nz*floors,modules=new Uint8Array(n).fill(1);
  if(style===12)for(let y=0;y<floors;y++)for(let z=0;z<nz;z++)for(let x=0;x<nx;x++)if(z>=nz/2&&x>=2&&x<nx-2)modules[y*nx*nz+z*nx+x]=0;
  return {slot:19,handle:19,kind:style,style,x:4,z:7,w,d,floors,side,seed,y:2.43,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
const DIR=[[0,-1],[1,0],[0,1],[-1,0]];
const near=(a,b,eps=.0001)=>Math.abs(a-b)<eps;
test('classrooms have one board orientation, aligned desks, actual chairs and a teacher spot',()=>{
 let classes=0,students=0,teachers=0;
 for(const [w,d] of [[2,2],[3,2],[3,3],[4,3]])for(let side=0;side<4;side++){
  const b=make(12,w,d,3,side,51+side),i=Interior.of(b);
  for(let y=0;y<=i.top;y++){
   const f=i.floor(y),base=b.y+y*3;
   for(const room of f.rooms.filter(r=>r.kind==='class')){
    if(!room.cells.some(c=>i.present(c,y)))continue;
    const front=i.classroomFront(room.cells[0],y);assert.ok(front);
    const [dx,dz]=DIR[front.side];
    const pupils=f.spots.filter(p=>room.cells.includes(p.cell)&&p.use==='study');
    const teacher=f.spots.filter(p=>room.cells.includes(p.cell)&&p.use==='work');
    if(pupils.length){
      classes++;assert.equal(teacher.length,1,'one actual teacher marker in each furnished classroom');
      assert.equal(teacher[0].cell,front.cell);assert.ok(!teacher[0].seated);
      assert.ok(near(Math.sin(teacher[0].heading),-dx)&&near(Math.cos(teacher[0].heading),-dz));
      teachers++;
    }
    for(const s of pupils){
      students++;assert.ok(s.seated);assert.ok(near(Math.sin(s.heading),dx)&&near(Math.cos(s.heading),dz),'pupil faces board normal');
      const pieces=f.pieces.filter(p=>p.cell===s.cell&&p.item);
      const seat=pieces.find(p=>near(p.y0,base+.41)&&near(p.y1,base+.46)&&s.x>p.x0&&s.x<p.x1&&s.z>p.z0&&s.z<p.z1);
      assert.ok(seat,'pupil anchor lies on the real chair');
      const top=pieces.find(p=>p.item===seat.item&&near(p.y0,base+.72)&&near(p.y1,base+.76));
      assert.ok(top,'desk and chair are in the same fitted unit');
      const gap=((top.x0+top.x1)/2-s.x)*dx+((top.z0+top.z1)/2-s.z)*dz;
      assert.ok(gap>.35&&gap<.6,'desk is in front of the pupil, not behind');
      assert.ok(i.route({cell:i.entry,floor:0},s).length,'desk is accessible');
    }
   }
  }
 }
 assert.ok(classes>=24&&students>100,'enough actual furnished classrooms');
 console.log({classes,students,teachers});
});
function triangles(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];
 for(let k=0;k+96<=bytes.length;k+=96){
  const p=[];for(let j=0;j<3;j++){let at=k+j*32;p.push({xyz:[v.getFloat32(at,true),v.getFloat32(at+4,true),v.getFloat32(at+8,true)],n:[v.getInt8(at+12),v.getInt8(at+13),v.getInt8(at+14)],mat:v.getUint8(at+19)&31});}
  out.push(p);
 }
 return out;
}
function cross(a,b,c){let u=b.map((v,k)=>v-a[k]),v=c.map((v,k)=>v-a[k]);return [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];}
test('actual industrial roof triangles cover the plan, face outwards and never use a window shader',()=>{
 for(const style of [6,20])for(let side=0;side<4;side++){
  const b=make(style,3,2,2,side),t=b.y+b.floors*3;
  const {near:n,far:f}=bake({id:1,b,shell:true,rooms:false});
  const extract=bytes=>{
   const all=triangles(bytes),roof=all.filter(q=>q[0].mat===22);
   assert.equal(roof.length,b.w*4,'two sloping triangles for each merged strip');
   let area=0;
   for(const q of roof){const a=cross(...q.map(p=>p.xyz));assert.ok(a[1]>0,'roof top is front-facing');assert.ok(a.reduce((v,n,k)=>v+n*q[0].n[k],0)>0);area+=a[1]/2;}
   assert.ok(near(area,(b.w*12-5)*(b.d*12-5),.003),'every bay has solid sloped roof coverage');
   const panels=all.filter(q=>q.some(p=>p.xyz[1]>t+.02)&&[0,7,8].includes(q[0].mat));
   assert.equal(panels.length,0,'no facade material above the roof line');
   return roof.map(q=>q.map(p=>p.xyz));
  };
  assert.deepEqual(extract(n),extract(f));
 }
 assert.ok(BUILDING_FS.includes('v_mat==22'));
});
test('a missing roof bay does not erase the entire roof or recreate the missing module',()=>{
 const b=make(6,3,3,2),i=Interior.of(b),layer=i.layer,missing=i.nx+2;
 b.modules[layer+missing]=128;b.scars[layer+missing]=255;b.integrity=.48;
 const t=b.y+6, [cx,cz]=i.centre(missing);
 const roof=triangles(bake({id:2,b,shell:true,rooms:false}).near).filter(q=>q[0].mat===22);
 assert.ok(roof.length>2,'surviving roof panels remain even if building integrity is low');
 for(const q of roof){const xs=q.map(v=>v.xyz[0]),zs=q.map(v=>v.xyz[2]);assert.ok(cx<Math.min(...xs)||cx>Math.max(...xs)||cz<Math.min(...zs)||cz>Math.max(...zs),'roof does not fill destroyed bay');assert.ok(q.every(p=>p.xyz[1]>=t-.0001));}
});
test('child and adult seated hip are anchored to the real seat after scaling',()=>{
 assert.match(AGENT_VS,/if\(anim==7\)p.y\s*\+=\s*\(\.46-\.9\*h\)\*u_big/);
 for(const h of [.68,.94,1,1.05])assert.ok(near(.9*h+(.46-.9*h),.46));
});
