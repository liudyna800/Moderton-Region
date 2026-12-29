import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:open-plan',plugins:[{name:'open-plan',resolveId(id){if(id==='virtual:open-plan')return id;},load(id){if(id==='virtual:open-plan')return ['interior','bake','mesh'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,bake,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function fixture(side,style=5){
 const w=2,d=2,floors=5,n=w*d*4*floors;
 return {slot:17,handle:17,kind:style,style,x:3,z:7,w,d,floors,side,seed:7,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function hasFace(bytes,i,c,y,side){
 // Sample an actual coplanar outward-facing opaque triangle from the
 // merged mesh. A full-cell face can span several bays and storeys at LOD.
 const [cx,cz]=i.centre(c),sx=i.sx,sz=i.sz;
 const axis=side%2?0:2,u=side%2?2:0,plane=side%2?cx+(side===1?sx:-sx)/2:cz+(side===2?sz:-sz)/2;
 const along=side%2?cz:cx,lo=i.b.y+y*3,mid=lo+1.5;
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 for(let o=0;o+96<=d.byteLength;o+=96){
  const mat=d.getUint8(o+19)&31,color=d.getUint32(o+16,true)&0xffffff;
  // Flat dark placeholder used by the ordinary far shell.
  if(mat!==4||color!==0x575d62)continue;
  const p=Array.from({length:3},(_,k)=>[0,4,8].map(j=>d.getFloat32(o+k*32+j,true)));
  if(!p.every(v=>Math.abs(v[axis]-plane)<.001))continue;
  if(Math.min(...p.map(v=>v[u]))<=along&&Math.max(...p.map(v=>v[u]))>=along&&Math.min(...p.map(v=>v[1]))<=mid&&Math.max(...p.map(v=>v[1]))>=mid)return true;
 }
 return false;
}
test('distant shell does not invent new internal walls at open-plan spans',()=>{
 let count=0,failures=[];
 for(const style of [3,5,8,11,15,25])for(let orientation=0;orientation<4;orientation++){
  const b=fixture(orientation,style),original=Interior.of(b),y=2;
  // Isolate one open shared edge in an otherwise ordinary authored shell.
  let choice;
  for(let c=0;c<original.layer&&!choice;c++)for(let s=0;s<4;s++){
   const n=original.next(c,s);
   if(n>=0&&original.room(c,y)?.id===original.room(n,y)?.id&&c!==original.stairs&&n!==original.stairs){choice=[c,s,n];break;}
  }
  if(!choice)continue;
  const [c,s,n]=choice,updated={...b,modules:b.modules.slice()};
  updated.modules[y*original.layer+n]=128;
  const mesh=bake({id:1,b:updated,shell:true,rooms:false});
  const plan=Interior.of(updated);
  assert.equal(original.room(c,y)?.id,plan.room(c,y)?.id);
  assert.equal(original.room(n,y)?.id,plan.room(n,y)?.id);
  assert.equal(hasFace(mesh.near,plan,c,y,s),false);
  if(hasFace(mesh.far,plan,c,y,s))failures.push({style,orientation,c,s});
  count++;
 }
 assert.ok(count>=12,'exercise varied open rooms');
 assert.deepEqual(failures,[],'LOD cannot create opaque internal faces where the original plan has no wall');
});

function fullWallFaces(bytes,i,c,y,s){
 const [cx,cz]=i.centre(c),axis=s%2?0:2,u=s%2?2:0;
 const plane=s%2?cx+(s===1?i.sx:-i.sx)/2:cz+(s===2?i.sz:-i.sz)/2;
 const half=s%2?i.sz/2:i.sx/2,along=s%2?cz:cx,lo=i.b.y+y*3;
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let count=0;
 for(let o=0;o+96<=d.byteLength;o+=96){
  // Compare actual geometric spans, allowing the known wall thickness on
  // either side of the shared cell boundary.
  const p=Array.from({length:3},(_,k)=>[0,4,8].map(j=>d.getFloat32(o+k*32+j,true)));
  if(!p.every(v=>Math.abs(v[axis]-plane)<.2))continue;
  if(Math.max(...p.map(v=>v[axis]))-Math.min(...p.map(v=>v[axis]))>.001)continue;
  if(Math.min(...p.map(v=>v[u]))<=along-half+.04&&Math.max(...p.map(v=>v[u]))>=along+half-.04&&
     Math.min(...p.map(v=>v[1]))<=lo+.04&&Math.max(...p.map(v=>v[1]))>=lo+3-.04)count++;
 }
 return count;
}
test('near room meshes and shell preserve original open interior edges',()=>{
 let count=0,solid=0;
 for(const style of [3,5,8,11,15,25])for(let side=0;side<4;side++){
  const b=fixture(side,style),i=Interior.of(b),y=2,
    intact=new MeshWriter();
  i.write(intact,y,y,false);
  for(let c=0;c<i.layer;c++)for(let s=0;s<2;s++){
   const n=i.next(c,s);
   if(n<0||i.room(c,y)?.id!==i.room(n,y)?.id||c===i.stairs||n===i.stairs)continue;
   assert.equal(fullWallFaces(intact.since(0),i,c,y,s),0);
   const update={...b,modules:b.modules.slice()};update.modules[y*i.layer+n]=128;
   const old=Interior.of(update),room=new MeshWriter();
   old.write(room,y,y,false);
   const mesh=bake({id:2,b:update,shell:true,rooms:true});
   assert.equal(fullWallFaces(room.since(0),old,c,y,s),0,'actual near room mesh must keep open edge');
   assert.equal(fullWallFaces(mesh.near,old,c,y,s),0,'actual near shell must keep open edge');
   assert.equal(fullWallFaces(mesh.wreck,old,c,y,s),0,'actual exposed-room mesh must keep open edge');
   count++;
   break;
  }
  // Confirm that this test really detects legitimate, fully closed partitions.
  for(let c=0;c<i.layer;c++)for(let s=0;s<2;s++){
   const n=i.next(c,s);
   if(n>=0&&i.room(c,y)?.id!==i.room(n,y)?.id&&fullWallFaces(intact.since(0),i,c,y,s))solid++;
  }
 }
 console.log({nearOpenEdges:count,positiveWallControls:solid});
 assert.ok(count>=24&&solid>=24);
});
