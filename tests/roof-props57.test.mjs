import {rolldown} from 'rolldown';
import assert from 'node:assert/strict';
import test from 'node:test';
const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
test('roof props never extend over a missing upper bay in either LOD',()=>{
 const b={slot:7,handle:7,kind:40,style:2,x:3,z:7,w:2,d:2,floors:18,side:0,seed:1,y:2.5,progress:1,integrity:1,modules:new Uint8Array(16*18).fill(1),glass:new Uint8Array(16*18),scars:new Uint8Array(16*18)};
 function overhang(mesh,missing){
  const top=b.y+b.floors*3,d=new DataView(mesh.buffer,mesh.byteOffset,mesh.byteLength),step=4.75,x0=b.x*12+2.5,z0=b.z*12+2.5,pts=[];
  for(let a=0;a+32<=mesh.length;a+=32){
   const x=d.getFloat32(a,true),y=d.getFloat32(a+4,true),z=d.getFloat32(a+8,true),mat=d.getUint8(a+19)&31;
   if(mat!==6||y<top+.05)continue;
   const cx=Math.floor((x-x0)/step),cz=Math.floor((z-z0)/step);
   if(cx===missing%4&&cz===Math.floor(missing/4))pts.push([x,y,z]);
  }
  return pts;
 }
 let cases=0;
 for(let seed=1;seed<=15;seed++)for(let miss=0;miss<16;miss++){
  const m={...b,seed,modules:b.modules.slice(),scars:b.scars.slice(),integrity:.996};
  m.modules[17*16+miss]=128;m.scars[17*16+miss]=4;
  const c=bake({id:1,b:m,shell:true,rooms:false});
  assert.equal(overhang(c.near,miss).length,0,JSON.stringify({seed,miss,lod:'near'}));
  assert.equal(overhang(c.far,miss).length,0,JSON.stringify({seed,miss,lod:'far'}));cases+=2;
 }
 assert.equal(cases,480);
});
