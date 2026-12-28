import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:housing54',plugins:[{name:'housing54',resolveId:id=>id==='virtual:housing54'?id:null,load:id=>id==='virtual:housing54'?['bake','interior','mesh','housing-facades'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior,MeshWriter,housingFinish,writeHousingAccents}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const defs=[[30,0,1,1,1],[31,0,1,1,2],[32,0,2,1,2],[33,1,2,2,3],[34,1,2,2,5],[35,1,2,2,9],[36,2,2,2,12],[37,1,3,3,5],[38,1,3,2,7],[39,2,2,2,16],[40,2,2,2,18],[41,2,2,2,14]];
const DIR=[[0,-1],[1,0],[0,1],[-1,0]];
function building(def,side,cut=false){
 const [kind,style,w,d,floors]=def,nx=w*2,nz=d*2,n=nx*nz*floors;
 const modules=new Uint8Array(n).fill(1);
 if(cut&&style===1)for(let y=0;y<floors;y++)for(let z=nz/2;z<nz;z++)for(let x=nx/2;x<nx;x++)modules[y*nx*nz+z*nx+x]=0;
 return {slot:7,handle:7,kind,style,x:3,z:7,w,d,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function mesh(bytes){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];
 for(let a=0;a+96<=bytes.length;a+=96)out.push({xyz:Array.from({length:3},(_,i)=>[0,4,8].map(o=>d.getFloat32(a+i*32+o,true))),n:[d.getInt8(a+12),d.getInt8(a+13),d.getInt8(a+14)],mat:d.getUint8(a+19)&31,rgb:d.getUint32(a+16,true)&0xffffff});
 return out;
}
function accents(b,far){
 const i=Interior.of(b)??Interior.of({...b,progress:1}),m=new MeshWriter();m.coarse=far;
 writeHousingAccents(m,b,i,{x0:i.x0,z0:i.z0,sx:i.sx,sz:i.sz,nx:i.nx,nz:i.nz,floors:b.floors},housingFinish(b.kind),far);
 return {i,mesh:mesh(m.data())};
}
test('all twelve residential kinds have distinct shell colors, bounded near/far meshes and real accessible front doors',()=>{
 let near=0,far=0;const colors=new Set();
 for(const def of defs)for(let side=0;side<4;side++){
  const b=building(def,side,def[1]===1),i=Interior.of(b);
  assert.ok(i);
  colors.add(housingFinish(b.kind).wall);
  const {near:n,far:f}=bake({id:1,b,shell:true,rooms:false});
  assert.ok(n.length>0&&f.length>0);
  for(const tri of [...mesh(n),...mesh(f)])assert.ok(tri.xyz.flat().every(Number.isFinite)&&tri.xyz.every(p=>p[0]>=b.x*12-.01&&p[0]<=(b.x+b.w)*12+.01&&p[2]>=b.z*12-.01&&p[2]<=(b.z+b.d)*12+.01),'within lot: '+b.kind);
  const [fx,fz]=i.front(),[dx,dz]=DIR[side];
  assert.notEqual(Interior.step([i],fx-dx*.35,fz-dz*.35,b.y,()=>b.y),null,'door still admits person');
  near+=n.length/96;far+=f.length/96;
 }
 assert.equal(colors.size,12);
 assert.ok(far<near);console.log({types:colors.size,orientations:48,near,far});
});
test('actual added facade trim follows present exposed bays, leaves window and door openings clear and preserves distant major colors',()=>{
 let count=0;
 for(const def of defs)for(let side=0;side<4;side++){
  const b=building(def,side,true),i=Interior.of(b),n=accents(b,false).mesh,f=accents(b,true).mesh;
  assert.ok(n.length>=f.length&&f.length>0);
  const nearColors=new Set(n.map(t=>t.rgb));for(const t of f)assert.ok(nearColors.has(t.rgb));
  for(const t of n){
   const {xyz,n:normal}=t;
   assert.ok(xyz.flat().every(Number.isFinite));
   const minY=Math.min(...xyz.map(p=>p[1])),maxY=Math.max(...xyz.map(p=>p[1]));
   if(normal[1]||minY-y0(b)>2.19&&maxY-y0(b)<2.30)continue; // entry cap/light
   const [ex,ez]=[normal[0]/127,normal[2]/127],floor=Math.floor((minY-b.y)/3);
   const aa=xyz.map(p=>ex?p[2]:p[0]),a=Math.min(...aa),c=Math.max(...aa);
   // Sample across every triangle's horizontal span; every sample must
   // be supported by a real module rather than bridge across a cutout.
   for(let u=a+.003;u<c;u+=.2){
    const X=ex?xyz[0][0]-ex*.14:u,Z=ez?xyz[0][2]-ez*.14:u;
    const inner=i.cellAt(X,Z),outer=i.cellAt(X+ex*.28,Z+ez*.28);
    assert.ok(i.present(inner,floor)&&!i.present(outer,floor),'unsupported trim at '+b.kind+' side '+side);
    const local=ex?(u-i.z0)/i.sz:(u-i.x0)/i.sx;
    const fraction=local-Math.floor(local);
    if(fraction>.24&&fraction<.76)assert.ok(maxY<=b.y+floor*3+.9+1e-4||minY>=b.y+floor*3+2.46-1e-4,'trim overlaps window');
   }
   if(floor===0&&side===b.side&&minY-b.y<2.15){
    const [fx,fz]=i.front(),[dx,dz]=DIR[b.side],frontOff=(xyz[0][0]-fx)*dx+(xyz[0][2]-fz)*dz;
    if(Math.abs(frontOff-.085)<.002){
     const center=dx?fz:fx;
     assert.ok(c<=center-.79||a>=center+.79||a>center+2||c<center-2,'trim overlaps real entrance');
    }
   }
   count++;
  }
 }
 console.log({checkedTrimTriangles:count});
});
function y0(b){return b.y;}

// Sample actual baked overlay faces at the centre of each original bay.
// Horizontal runs may split without changing the colour of intact bays.
function bandSamples(b, bytes) {
 const i=Interior.of(b), out=new Map(), offset=b.kind>=30?.085:.06, by=new Map();
 for(const t of mesh(bytes)){
  if(t.mat!==6||t.n[1])continue;
  const dx=t.n[0]/127,dz=t.n[2]/127;if(!dx&&!dz)continue;
  const axis=dx?0:2,y=Math.floor((Math.min(...t.xyz.map(p=>p[1]))-b.y+1e-4)/3);
  const key=[dx,dz,Math.round(t.xyz[0][axis]*1000),y].join(',');
  if(!by.has(key))by.set(key,[]);by.get(key).push(t);
 }
 for(let y=0;y<b.floors;y++)for(let c=0;c<i.layer;c++)for(let s=0;s<4;s++){
  if(!i.planned(c,y)||i.planned(i.next(c,s),y))continue;
  const [dx,dz]=DIR[s], [x,z]=i.centre(c), edge=dx?x+dx*(i.sx/2+offset):z+dz*(i.sz/2+offset), u=dx?z:x, axis=dx?0:2,tangent=dx?2:0, h=b.y+y*3+(b.kind>=30?2.70:2.76);
  const colors=(by.get([dx,dz,Math.round(edge*1000),y].join(','))??[]).filter(t=>t.mat===6&&t.n[0]===dx*127&&t.n[2]===dz*127&&t.xyz.every(p=>Math.abs(p[axis]-edge)<.001)&&Math.min(...t.xyz.map(p=>p[tangent]))<u&&Math.max(...t.xyz.map(p=>p[tangent]))>u&&Math.min(...t.xyz.map(p=>p[1]))<h&&Math.max(...t.xyz.map(p=>p[1]))>h).map(t=>t.rgb);
  out.set(`${y}:${c}:${s}`,[...new Set(colors)].sort((a,c)=>a-c));
 }
 return out;
}
test('all residential and ordinary office bands retain colours on unchanged planned wall bays, both LODs and four entrances',()=>{
 let cases=0;
 for(const def of [...defs,[0,0,1,1,2],[1,1,2,2,5],[2,2,2,2,12],[5,5,2,2,5]])for(let side=0;side<4;side++){
  const b=building(def,side), i=Interior.of(b), floor=Math.min(1,b.floors-1), cell=0, k=floor*i.layer+cell;
  const fresh=()=>building(def,side);
  const local=fresh();local.integrity=.8;local.modules[k]=3;local.scars[k]=1;
  const missing=fresh();missing.integrity=.8;missing.modules[k]=128;
  const oneSide=fresh();oneSide.integrity=.8;oneSide.scars[k]=4;
  const before=bake({id:1,b,shell:true,rooms:false});
  const restored=bake({id:2,b:fresh(),shell:true,rooms:false});
  const changed=[local,missing,oneSide].map(b=>bake({id:3,b,shell:true,rooms:false}));
  for(const lod of ['near','far']){
   const a=bandSamples(b,before[lod]);assert.ok(a.size);assert.ok([...a.values()].every(v=>v.length),'precondition '+JSON.stringify({def,side,lod}));
   assert.deepEqual(restored[lod],before[lod]);
   for(let j=0;j<changed.length;j++){
    const actual=bandSamples([local,missing,oneSide][j],changed[j][lod]);
    for(const [key,v] of a){const [y,c,s]=key.split(':').map(Number);const absent=y===floor&&c===cell&&(j===1||j===2&&s===0);assert.deepEqual(actual.get(key),absent?[]:v,JSON.stringify({def,side,lod,key,j}));}
    cases++;
   }
  }
 }
 assert.equal(cases,384);
});
test('unfinished catalogue buildings still omit decorative overlays',()=>{
 for(const def of defs){const b=building(def,0);b.progress=.4;assert.equal(accents(b,false).mesh.length,0);assert.equal(accents(b,true).mesh.length,0);}
});
test('catalogue accents do not decorate newly exposed internal faces',()=>{
 for(const def of defs)for(let side=0;side<4;side++){
  const b=building(def,side,true), i=Interior.of(b), y=Math.min(1,b.floors-1);
  const c=Array.from({length:i.layer},(_,c)=>c).find(c=>i.present(c,y)&&c!==i.entry);
  b.modules[y*i.layer+c]=128;b.integrity=.8;
  for(const far of [false,true])for(const t of accents(b,far).mesh){
   if(t.n[1]||t.mat!==6)continue;
   const [dx,dz]=[t.n[0]/127,t.n[2]/127],minY=Math.min(...t.xyz.map(p=>p[1])),maxY=Math.max(...t.xyz.map(p=>p[1]));
   if(minY-b.y>2.19&&maxY-b.y<2.30)continue;
   const f=Math.floor((minY-b.y+1e-4)/3),a=t.xyz.map(p=>dx?p[2]:p[0]);
   for(let u=Math.min(...a)+.003;u<Math.max(...a);u+=.2){
    const x=dx?t.xyz[0][0]-dx*.14:u,z=dz?t.xyz[0][2]-dz*.14:u;
    assert.ok(i.present(i.cellAt(x,z),f)&&!i.planned(i.cellAt(x+dx*.28,z+dz*.28),f),'new interior overlay '+JSON.stringify({def,side,far,f}));
   }
  }
 }
});
