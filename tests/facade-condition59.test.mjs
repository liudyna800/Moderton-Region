import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function state(kind,style,floors,side,mark=false){
 const n=16*floors,b={slot:7,handle:7,kind,style,x:3,z:7,w:2,d:2,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 if(mark){const i=16*(floors-2)+5;b.modules[i]=3;b.scars[i]=2;b.integrity=.997;}return b;
}
function tris(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),o=[];for(let a=0;a+96<=bytes.length;a+=96){const p=Array.from({length:3},(_,i)=>[0,4,8].map(j=>d.getFloat32(a+i*32+j,true)));o.push({p,mat:d.getUint8(a+19)&31,c:d.getUint32(a+16,true)&0xffffff,flags:d.getInt8(a+15)});}return o;}
function balconies(bytes,b){const x0=b.x*12+2.5,z0=b.z*12+2.5,x1=x0+19,z1=z0+19;return tris(bytes).filter(t=>{const y=t.p.map(p=>p[1]),outside=t.p.every(([x,,z])=>b.side===0?z<=z0+.0001:b.side===1?x>=x1-.0001:b.side===2?z>=z1-.0001:x<=x0+.0001);const protrudes=t.p.some(([x,,z])=>b.side===0?z<z0-.2:b.side===1?x>x1+.2:b.side===2?z>z1+.2:x<x0-.2);return outside&&protrudes&&Math.min(...y)>b.y+3&&Math.max(...y)<b.y+b.floors*3&&(t.mat===4||t.mat===6);});}
test('unaffected residential balconies retain railings after unrelated local cosmetic wear',()=>{
 let checks=0;for(const [kind,style,floors] of [[1,1,5],[2,2,12],[36,2,12],[39,2,16],[40,2,18],[41,2,14]])for(let side=0;side<4;side++){
  const b=state(kind,style,floors,side),local=state(kind,style,floors,side,true),before=bake({id:1,b,shell:true,rooms:false}),after=bake({id:2,b:local,shell:true,rooms:false});
  for(const lod of ['near','far']){const expected=balconies(before[lod],b);assert.ok(expected.length);assert.deepEqual(balconies(after[lod],local),expected,JSON.stringify({kind,side,lod}));checks++;}
 }
 assert.equal(checks,48);
});
function backings(bytes,b,x,z,y,side){let x0=b.x*12+2.5,z0=b.z*12+2.5,step=4.75,plane=(side%2?x0+x*step+(side===1?step:0):z0+z*step+(side===2?step:0)),axis=side%2?0:2,u=side%2?2:0,base=side%2?z0+z*step:x0+x*step,lo=b.y+y*3,hi=lo+3;return tris(bytes).filter(t=>t.p.every(p=>Math.abs(p[axis]-plane)<.001)&&t.p.every(p=>p[u]>=base-.001&&p[u]<=base+step+.001&&p[1]>=lo-.001&&p[1]<=hi+.001)&&Math.max(...t.p.map(p=>p[1]))-Math.min(...t.p.map(p=>p[1]))>2.99);}
test('far interior backing across a missing neighbor has no artificial window strip',()=>{
 for(let side=0;side<4;side++){
  const b=state(40,2,18,side),x=1,z=1,y=6,d=[[0,-1],[1,0],[0,1],[-1,0]][side],i=y*16+(z+d[1])*4+x+d[0];b.modules[i]=128;b.scars[i]=4;b.integrity=.996;
  const c=bake({id:1,b,shell:true,rooms:false}),far=backings(c.far,b,x,z,y,side);assert.equal(far.length,2);assert.ok(far.every(t=>t.mat===4&&t.flags===0&&t.c===0x575d62));assert.equal(backings(c.near,b,x,z,y,side).length,0);
 }
});
