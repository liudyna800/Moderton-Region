// Ordinary decorative rendering semantics: hand-authored room states only.
import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:facade61',plugins:[{name:'facade61',resolveId:id=>id==='virtual:facade61'?id:null,load:id=>id==='virtual:facade61'?['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const rgb=hex=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
const sizes={0:[1,1,2],1:[2,2,5],2:[2,2,12],5:[2,2,8]};
const colors={0:[0x5d625a,0x9b7551],1:[0x606d76,0x6a8995],2:[0x5c717d,0x798f97],5:[0x46616b,0x6b909e]};
function fixture(kind,side){const [w,d,floors]=sizes[kind],n=w*d*4*floors;return {slot:7,handle:7,kind,style:kind,x:3,z:7,w,d,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function stripes(bytes,b){
 const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[],palette=colors[b.kind].map(rgb);
 for(let a=0;a+96<=bytes.length;a+=96){
  const mat=data.getUint8(a+19)&31,c=data.getUint32(a+16,true)&0xffffff;
  if(mat!==6||!palette.includes(c))continue;
  const n=[data.getInt8(a+12),data.getInt8(a+13),data.getInt8(a+14)];if(n[1])continue;
  const p=Array.from({length:3},(_,j)=>[0,4,8].map(o=>data.getFloat32(a+j*32+o,true)));
  const axis=n[0]?0:2,ys=p.map(v=>v[1]);
  const i=Interior.of(b),origin=axis===0?i.x0:i.z0,spacing=axis===0?i.sx:i.sz;
  const plane=p[0][axis],off=Math.abs(Math.abs((plane-origin)/spacing-Math.round((plane-origin)/spacing))*spacing-.06);
  if(off>.003||!p.every(v=>Math.abs(v[axis]-plane)<.001)||![.15,.27].some(h=>Math.abs(Math.max(...ys)-Math.min(...ys)-h)<.005))continue;
  out.push({n,c,p});
 }
 return out;
}
const draw=b=>bake({id:1,b,shell:true,rooms:false});
test('legacy home and office strips retain the exact colors and wall positions despite unrelated ordinary wear',()=>{
 let comparisons=0;
 for(const kind of [0,1,2,5])for(let side=0;side<4;side++){
  const a=fixture(kind,side),b=fixture(kind,side),k=b.modules.length-1;
  b.modules[k]=3;b.scars[k]=2;b.integrity=.9;
  const before=draw(a),after=draw(b);
  for(const lod of ['near','far']){const expected=stripes(before[lod],a);assert.ok(expected.length);assert.deepEqual(stripes(after[lod],b),expected,`${kind}/${side}/${lod}`);comparisons++;}
 }
 assert.equal(comparisons,32);
});
test('decorative strips omit absent or marked external faces and never decorate newly exposed inner room walls',()=>{
 let comparisons=0;
 for(const kind of [0,1,2,5])for(let side=0;side<4;side++){
  const a=fixture(kind,side),b=fixture(kind,side),i0=Interior.of(a),layer=i0.layer;
  // One absent corner bay on floor 1, one unrelated north-oriented face mark.
  b.modules[layer]=128;b.scars[layer]=4;
  b.scars[layer+1]=4;b.modules[layer+1]=1|(15<<3);b.integrity=.7;
  const i=Interior.of(b),before=draw(a),after=draw(b);
  for(const lod of ['near','far']){
   const old=stripes(before[lod],a),current=stripes(after[lod],b);
   assert.ok(current.length);assert.notDeepEqual(current,old);
   const south=t=>t.n[2]>0;
   // Opposite intact long side is untouched (same actual mesh vertices).
   assert.deepEqual(current.filter(south),old.filter(south));
   for(const t of current){
    const x=t.n[0]/127,z=t.n[2]/127,side0=x===1?1:x===-1?3:z===1?2:0;
    const axis=x?2:0,span=t.p.map(p=>p[axis]),floor=Math.floor((Math.min(...t.p.map(p=>p[1]))-b.y)/3);
    const lo=Math.min(...span),hi=Math.max(...span);
    for(let u=lo+.004;u<hi;u+=.13){
     const X=x?t.p[0][0]-x*.14:u,Z=z?t.p[0][2]-z*.14:u;
     const c=i.cellAt(X,Z);
     assert.ok(i.present(c,floor)&&!i.planned(i.next(c,side0),floor)&&!i.breached(c,floor,side0),`unsupported legacy trim ${kind}/${side}/${lod}/${floor}/${c}`);
    }
   }
   comparisons++;
  }
 }
 assert.equal(comparisons,32);
});

test('visible lower facade bands preserve their original color rhythm when upper display floors are omitted',()=>{
 const a=fixture(1,0),b=fixture(1,0),layer=b.w*b.d*4,visible=3;
 b.catalogueFloors=b.floors;b.floors=visible;b.modules=b.modules.slice(0,visible*layer);b.scars=b.scars.slice(0,visible*layer);b.glass=b.glass.slice(0,visible*layer);
 const before=draw(a),after=draw(b);
 for(const lod of ['near','far'])assert.deepEqual(stripes(after[lod],b),stripes(before[lod],a).filter(t=>Math.max(...t.p.map(p=>p[1]))<b.y+visible*3));
});
