import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:qa59',plugins:[{name:'qa59',resolveId(id){if(id==='virtual:qa59')return id;},load(id){if(id==='virtual:qa59')return ['mesh','interior','bake'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {MeshWriter,Interior,bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(seed,side){
 const floors=5,w=2,d=2,n=w*d*4*floors,level=3;
 const b={slot:15,handle:16,kind:34,style:1,x:5,z:7,w,d,floors,side,seed,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:true,detail:0};
 // Hand-authored abstract exposed rooms next to a two-level opening.
 // No event/damage-production systems are involved.
 const i=Interior.of(b),rot=(x,z)=>{for(let k=0;k<side;k++)[x,z]=[3-z,x];return z*4+x;};
 const gone=rot(0,0),edge=rot(1,0);
 if(!i.planned(gone,level)||!i.planned(edge,level)||edge===i.stairs)return null;
 for(const y of [level-1,level,level+1]){b.modules[y*16+gone]=128;b.scars[y*16+gone]=0;}
 b.scars[level*16+edge]=3|1<<(2+side);b.modules[level*16+edge]=1|3<<1|8<<3;
 b.integrity=b.modules.filter(x=>x&1).length/n;
 return {b:{...b},level,edge,gone};
}
const key=(a)=>a.slice(0,8).join('|');
function actualItems(i,y){
 const f=i.floor(y),raw=new Map(),originals=new Map(),actual=new Map(),base=i.b.y+y*3;
 for(const p of f.pieces){if(!p.item)continue;const k=key([p.x0,p.y0,p.z0,p.x1,p.y1,p.z1,p.color,p.mat]);raw.set(k,p.item);const old=originals.get(p.item);originals.set(p.item,{cell:p.cell,bottom:Math.min(old?.bottom??Infinity,p.y0)});}
 const m=new MeshWriter();
 for(const method of ['box','soft']){const run=m[method].bind(m);m[method]=(...a)=>{
  const start=m.count;run(...a);const id=raw.get(key(a));if(!id)return;
  const data=m.since(start),v=new DataView(data.buffer,data.byteOffset,data.byteLength),q=actual.get(id)??{xmin:Infinity,xmax:-Infinity,zmin:Infinity,zmax:-Infinity,bottom:Infinity};
  for(let k=0;k<data.byteLength;k+=32){const x=v.getFloat32(k,true),Y=v.getFloat32(k+4,true),z=v.getFloat32(k+8,true);assert.ok([x,Y,z].every(Number.isFinite));q.xmin=Math.min(q.xmin,x);q.xmax=Math.max(q.xmax,x);q.zmin=Math.min(q.zmin,z);q.zmax=Math.max(q.zmax,z);q.bottom=Math.min(q.bottom,Y);}
  actual.set(id,q);
 };}
 i.write(m,y,y,true);
 return [...actual].map(([id,a])=>({...a,...originals.get(id),originalBottom:originals.get(id).bottom,bottom:a.bottom,id})).filter(a=>a.originalBottom<=base+.18);
}
function surfaceIssue(i,a,y){
 // Independent nine-point sampling of the actual rendered item envelope.
 const landed=Math.max(0,Math.min(y,Math.round((a.bottom-i.b.y)/3)));
 const xs=[a.xmin+.004,(a.xmin+a.xmax)/2,a.xmax-.004],zs=[a.zmin+.004,(a.zmin+a.zmax)/2,a.zmax-.004],heights=[];
 for(const x of xs)for(const z of zs){if(i.cellAt(x,z)!==a.cell)return 'outside assigned module';heights.push(i.land(a.cell,landed,x,z));}
 const hi=Math.max(...heights),lo=Math.min(...heights);
 if(hi-lo>.4)return 'footprint crosses missing slab';
 if(a.bottom>hi+.2)return 'floating above support';
 if(a.bottom<hi-.3)return 'embedded in surviving surface';
 return null;
}

test('actual exposed-room furniture rests on one existing game surface',()=>{
 let checks=0,damaged=0,adjacent=0;const failures=[];
 for(let seed=1;seed<=12;seed++)for(let side=0;side<4;side++){
  const f=fixture(seed,side);if(!f)continue;
  const i=Interior.of(f.b),level=f.level;
  for(const item of actualItems(i,level)){
   if(!i.exposed(item.cell,level))continue;
   if(i.slab(item.cell,level)>0||i.mess(item.cell,level)>1)damaged++;else adjacent++;
   checks++;
   const issue=surfaceIssue(i,item,level);if(issue)failures.push({seed,side,id:item.id,cell:item.cell,issue});
  }
 }
 console.log({checks,damaged,adjacent,failures:failures.length,sample:failures.slice(0,10)});
 assert.ok(checks>0&&damaged>0,'fixture must exercise real displayed damaged furniture');
 assert.equal(failures.length,0,'unsupported actual pieces must not appear as hanging clutter');
});


