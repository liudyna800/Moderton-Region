import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const dir=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:entry-leaf',plugins:[{name:'fixture',resolveId:id=>id==='virtual:entry-leaf'?id:null,load:id=>id==='virtual:entry-leaf'?['renderer','interior','occupants','door-mesh','mesh','bake'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',dir).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Renderer,Interior,DoorMesh,MeshWriter,Occupants,bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function world(kind,side){
 const style=kind===34?1:kind===40?2:5,floors=kind===40?18:5,w=2,d=2,n=w*d*4*floors;
 return {slot:17,handle:1048593,kind,style,w,d,x:5,z:7,floors,seed:73,side,y:2.5,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function staticDoor(bytes,b){
 const i=Interior.of(b),[x,z]=i.front(),[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][b.side],v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let count=0;
 for(let p=0;p<bytes.length;p+=96){
  if((v.getUint8(p+19)&31)!==10)continue;
  const pts=Array.from({length:3},(_,k)=>[0,4,8].map(a=>v.getFloat32(p+k*32+a,true)));
  if(pts.every(([px,,pz])=>Math.abs((px-x)*dx+(pz-z)*dz+.05)<1e-4&&Math.abs((px-x)*dz-(pz-z)*dx)<.681)
    &&Math.abs(Math.min(...pts.map(q=>q[1]))-b.y)<1e-4&&Math.abs(Math.max(...pts.map(q=>q[1]))-b.y-2.3)<1e-4)count++;
 } return count;
}
function fixture(b){
 const uploads=[],buffers=new Map(),gl={ARRAY_BUFFER:1,DYNAMIC_DRAW:2,TRIANGLES:3,createBuffer(){return{};},bindVertexArray(){},bindBuffer(_,buf){this.buf=buf;},bufferData(_,bytes){uploads.push(bytes.length);buffers.set(this.buf,bytes.slice());},bufferSubData(_,off,buf,start,len){uploads.push(len);buffers.get(this.buf).set(buf.subarray(start,start+len),off);},drawArrays(){}};
 const r=Object.assign(Object.create(Renderer.prototype),{gl,rooms:new Map(),writer:new MeshWriter(),noOccupants:new Occupants(),occupantGroups:new Map(),shut:new Set(),lapse:0,clock:0,doorMesh:new DoorMesh(),leafVbo:null,leafVao:null,programs:{building:{use(){}}},buildingVao(){return{}},hud:{draws:0,triangles:0}});
 const draw=from=>{r.rooms.set(b.slot,{b,from});r.drawLeaves({mode:'free',eye:[0,0,0]});};
 return {r,draw,uploads,buffers};
}
function bytes(i,ls){const w=new MeshWriter();i.writeLeaves(w,ls);return w.data();}
test('approaching or flying above an intact entrance always leaves exactly one front door, never a whole extra floor',()=>{
 let checked=0;
 for(const kind of [5,34,40])for(let side=0;side<4;side++){
  const b=world(kind,side),i=Interior.of(b),front=i.leaves(0,0).find(l=>l.front);
  assert.ok(front);
  const closed=bake({id:1,b,shell:true,rooms:false});
  assert.equal(staticDoor(closed.near,b),2);assert.equal(staticDoor(closed.far,b),2);
  b.open=true;
  const open=bake({id:2,b,shell:true,rooms:false});
  assert.equal(staticDoor(open.near,b),0,'near shell delegates this opening to a dynamic door');
  assert.equal(staticDoor(open.far,b),2,'far proxy remains available');
  const {r,draw,uploads,buffers}=fixture(b);
  for(const from of [-1,0,1,b.floors-2,1,0,-1]){
   draw(from);const bank=i.leaves(from,from+2),expected=bank.includes(front)?bank:[...bank,front];
   const actual=r.doorMesh.entries.map(e=>e.leaf);
   assert.equal(actual.filter(l=>l===front).length,1,`missing or duplicate entrance: kind ${kind}, side ${side}, visible floors ${from}..${from+2}`);
   assert.deepEqual(actual,expected,'no other offscreen interior doors submitted');
   assert.equal(Buffer.compare(buffers.get(r.leafVbo),bytes(i,expected)),0,'hinges and lighting match actual authored geometry');
   const n=uploads.length;draw(from);assert.equal(uploads.length,n,'stationary camera does not re-upload');
   checked++;
  }
 }
 assert.equal(checked,84);
});
test('an upstairs camera uses the same moving entrance hinge; leaving the building never retains a substitute',()=>{
 const b=world(40,2),i=Interior.of(b),f=fixture(b),front=i.leaves(0,0).find(l=>l.front);
 assert.ok(front);
 // When the renderer does not open a near shell, the normal flat proxy is
 // still present and there is no extra dynamic entrance in an upper bank.
 f.draw(3);assert.ok(!f.r.doorMesh.entries.some(e=>e.leaf===front));
 b.open=true;f.draw(3);
 const e=f.r.doorMesh.entries.find(e=>e.leaf===front),bank=f.r.doorMesh.entries.length;
 assert.ok(e);const before=f.buffers.get(f.r.leafVbo).slice();front.open=.87;
 const n=f.uploads.length;f.draw(3);
 assert.equal(f.r.doorMesh.entries.length,bank);
 assert.deepEqual(f.uploads.slice(n),[e.length],'only one animated hinge is re-uploaded');
 const after=f.buffers.get(f.r.leafVbo);
 assert.equal(Buffer.compare(after.subarray(e.at,e.at+e.length),bytes(i,[front])),0);
 assert.notEqual(Buffer.compare(before.subarray(e.at,e.at+e.length),after.subarray(e.at,e.at+e.length)),0);
 f.r.rooms.clear();f.r.drawLeaves({mode:'iso',eye:[0,0,0]});assert.equal(f.r.doorMesh.entries.length,0);
 b.open=false;const proxy=bake({id:3,b,shell:true,rooms:false});assert.equal(staticDoor(proxy.near,b),2);assert.equal(staticDoor(proxy.far,b),2);
});
