import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:disconnect',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:disconnect')return id},load(id){if(id==='virtual:disconnect')return ['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const directions=[[0,-1],[1,0],[0,1],[-1,0]];
function fixture(side,present){
 const layers=5,n=16*layers,modules=new Uint8Array(n);
 modules.fill(1,0,16); // ordinary main block underneath
 const x=side%2===0?0:side===1?3:0,z=side%2===0?side===2?3:0:0;
 if(present)modules[3*16+z*4+x]=1;
 return {b:{slot:5,handle:5,kind:40,style:2,x:3,z:7,w:2,d:2,floors:layers,side,seed:7,y:2.5,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)},cell:z*4+x};
}
function faceCounts(bytes,b,cell){
 const i=Interior.of(b);assert.ok(i);const [x,z]=i.centre(cell),[dx,dz]=directions[b.side];
 const offset=dx?i.sx/2:i.sz/2,face=[x+dx*offset,z+dz*offset];
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let wall=0,balcony=0;
 for(let k=0;k+96<=bytes.length;k+=96){
  const p=Array.from({length:3},(_,j)=>[0,4,8].map(o=>d.getFloat32(k+j*32+o,true)));
  if(p.some(v=>v[1]<b.y+9-1e-4||v[1]>b.y+12+1e-4))continue;
  const mat=d.getUint8(k+19)&31,dist=p.map(v=>(v[0]-face[0])*dx+(v[2]-face[1])*dz);
  if(mat===0&&dist.every(v=>Math.abs(v)<.001))wall++;
  if((mat===4||mat===6)&&dist.every(v=>v>=-.001)&&dist.some(v=>v>.2))balcony++;
 }
 return {wall,balcony};
}
test('explicit disconnected live module renders original facade and decoration; removing that module removes its balcony and facade',()=>{
 let cases=0;
 for(let side=0;side<4;side++){
  const a=fixture(side,true),c=fixture(side,false);
  assert.ok(Interior.of(a.b).present(a.cell,3));
  assert.ok(!Interior.of(c.b).present(c.cell,3));
  const before=bake({id:1,b:a.b,shell:true,rooms:false}),after=bake({id:2,b:c.b,shell:true,rooms:false});
  for(const lod of ['near','far']){
   const p=faceCounts(before[lod],a.b,a.cell),q=faceCounts(after[lod],c.b,c.cell);
   assert.ok(p.wall>=2 && p.balcony>0,JSON.stringify({side,lod,p}));
   assert.deepEqual(q,{wall:0,balcony:0});cases++;
  }
 }
 console.log({cases});
});