function actualLoose(i,y){
 const m=new MeshWriter(),out=[],run=m.box.bind(m);
 m.box=(...a)=>{
  const start=m.count,loose=!!m.move&&a[1]===0;
  run(...a);if(!loose)return;
  const cell=i.cellAt((a[0]+a[3])/2,(a[2]+a[5])/2);if(cell<0)return;
  const data=m.since(start),d=new DataView(data.buffer,data.byteOffset,data.byteLength),q={xmin:Infinity,xmax:-Infinity,zmin:Infinity,zmax:-Infinity,bottom:Infinity,cell};
  for(let k=0;k<data.byteLength;k+=32){const x=d.getFloat32(k,true),Y=d.getFloat32(k+4,true),z=d.getFloat32(k+8,true);assert.ok([x,Y,z].every(Number.isFinite));q.xmin=Math.min(q.xmin,x);q.xmax=Math.max(q.xmax,x);q.zmin=Math.min(q.zmin,z);q.zmax=Math.max(q.zmax,z);q.bottom=Math.min(q.bottom,Y);}
  if(Number.isFinite(q.bottom))out.push(q);
 };
 i.write(m,y,y,true);return out;
}
test('loose actual decorative chunks land on one visible game surface',()=>{
 let checks=0;const failures=[];
 for(let seed=1;seed<=12;seed++)for(let side=0;side<4;side++){
  const f=fixture(seed,side);if(!f)continue;const i=Interior.of(f.b);
  for(const prop of actualLoose(i,f.level)){checks++;const issue=surfaceIssue(i,prop,f.level);if(issue)failures.push({seed,side,cell:prop.cell,issue});}
 }
 console.log({looseChecks:checks,looseFailures:failures.length,sample:failures.slice(0,6)});
 assert.ok(checks>100,'fixture must test actual loose chunks');
 assert.equal(failures.length,0,'loose chunks cannot hover above holes or on nothing');
});

function meshCheck(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);assert.ok(bytes.length>0);assert.equal(bytes.length%96,0);for(let o=0;o<bytes.length;o+=32)assert.ok([d.getFloat32(o,true),d.getFloat32(o+4,true),d.getFloat32(o+8,true)].every(Number.isFinite));}
function exteriorWalls(bytes,b,level){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);const x0=b.x*12+2.5,z0=b.z*12+2.5,x1=(b.x+b.w)*12-2.5,z1=(b.z+b.d)*12-2.5,step=4.75,Y=b.y+level*3,out=new Set();for(let o=0;o<bytes.length;o+=96){const mat=d.getUint8(o+19)&31;if(mat!==0&&mat!==19)continue;const p=Array.from({length:3},(_,n)=>[0,4,8].map(k=>d.getFloat32(o+n*32+k,true)));const [nx,ny,nz]=[12,13,14].map(v=>d.getInt8(o+v));if(ny)continue;const s=nx===127&&p.every(a=>Math.abs(a[0]-x1)<.001)?1:nx===-127&&p.every(a=>Math.abs(a[0]-x0)<.001)?3:nz===127&&p.every(a=>Math.abs(a[2]-z1)<.001)?2:nz===-127&&p.every(a=>Math.abs(a[2]-z0)<.001)?0:-1;if(s<0||Math.min(...p.map(a=>a[1]))>Y+.001||Math.max(...p.map(a=>a[1]))<Y+3-.001)continue;const axis=s%2?2:0,origin=s%2?z0:x0,lo=Math.min(...p.map(a=>a[axis])),hi=Math.max(...p.map(a=>a[axis]));for(let k=0;k<4;k++)if(lo<=origin+k*step+.001&&hi>=origin+(k+1)*step-.001)out.add(`${s}:${k}`);}return [...out].sort();}
test('abstract exposed room scene has finite shell/wreck vertices and matching distant bays',()=>{
 let cases=0;
 for(let seed=1;seed<=4;seed++)for(let side=0;side<4;side++){
  const f=fixture(seed,side);if(!f)continue;
  const r=bake({id:1,b:f.b,shell:true,rooms:true});for(const v of [r.near,r.far,r.wreck])meshCheck(v);
  for(const y of [0,f.level-1,f.level+1])assert.deepEqual(exteriorWalls(r.near,f.b,y),exteriorWalls(r.far,f.b,y));
  cases++;
 }
 assert.ok(cases>=8);console.log({meshCases:cases});
});
