import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
import {createHash} from 'node:crypto';
import {withoutFarParapets} from './parapet-snapshot.fixture.mjs';
const root=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:visual64',plugins:[{name:'visual64',resolveId(id){if(id==='virtual:visual64')return id},load(id){if(id==='virtual:visual64')return ['bake','interior','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await b.generate({format:'esm'});
const {bake,Interior,hash}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const rgb=h=>((h&255)<<16)|(h&0xff00)|(h>>16);
const dirs=[[0,-1],[1,0],[0,1],[-1,0]];
function building(kind,side){
 const [style,w,d,floors]=({0:[0,1,1,1],5:[5,2,2,3],6:[6,3,2,2],7:[7,3,3,1],11:[11,2,2,2],26:[26,3,2,1],27:[27,3,2,2],30:[0,1,1,1],31:[0,1,1,2],32:[0,2,1,2]})[kind];
 const n=w*d*4*floors,modules=new Uint8Array(n).fill(1);
 if(kind===7){modules.fill(0);for(let z=0;z<3;z++)for(let x=0;x<2;x++)modules[z*6+x]=1;}
 return {slot:7,handle:7,kind,style,x:3,z:7,w,d,floors,side,seed:42,y:2.5,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function triangles(bytes){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 return Array.from({length:bytes.length/96},(_,i)=>{const a=i*96;return {p:Array.from({length:3},(_,j)=>[0,4,8].map(k=>d.getFloat32(a+j*32+k,true))),mat:d.getUint8(a+19)&31,c:d.getUint32(a+16,true)&0xffffff};});
}
function shell(b){const r=bake({id:1,b,shell:true,rooms:false});return ['near','far'].map(k=>triangles(r[k]));}
function overlap(t,x0,z0,x1,z1){
 const xs=t.p.map(p=>p[0]),zs=t.p.map(p=>p[2]);
 return Math.min(...xs)<x1-1e-4&&Math.max(...xs)>x0+1e-4&&Math.min(...zs)<z1-1e-4&&Math.max(...zs)>z0+1e-4;
}
function bounds(i,c){const [x,z]=i.centre(c);return [x-i.sx/2,z-i.sz/2,x+i.sx/2,z+i.sz/2];}
function change(b,c,y,scar=0,missing=true){
 const r={...b,modules:b.modules.slice(),scars:b.scars.slice(),integrity:.98};
 const at=y*b.w*b.d*4+c;if(missing)r.modules[at]=128;
 r.scars[at]=scar;return r;
}
test('pitched roofs preserve each other modules when one explicit catalogue bay is unavailable, even without a cosmetic flag',()=>{
 let checks=0;
 for(const kind of [0,7,26,27,30,31,32])for(let side=0;side<4;side++){
  const b=building(kind,side),i=Interior.of(b),last=b.floors-1;
  const planned=Array.from({length:i.layer},(_,k)=>k).filter(k=>i.present(k,last));
  for(const c of planned){
   const r=change(b,c,last),tiles=shell(r).map(ts=>ts.filter(t=>t.mat===2));
   for(const mesh of tiles){
    assert.ok(mesh.length>0,JSON.stringify({kind,side,c})+': other roof bays must remain');
    assert.ok(mesh.every(t=>!overlap(t,...bounds(i,c))),JSON.stringify({kind,side,c})+': roof spans unavailable bay');
    for(const k of planned)if(k!==c)assert.ok(mesh.some(t=>overlap(t,...bounds(i,k))),JSON.stringify({kind,side,c,k})+': valid neighbour loses roof');
    checks++;
   }
   assert.deepEqual(tiles[0],tiles[1]);
  }
 }
 console.log({roofRotationLodChecks:checks});assert.equal(checks,592);
});
function frontStrip(ts,b,planeOffset,colors){
 const i=Interior.of(b),[px,pz]=i.front(),[dx,dz]=dirs[b.side];
 return ts.filter(t=>colors.includes(t.c)&&t.p.every(([x,,z])=>Math.abs((x-px)*dx+(z-pz)*dz-planeOffset)<.001));
}
function opposite(i,side){const nx=i.nx,nz=i.nz;return side===0?(nz-1)*nx+Math.floor(nx/2):side===2?Math.floor(nx/2):side===1?Math.floor(nz/2)*nx:Math.floor(nz/2)*nx+nx-1;}
test('ordinary factory front cladding survives unrelated rear module visibility without changing either LOD; missing front bay remains clear',()=>{
 let checks=0;
 const colors=[0x526575,0x48535a,0x437b88,0x647e55,0x9c6749,0xd7e8e4].map(rgb);
 for(let side=0;side<4;side++){
  const b=building(6,side),i=Interior.of(b),remote=opposite(i,side),r=change(b,remote,1,2);
  const base=shell(b),after=shell(r);
  const front=i.entry;
  const local=shell(change(b,front,1,4));
  for(let k=0;k<2;k++){
   const expected=frontStrip(base[k],b,.012,colors),actual=frontStrip(after[k],r,.012,colors);
   assert.ok(expected.length>10);assert.deepEqual(actual,expected,JSON.stringify({side,k}));
   const affected=frontStrip(local[k],b,.012,colors),[x0,z0,x1,z1]=bounds(i,front);
   const lo=side%2?z0:x0,hi=side%2?z1:x1,axis=side%2?2:0;
   assert.ok(affected.length>0);
   assert.ok(affected.every(t=>Math.min(...t.p.map(p=>p[1]))<b.y+3||Math.max(...t.p.map(p=>p[axis]))<=lo+1e-4||Math.min(...t.p.map(p=>p[axis]))>=hi-1e-4));
   checks++;
  }
 }
 console.log({factoryFrontLodChecks:checks});
});
function warehouseFascia(ts,b){
 const i=Interior.of(b),[px,pz]=i.front(),[dx,dz]=dirs[b.side],c=rgb([0x457586,0x786647,0x55735e][hash(b.seed)%3]);
 return ts.filter(t=>t.c===c&&t.mat===6&&t.p.every(([x,y,z])=>{const d=(x-px)*dx+(z-pz)*dz;return d>.014&&d<.101&&y>=b.y+2.719&&y<=b.y+2.901;}));
}
test('warehouse fascia retains original color and exact geometry when an unrelated rear bay changes; open front bay has no floating decor',()=>{
 let checks=0;
 for(let side=0;side<4;side++){
  const b=building(26,side),i=Interior.of(b),r=change(b,opposite(i,side),0,2,true);
  const expected=shell(b),after=shell(r);
  const local=shell(change(b,i.entry,0,4,true)),[x0,z0,x1,z1]=bounds(i,i.entry);
  const lo=side%2?z0:x0,hi=side%2?z1:x1,axis=side%2?2:0;
  for(let k=0;k<2;k++){
   const base=warehouseFascia(expected[k],b),got=warehouseFascia(after[k],r);
   assert.ok(base.length>0);assert.deepEqual(got,base,JSON.stringify({side,k}));
   const remain=warehouseFascia(local[k],b);
   assert.ok(remain.length>0);assert.ok(remain.every(t=>Math.max(...t.p.map(p=>p[axis]))<=lo+1e-4||Math.min(...t.p.map(p=>p[axis]))>=hi-1e-4));
   checks++;
  }
 }
 console.log({warehouseFrontLodChecks:checks});
});

test('healthy civilian mesh snapshots include closed distant parapets while all other triangles, materials and flags remain identical',()=>{
 const h=createHash('sha256'),stable=createHash('sha256');let bytes=0,stableBytes=0;
 for(const kind of [0,5,6,7,11,26,27,30,31,32])for(let side=0;side<4;side++){
  const b=building(kind,side),r=bake({id:1,b,shell:true,rooms:false});
  for(const data of [r.near,r.far]){h.update(data);bytes+=data.byteLength;}
  for(const data of [r.near,withoutFarParapets(r.far,b)]){stable.update(data);stableBytes+=data.byteLength;}
 }
 assert.equal(h.digest('hex'),'a33ccdcfd5790f27c4bcd8a330593cf9753c234edddd198cb78f240ce48b02d6');assert.equal(bytes,2623296);
 // Computed on the original 0.0.71 meshes, removing the old rail triangles.
 assert.equal(stable.digest('hex'),'f1f4d6acd2b84814b9b1f718977baee9dde7fc9560d3d383c0604cc5ae2c17f9');assert.equal(stableBytes,2607936);
});
