import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const bundle=await rolldown({input:new URL('../web/src/renderer.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {Renderer}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function state(slot=0) {
  return {slot,handle:slot+1,kind:1,style:1,x:4+slot,z:4,w:1,d:1,floors:2,side:0,seed:42,
    y:2,progress:1,integrity:1,level:0,cleared:0,tidy:0,parkingEntrance:0,
    modules:new Uint8Array(8).fill(1),glass:new Uint8Array(8),scars:new Uint8Array(8)};
}
function snapshot(b) {
  const tiles=Math.ceil(b.modules.length/4),words=new Uint32Array(1+17+tiles*(b.works?4:3)),f=new Float32Array(words.buffer);
  words[0]=1;const at=1;
  for(const [i,v] of [[0,b.slot],[1,1],[2,b.kind],[3,b.style],[4,b.x],[5,b.z],[6,b.w],[7,b.d],[8,b.floors],[9,b.side|((b.parkingEntrance??0)<<8)],[10,b.seed],[14,b.handle],[16,b.works?1<<16:0]])words[at+i]=v;
  f[at+11]=b.y;f[at+12]=b.progress;f[at+15]=b.integrity;
  const u=new Uint8Array(words.buffer);u.set(b.modules,(at+17)*4);u.set(b.glass,(at+17+tiles)*4);u.set(b.scars,(at+17+tiles*2)*4);
  if(b.works)u.set(b.works,(at+17+tiles*3)*4);
  return words;
}
function fixture() {
  const calls=[],gl={ARRAY_BUFFER:1,DYNAMIC_DRAW:2,bindBuffer(){},bufferData(t,b){calls.push(['full',b.byteLength]);},
    bufferSubData(t,offset,b){calls.push(['part',offset,b.byteLength]);},createBuffer(){return{};},deleteBuffer(){},deleteVertexArray(){}};
  const c={x:0,z:0,dirty:false,slots:new Set(),ranges:[],uploaded:new Map(),vbo:null,vao:null};
  let bytes=0;
  const r=Object.assign(Object.create(Renderer.prototype),{gl,buildings:new Map(),smokers:new Map(),chunks:[c],per:1,
    waiting:new Set(),baking:new Map(),bakingSlots:new Set(),orders:0,clock:1,eye:[0,0,0],broken:false,detailAt:10,
    writer:{count:0,reset(){bytes=0;this.count=0;},append(a){bytes+=a.length;this.count=bytes/32;},data(){return new Uint8Array(bytes);}}});
  r.buildingVao=()=>({}); r.releaseSlabs=()=>{};
  return {r,c,calls};
}
const mesh=(near=3,far=3)=>({near:new Uint8Array(near*32),far:new Uint8Array(far*32)});

test('unchanged repeated geometry snapshots preserve pending job and never repack the chunk',()=>{
  const {r,c}=fixture(),b=state();
  r.applyBuildings(snapshot(b));assert.equal(r.waiting.size,1);
  const orders=[];r.worker={postMessage:o=>orders.push(o)};
  r.order();assert.equal(orders.length,1);
  for(let k=0;k<100;k++){r.clock++;r.applyBuildings(snapshot(b));r.order();}
  assert.equal(orders.length,1);assert.equal(r.waiting.size,0);assert.equal(c.dirty,false);
  r.baked({id:orders[0].id,...mesh()});assert.equal(c.dirty,true);
  r.order=()=>{};r.rebuild({eye:[0,0,0],x:0,z:0});
  const cached=r.buildings.get(b.slot);
  for(let k=0;k<100;k++){r.applyBuildings(snapshot(b));assert.equal(r.waiting.size,0);assert.equal(c.dirty,false);assert.equal(r.buildings.get(b.slot),cached);}
  b.glass[2]=2;r.applyBuildings(snapshot(b));assert.equal(r.waiting.size,1);assert.equal(c.dirty,false);
});

test('new damaged version is coalesced while one order is in flight',()=>{
  const {r}=fixture(),b=state(),orders=[];
  r.worker={postMessage:o=>orders.push(o)};
  r.applyBuildings(snapshot(b));r.order();
  for(let k=0;k<30;k++){r.clock++;b.scars[0]=k+2;r.applyBuildings(snapshot(b));r.order();}
  assert.equal(orders.length,1);assert.equal(r.waiting.size,1);
  r.baked({id:orders[0].id,...mesh()});r.order();
  assert.equal(orders.length,2);assert.equal(orders[1].b.scars[0],31);
  r.baked({id:orders[1].id,...mesh()});assert.equal(r.bakingSlots.size,0);
});

test('same-size mesh replacement uploads only changed near and far ranges; size changes repack',()=>{
  const {r,c,calls}=fixture();r.order=()=>{};
  // A crowded test chunk with 64 equal-sized building meshes.
  for(let i=0;i<64;i++){const b=state(i);b.mesh=mesh(3000,600);r.buildings.set(i,b);c.slots.add(i);}
  c.dirty=true;r.rebuild({eye:[0,0,0],x:0,z:0});
  const full=calls[0][1];assert.equal(full,64*3600*32);
  calls.length=0;
  r.buildings.get(13).mesh=mesh(3000,600);c.dirty=true;r.rebuild({eye:[0,0,0],x:0,z:0});
  assert.deepEqual(calls,[['part',13*3000*32,3000*32],['part',(64*3000+13*600)*32,600*32]]);
  assert.equal(calls.reduce((x,a)=>x+a[2],0),full/64);
  calls.length=0;
  r.buildings.get(13).mesh=mesh(3100,600);c.dirty=true;r.rebuild({eye:[0,0,0],x:0,z:0});
  assert.deepEqual(calls,[['full',full+3200]]);
  console.log({fullUploadBytes:full,changedBuildingUploadBytes:full/64,reduction:64});
});

test('variable-sized replacement copies unchanged runs on GPU with byte-exact packed geometry',()=>{
  const {r,c}=fixture();r.order=()=>{};
  const gl=r.gl,bound=new Map(),traffic={cpu:0,gpu:0,copies:0};
  gl.COPY_READ_BUFFER=3;gl.COPY_WRITE_BUFFER=4;
  gl.bindBuffer=(target,b)=>bound.set(target,b);
  gl.bufferData=(target,data)=>{
    if(typeof data==='number')bound.get(target).data=new Uint8Array(data);
    else {bound.get(target).data=data.slice();traffic.cpu+=data.byteLength;}
  };
  gl.bufferSubData=(target,offset,data)=>{bound.get(target).data.set(data,offset);traffic.cpu+=data.byteLength;};
  gl.copyBufferSubData=(read,write,src,dst,n)=>{
    bound.get(write).data.set(bound.get(read).data.subarray(src,src+n),dst);
    traffic.gpu+=n;traffic.copies++;
  };
  let assembled=[];
  r.writer={count:0,reset(){assembled=[];this.count=0;},append(v){assembled.push(v);this.count+=v.length/32;},data(){
    const out=new Uint8Array(this.count*32);let at=0;for(const v of assembled){out.set(v,at);at+=v.length;}return out;
  }};
  const fill=(near,far,n)=>({near:new Uint8Array(near*32).fill(n),far:new Uint8Array(far*32).fill(n+64)});
  for(let i=0;i<64;i++){const b=state(i);b.mesh=fill(3000,600,i);r.buildings.set(i,b);c.slots.add(i);}
  const cam={eye:[0,0,0],x:0,z:0};
  c.dirty=true;r.rebuild(cam);
  traffic.cpu=traffic.gpu=traffic.copies=0;
  r.buildings.get(13).mesh=fill(2900,580,99);c.slots.delete(21);
  const newBuilding=state(64);newBuilding.mesh=fill(1400,300,100);r.buildings.set(64,newBuilding);c.slots.add(64);
  c.dirty=true;r.rebuild(cam);
  const list=[...c.slots].map(x=>r.buildings.get(x).mesh);
  const expected=new Uint8Array(list.reduce((sum,b)=>sum+b.near.length+b.far.length,0));
  let offset=0;for(const side of ['near','far'])for(const b of list){expected.set(b[side],offset);offset+=b[side].length;}
  assert.deepEqual(c.vbo.data,expected);
  assert.equal(traffic.cpu,(2900+580+1400+300)*32);
  assert.equal(traffic.gpu,expected.length-traffic.cpu);
  assert.equal(traffic.copies,6,'merge the three unchanged runs in near and far');
  for(let k=0;k<c.ranges.length;k++){
    assert.equal(c.ranges[k].nearCount,list[k].near.length/32);
    assert.equal(c.ranges[k].farCount,list[k].far.length/32);
  }
  console.log({variableFullBytes:expected.length,cpuUploadBytes:traffic.cpu,gpuCopyBytes:traffic.gpu,copyCalls:traffic.copies});
});

test('obsolete module topology cannot overwrite published shell; newest bake is ordered immediately',()=>{
 const {r,c}=fixture(),b=state(),orders=[];
 r.worker={postMessage:o=>orders.push(o)};
 r.applyBuildings(snapshot(b));r.order();
 r.baked({id:orders[0].id,...mesh(4,4)});const existing=r.buildings.get(b.slot).mesh;c.dirty=false;
 r.clock=2;b.glass[0]=2;r.applyBuildings(snapshot(b));r.order();assert.equal(orders.length,2);
 // Two levels change while the preceding appearance update is still in flight.
 b.modules[0]=128;b.modules[4]=128;r.applyBuildings(snapshot(b));r.order();assert.equal(orders.length,2);
 r.baked({id:orders[1].id,...mesh(6,6)});assert.equal(r.buildings.get(b.slot).mesh,existing);assert.equal(c.dirty,false);
 r.order();assert.equal(orders.length,3,'run immediately without waiting for another clock tick');
 assert.equal(orders[2].b.modules[0],128);assert.equal(orders[2].b.modules[4],128);
 r.baked({id:orders[2].id,...mesh(2,2)});
 assert.equal(r.buildings.get(b.slot).mesh.near.length,64);assert.equal(c.dirty,true);
 assert.equal(r.waiting.size,0);assert.equal(r.bakingSlots.size,0);
});

test('a pending shell cannot overwrite later floor geometry or facade opening metadata',()=>{
 for(const adjust of [b=>{b.scars[0]|=128;}, b=>{b.modules[0]|=15<<3;b.scars[0]|=4;}, b=>{b.modules[0]|=8;}]){
  const {r,c}=fixture(),b=state(),orders=[];
  r.worker={postMessage:o=>orders.push(o)};
  r.applyBuildings(snapshot(b));r.order();
  r.baked({id:orders[0].id,...mesh(4,4)});
  const existing=r.buildings.get(b.slot).mesh;c.dirty=false;
  r.clock=2;b.glass[0]=2;r.applyBuildings(snapshot(b));r.order();assert.equal(orders.length,2);
  adjust(b);r.applyBuildings(snapshot(b));
  r.baked({id:orders[1].id,...mesh(6,6)});
  assert.equal(r.buildings.get(b.slot).mesh,existing,'obsolete shell must not replace the existing picture');
  assert.equal(c.dirty,false);
  r.order();assert.equal(orders.length,3);
  r.baked({id:orders[2].id,...mesh(2,2)});
  assert.equal(r.buildings.get(b.slot).mesh.near.length,64);
 }
});

test('a parking layout bake cannot publish the previous driveway after its road access changes',()=>{
 const {r,c}=fixture(),b={...state(),kind:29,style:29,w:2,d:2,floors:0,parkingEntrance:-6,modules:new Uint8Array(0),glass:new Uint8Array(0),scars:new Uint8Array(0)},orders=[];
 r.worker={postMessage:o=>orders.push(o)};
 r.applyBuildings(snapshot(b));r.order();assert.equal(orders.length,1);r.baked({id:orders[0].id,...mesh(4,4)});
 const displayed=r.buildings.get(b.slot).mesh;c.dirty=false;
 r.clock=2;b.parkingEntrance=0;r.applyBuildings(snapshot(b));r.order();assert.equal(orders.length,2);
 assert.equal(orders[1].b.parkingEntrance,0);
 b.parkingEntrance=6;r.applyBuildings(snapshot(b));r.baked({id:orders[1].id,...mesh(6,6)});
 assert.equal(r.buildings.get(b.slot).mesh,displayed,'old painted driveway must not overwrite the displayed layout');assert.equal(c.dirty,false);
 r.order();assert.equal(orders.length,3);assert.equal(orders[2].b.parkingEntrance,6);
 r.baked({id:orders[2].id,...mesh(9,9)});assert.equal(r.buildings.get(b.slot).mesh.near.length,9*32);assert.equal(c.dirty,true);
});
