import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:far61',plugins:[{name:'far61',resolveId:id=>id==='virtual:far61'?id:null,load:id=>id==='virtual:far61'?['bake','housing-facades'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,housingFinish}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
const defs=[[30,0,1,1,1],[31,0,1,1,2],[32,0,2,1,2],[33,1,2,2,3],[34,1,2,2,5],[35,1,2,2,9],[36,2,2,2,12],[37,1,3,3,5],[38,1,3,2,7],[39,2,2,2,16],[40,2,2,2,18],[41,2,2,2,14]];
function fixture([kind,style,w,d,floors],side){
 const n=w*d*4*floors;
 return {slot:7,handle:7,kind,style,x:3,z:7,w,d,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
// Read actual shell output including packed material and tint. For each
// original facade bay find its attached horizontal cornice/spandrel at
// the same physical coordinates in both view distances.
function horizontalBands(bytes,b){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),f=housingFinish(b.kind),out=[];
 for(let a=0;a+96<=bytes.length;a+=96){
  if((d.getUint8(a+19)&31)!==6)continue;
  const color=d.getUint32(a+16,true)&0xffffff;
  if(color!==f.accent&&color!==f.trim)continue;
  const p=Array.from({length:3},(_,i)=>[0,4,8].map(j=>d.getFloat32(a+i*32+j,true))),n=[d.getInt8(a+12),d.getInt8(a+13),d.getInt8(a+14)];
  if(n[1])continue;
  const y=p.map(q=>q[1]),lo=Math.min(...y),hi=Math.max(...y);
  const level=Math.round((lo-b.y-2.62)/3);
  if(level<0||level>=b.floors||Math.abs(lo-(b.y+level*3+2.62))>1e-4||Math.abs(hi-lo-f.band)>1e-4)continue;
  out.push({p,n,color,level});
 }
 return out;
}
function coverage(bytes,b){
 const bands=horizontalBands(bytes,b),out=new Map(),nx=b.w*2,nz=b.d*2,sx=(b.w*12-5)/nx,sz=(b.d*12-5)/nz,x0=b.x*12+2.5,z0=b.z*12+2.5;
 for(let side=0;side<4;side++){
  const [dx,dz]=dirs[side],along=side%2===0,axis=along?2:0,u=along?0:2;
  const edge=along?z0+(dz>0?nz*sz:0)+dz*.085:x0+(dx>0?nx*sx:0)+dx*.085;
  for(let y=0;y<b.floors;y++)for(let k=0;k<(along?nx:nz);k++){
   const mid=(along?x0:z0)+(k+.5)*(along?sx:sz);
   const hit=bands.find(t=>t.level===y&&t.n[0]===dx*127&&t.n[2]===dz*127&&t.p.every(p=>Math.abs(p[axis]-edge)<1e-4)&&Math.min(...t.p.map(p=>p[u]))<=mid&&Math.max(...t.p.map(p=>p[u]))>=mid);
   if(hit)out.set([side,y,k].join(','),hit.color);
  }
 }
 return out;
}
test('distant horizontal housing facade bands match the near shell despite unrelated room visual state',()=>{
 let count=0;
 for(const def of defs)for(let side=0;side<4;side++){
  const b=fixture(def,side),before=bake({id:1,b,shell:true,rooms:false});
  const local=fixture(def,side),nx=local.w*2,i=nx+1;
  local.modules[i]=3;local.glass[i]=0b10101010;local.scars[i]=2;local.integrity=.985;
  const after=bake({id:2,b:local,shell:true,rooms:false});
  const expected=coverage(before.far,b);
  assert.ok(expected.size>0);
  assert.deepEqual(coverage(before.near,b),expected);
  assert.deepEqual(coverage(after.far,local),expected,JSON.stringify({kind:b.kind,side}));
  assert.deepEqual(coverage(after.near,local),expected);
  count++;
 }
 assert.equal(count,48);
});
test('missing or locally unavailable exterior wall has no floating far trim; other bands remain on their original surfaces',()=>{
 for(const def of defs)for(let side=0;side<4;side++){
  const b=fixture(def,side),expected=coverage(bake({id:1,b,shell:true,rooms:false}).far,b);
  const local=fixture(def,side),nx=local.w*2,nz=local.d*2,y=Math.min(1,local.floors-1);
  const [dx,dz]=dirs[side],x=dx>0?nx-1:0,z=dz>0?nz-1:0,k=side%2?z:x;
  // A single hand-authored wall condition change. Adjacent sides remain
  // original wall surfaces and must retain their independent decoration.
  local.scars[y*nx*nz+z*nx+x]=4<<side;local.integrity=.98;
  const actual=bake({id:2,b:local,shell:true,rooms:false});
  expected.delete([side,y,k].join(','));
  assert.deepEqual(coverage(actual.far,local),expected,JSON.stringify({kind:b.kind,side,y}));
  assert.deepEqual(coverage(actual.near,local),expected);
  // An absent planned room has no decoration on any of its sides.
  local.scars.fill(0);local.modules[y*nx*nz+z*nx+x]=128;
  const cut=bake({id:3,b:local,shell:true,rooms:false});
  for(let s=0;s<4;s++){
   const [ax,az]=dirs[s];
   if(x+ax<0||x+ax>=nx||z+az<0||z+az>=nz)expected.delete([s,y,s%2?z:x].join(','));
  }
  assert.deepEqual(coverage(cut.far,local),expected);
  assert.deepEqual(coverage(cut.near,local),expected);
 }
});
