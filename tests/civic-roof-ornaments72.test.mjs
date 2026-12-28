// Hand-authored ordinary architectural setbacks: no simulation or damage model.
import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

const fixture=style=>{
 const n=36*3;
 return {slot:7,handle:7,kind:style,style,x:3,z:4,w:3,d:3,floors:3,side:0,seed:7,y:3,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
};
function ornamentVertices(bytes,b){
 const top=b.y+b.floors*3,d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let n=0;
 for(let a=0;a+32<=bytes.length;a+=32){
  const y=d.getFloat32(a+4,true);
  // Police beacon is shorter than the parapet and has its own unique pigment.
  if(b.style===14){
   if(y>=top&&d.getUint32(a+16,true)%0x1000000===0xd05f2b&&(d.getUint8(a+19)&31)===11)n++;
  }else if(y>top+.60)n++;
 }
 return n;
}
function draw(b){return bake({id:1,b,shell:true,rooms:false});}
for(const style of [13,14,15,16])test('decorative civic rooftop fixture has a complete mounting surface, style '+style,()=>{
 const b=fixture(style);
 const other={...b,modules:b.modules.slice()};other.modules[72+30]=0;
 const setback={...b,modules:b.modules.slice()};setback.modules[72+(style===13?5:14)]=0;
 const healthy=draw(b),unrelated=draw(other),empty=draw(setback);
 for(const lod of ['near','far']){
  const count=ornamentVertices(healthy[lod],b);
  assert.ok(count>0, style+'/'+lod+' missing healthy ornament');
  assert.equal(ornamentVertices(unrelated[lod],b),count,style+'/'+lod+' unrelated setback removed roof fixture');
  assert.equal(ornamentVertices(empty[lod],b),0,style+'/'+lod+' unsupported roof decoration');
 }
});
