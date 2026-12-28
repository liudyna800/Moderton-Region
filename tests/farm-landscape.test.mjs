import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:farm',plugins:[{name:'farm-qa',resolveId(id){if(id==='virtual:farm')return id;},load(id){if(id==='virtual:farm')return ['interior','bake','farm-landscape','mesh'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,bake,farmPlan,writeFarmLandscape,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function farm(side,seed=42){const modules=new Uint8Array(36);for(let z=0;z<3;z++)for(let x=0;x<2;x++)modules[z*6+x]=1;return {slot:19,handle:19,kind:7,style:7,x:4,z:7,w:3,d:3,floors:1,side,seed,y:2.4,progress:1,integrity:1,modules,glass:new Uint8Array(36),scars:new Uint8Array(36)}}
const intersects=(a,b)=>a.x0<b.x1-.0001&&a.x1>b.x0+.0001&&a.z0<b.z1-.0001&&a.z1>b.z0+.0001;
function triangles(bytes){const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];for(let k=0;k+96<=bytes.length;k+=96){const p=[];for(let j=0;j<3;j++){let a=k+j*32;p.push({xyz:[v.getFloat32(a,true),v.getFloat32(a+4,true),v.getFloat32(a+8,true)],n:[v.getInt8(a+12),v.getInt8(a+13),v.getInt8(a+14)],color:v.getUint32(a+16,true)&0xffffff})}out.push(p)}return out;}
function cross(a,b,c){let u=b.map((v,k)=>v-a[k]),v=c.map((v,k)=>v-a[k]);return [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];}
test('farm plots are disjoint, deterministic, varied, and reserve the real barn access on all road sides',()=>{
 for(const side of [0,1,2,3])for(let seed=0;seed<9;seed++){
  const b=farm(side,seed),i=Interior.of(b),p=farmPlan(b,i);
  assert.deepEqual(p,farmPlan(b,i));assert.ok(p.plots.length>=3);assert.ok(new Set(p.plots.map(x=>x.crop)).size>=3);
  for(const x of p.plots){const q=x.bounds;assert.ok(q.x0>=p.lot.x0&&q.x1<=p.lot.x1&&q.z0>=p.lot.z0&&q.z1<=p.lot.z1);assert.ok(!intersects(q,p.entrance));assert.ok(!intersects(q,p.siloYard));for(const other of p.plots)if(other!==x)assert.ok(!intersects(q,other.bounds));}
  const [x,z]=i.front();assert.ok(x>=p.entrance.x0&&x<=p.entrance.x1&&z>=p.entrance.z0&&z<=p.entrance.z1);
 }
});
test('actual farm mesh: all triangles finite and facing out, no crops in the access strip, same crop palette near and far',()=>{
 let nearCount=0,farCount=0;
 for(const side of [0,1,2,3]){
  const b=farm(side),i=Interior.of(b),all=[];
  for(const far of [false,true]){
   const m=new MeshWriter();m.slot=b.slot;const p=writeFarmLandscape(m,b,i,far),tri=triangles(m.data());
   assert.ok(tri.length<(far?150:600));const crops=tri.filter(q=>q.some(v=>v.xyz[1]>b.y+.037));
   assert.ok(crops.length>30);
   for(const q of tri){const [a,c,d]=q.map(v=>v.xyz),n=cross(a,c,d);assert.ok(n.reduce((s,t,k)=>s+t*q[0].n[k],0)>0,'actual mesh winding must agree with the normal');for(const v of q)assert.ok(v.xyz.every(Number.isFinite));}
   for(const q of crops){const x=q.map(v=>v.xyz[0]),z=q.map(v=>v.xyz[2]);assert.ok(!intersects({x0:Math.min(...x),x1:Math.max(...x),z0:Math.min(...z),z1:Math.max(...z)},p.entrance));}
   all.push(new Set(crops.map(q=>q[0].color)));
   const shell=bake({id:1,b,shell:true,rooms:false})[far?'far':'near'];assert.ok(Buffer.from(shell).includes(Buffer.from(m.data())),'verified that actual packed landscape is in the game shell');
   if(far)farCount+=tri.length;else nearCount+=tri.length;
  }
  assert.deepEqual(all[0],all[1]);
 }
 console.log({nearFarmLandscapeTriangles:nearCount/4,farFarmLandscapeTriangles:farCount/4});
});
test('farm barn furniture leaves valid reachable work points and every door side has a route',()=>{
 let work=0;
 for(const side of [0,1,2,3])for(const seed of [42,43,44,45]){
  const i=Interior.of(farm(side,seed));const spots=i.floor(0).spots.filter(s=>s.use==='work');assert.ok(spots.length>0);
  for(const s of spots){assert.ok(i.route({cell:i.entry,floor:0},s).length);assert.ok(i.clearStanding(s.x,s.z,s.y),'work anchor must be clear of solid furniture');work++;}
 }
 console.log({verifiedWorkSpots:work});
});
