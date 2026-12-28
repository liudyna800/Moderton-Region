import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(kind,floors,side,damage,level){
 const n=16*floors,b={slot:7,handle:7,kind,style:2,x:3,z:7,w:2,d:2,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
 const k=level*16+1;
 if(damage===1){b.glass[k]=2;b.modules[k]=3;b.integrity=.999;}
 else if(damage===2){b.scars[k]=4;b.modules[k]=1|3<<1|10<<3;b.integrity=.997;}
 else if(damage===3){b.modules[k]=128;b.scars[k]=4;b.integrity=1-1/n;}
 return b;
}
function walls(bytes,b){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),sideWalls=new Set();
 const x0=b.x*12+2.5,x1=(b.x+b.w)*12-2.5,z0=b.z*12+2.5,z1=(b.z+b.d)*12-2.5;
 let maxY=-Infinity;
 for(let a=0;a+96<=bytes.length;a+=96){
  const p=Array.from({length:3},(_,i)=>[0,4,8].map(o=>d.getFloat32(a+i*32+o,true)));
  assert.ok(p.flat().every(Number.isFinite)); maxY=Math.max(maxY,...p.map(v=>v[1]));
  const nx=d.getInt8(a+12),ny=d.getInt8(a+13),nz=d.getInt8(a+14),mat=d.getUint8(a+19)&31;
  if(ny||mat!==0&&mat!==19)continue;
  const side=nx===127&&p.every(v=>Math.abs(v[0]-x1)<.001)?1:nx===-127&&p.every(v=>Math.abs(v[0]-x0)<.001)?3:nz===127&&p.every(v=>Math.abs(v[2]-z1)<.001)?2:nz===-127&&p.every(v=>Math.abs(v[2]-z0)<.001)?0:-1;
  if(side<0)continue;
  const ymin=Math.min(...p.map(v=>v[1])),ymax=Math.max(...p.map(v=>v[1]));
  const axis=side%2?2:0,origin=side%2?z0:x0,step=4.75,umin=Math.min(...p.map(v=>v[axis])),umax=Math.max(...p.map(v=>v[axis]));
  for(let y=1;y<b.floors;y++)if(ymin<=b.y+y*3+.001&&ymax>=b.y+(y+1)*3-.001)for(let j=0;j<4;j++)if(umin<=origin+j*step+.001&&umax>=origin+(j+1)*step-.001)sideWalls.add(side+':'+y+':'+j);
 }
 return {maxY,sideWalls};
}
test('local module defects preserve unaffected tall housing floors in both LODs',()=>{
 let fixtures=0,checks=0;
 for(const [kind,floors] of [[36,12],[39,16],[40,18],[41,14]])for(let side=0;side<4;side++)for(const lvl of [1,Math.floor(floors/2),floors-1])for(let damage=1;damage<4;damage++){
  const b=building(kind,floors,side,damage,lvl),o=bake({id:1,b,shell:true,rooms:true});
  for(const bytes of [o.near,o.far]){
   const {maxY,sideWalls}=walls(bytes,b);assert.ok(maxY>=b.y+floors*3-.01,JSON.stringify({maxY,floors}));
   for(let y=1;y<floors;y++)if(y!==lvl)for(let s=0;s<4;s++)for(let j=0;j<4;j++){
    assert.ok(sideWalls.has(s+':'+y+':'+j),JSON.stringify({kind,side,lvl,damage,s,y,j}));checks++;
   }
  }
  fixtures++;
 }
 assert.equal(fixtures,144);assert.equal(checks,59904);console.log({fixtures,checks});
});

test('literal broad multi-level void has exactly matching exterior bays in both LODs',()=>{
 let fixtures=0,checks=0,missing=0;
 for(const [kind,floors] of [[36,12],[39,16],[40,18],[41,14]])for(let side=0;side<4;side++)for(let rot=0;rot<4;rot++){
  const b=building(kind,floors,side,0,0);
  for(let y=2;y<7;y++)for(let z=0;z<4;z++)for(let x=0;x<3;x++){
   let a=x,c=z;for(let k=0;k<rot;k++)[a,c]=[3-c,a];const i=y*16+c*4+a;b.modules[i]=128;b.scars[i]=4;
  }
  b.integrity=b.modules.filter(v=>v&1).length/b.modules.length;
  const o=bake({id:1,b,shell:true,rooms:true}),n=walls(o.near,b),f=walls(o.far,b);
  assert.deepEqual(n.sideWalls,f.sideWalls);
  assert.ok(n.maxY>=b.y+floors*3-.01&&f.maxY>=b.y+floors*3-.01);
  for(let y=1;y<floors;y++)for(let s=0;s<4;s++)for(let j=0;j<4;j++){
   const x=s===1?3:s===3?0:j,z=s===0?0:s===2?3:j,present=!!(b.modules[y*16+z*4+x]&1);
   for(const w of [n,f]){assert.equal(w.sideWalls.has(s+':'+y+':'+j),present,JSON.stringify({kind,side,rot,s,y,j,present}));checks++;if(!present)missing++;}
  }
  fixtures++;
 }
 assert.equal(fixtures,64);assert.equal(checks,28672);assert.equal(missing,6400);
});
