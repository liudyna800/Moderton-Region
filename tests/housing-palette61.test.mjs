import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:palette61',plugins:[{name:'palette61',resolveId:id=>id==='virtual:palette61'?id:null,load:id=>id==='virtual:palette61'?['bake','housing-facades','mesh-cache'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,housingFinishFor,sameBuildingPicture,sameBuildingTopology}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function fixture(floors,integrity=1,catalogueFloors){
 const n=16*floors;
 return {slot:7,handle:7,kind:40,style:2,x:3,z:7,w:2,d:2,floors,side:0,seed:7,y:2.5,progress:1,integrity,catalogueFloors,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function northBandTint(bytes,b,floor){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),lo=b.y+floor*3+2.62,plane=b.z*12+2.5-.085;
 for(let a=0;a+96<=bytes.length;a+=96){
  if((d.getUint8(a+19)&31)!==6||d.getInt8(a+14)!==-127)continue;
  const p=Array.from({length:3},(_,i)=>[0,4,8].map(j=>d.getFloat32(a+i*32+j,true)));
  if(p.every(q=>Math.abs(q[2]-plane)<1e-4)&&Math.abs(Math.min(...p.map(q=>q[1]))-lo)<1e-4)
   return d.getUint32(a+16,true)&0xffffff;
 }
}
test('display-only upper floor hiding preserves original catalogue palette and surviving band rhythm',()=>{
 const original=fixture(18),cut=fixture(17,1,18),worn=fixture(17,.98,18);
 const theme=housingFinishFor(original);
 assert.ok(theme);
 assert.deepEqual(housingFinishFor(cut),theme);
 assert.deepEqual(housingFinishFor(worn),theme);
 const full=bake({id:1,b:original,shell:true,rooms:false}),truncated=bake({id:2,b:cut,shell:true,rooms:false}),updated=bake({id:3,b:worn,shell:true,rooms:false});
 for(const lod of ['near','far']){
  assert.equal(northBandTint(full[lod],original,17),theme.accent);
  assert.equal(northBandTint(full[lod],original,16),theme.trim);
  assert.equal(northBandTint(truncated[lod],cut,16),theme.trim);
  assert.equal(northBandTint(updated[lod],worn,16),theme.trim);
 }
});
test('legacy lower-floor custom catalogue ID does not change palette with visual condition; cache distinguishes declared identity',()=>{
 const custom=fixture(17,1),worn=fixture(17,.98),sameVisibleActualCatalogue=fixture(17,1,18);
 assert.equal(housingFinishFor(custom),undefined);
 assert.equal(housingFinishFor(worn),undefined);
 assert.ok(housingFinishFor(sameVisibleActualCatalogue));
 assert.equal(sameBuildingPicture(custom,sameVisibleActualCatalogue),false);
 assert.equal(sameBuildingTopology(custom,sameVisibleActualCatalogue),false);
});
