import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundler=await rolldown({input:'virtual:home53',plugins:[{name:'home53',resolveId:id=>id==='virtual:home53'?id:null,load:id=>id==='virtual:home53'?['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundler.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const sizes={0:[1,1,2],1:[2,2,5],2:[2,2,12],5:[2,2,8]};
const DIR=[[0,-1],[1,0],[0,1],[-1,0]];
function building(kind,side,seed=7){const [w,d,floors]=sizes[kind],n=w*d*4*floors;return {slot:7,handle:7,kind,style:kind,x:3,z:7,w,d,floors,side,seed,y:2.5,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function mesh(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out=[];for(let a=0;a+96<=bytes.length;a+=96)out.push({xyz:Array.from({length:3},(_,i)=>[0,4,8].map(o=>d.getFloat32(a+i*32+o,true))),mat:d.getUint8(a+19)&31});return out;}
test('healthy homes, towers and offices preserve entrance clearances and economical detailed shells in both LODs',()=>{
 let near=0,far=0,features=0;
 for(const kind of [0,1,2,5])for(let side=0;side<4;side++){
  const b=building(kind,side),i=Interior.of(b),[fx,fz]=i.front(),[dx,dz]=DIR[side];
  const r=bake({id:1,b,shell:true,rooms:false}),n=mesh(r.near),f=mesh(r.far);
  assert.ok(n.length>=f.length*.8,'distant mesh size bounded');
  for(const q of [...n,...f]){
   assert.ok(q.xyz.flat().every(Number.isFinite));
   assert.ok(q.xyz.every(p=>p[0]>=b.x*12-.04&&p[0]<=(b.x+b.w)*12+.04&&p[2]>=b.z*12-.04&&p[2]<=(b.z+b.d)*12+.04),'within footprint');
   const off=q.xyz.map(p=>(p[0]-fx)*dx+(p[2]-fz)*dz),u=q.xyz.map(p=>(p[0]-fx)*dz-(p[2]-fz)*dx);
   if(q.mat===6&&off.every(v=>Math.abs(v-.06)<.002)){
      assert.ok(Math.min(...q.xyz.map(p=>p[1]))>=b.y+2.3||Math.min(...u)>=.79||Math.max(...u)<=-.79,'base trim leaves front opening clear');
      features++;
   }
  }
  near+=n.length;far+=f.length;
  // Actual door center still enters the same floor.
  assert.notEqual(Interior.step([i],fx-dx*.35,fz-dz*.35,b.y,()=>b.y),null);
 }
 assert.ok(features>100,'finished architecture present');
 console.log({shellNear:near,shellFar:far,features});
});
test('healthy fitted residential and office rooms keep reachable task spots and furniture stays in its own room',()=>{
 let rooms=0,spots=0,walkable=0;
 for(const kind of [0,1,2,5])for(let side=0;side<4;side++){
  const b=building(kind,side),i=Interior.of(b);
  for(let y=0;y<=i.top;y++){
   const f=i.floor(y);rooms+=f.rooms.length;
   for(const p of f.spots){
    if(p.cell===i.stairs)continue;
    assert.ok(i.route({cell:i.entry,floor:0},p).length||p.cell===i.entry&&p.floor===0,'existing task spot reachable: '+JSON.stringify({kind,side,y,p,entry:i.entry,stairs:i.stairs}));
    spots++;
   }
   for(const c of f.rooms.flatMap(r=>r.cells)){
    if(c===i.stairs)continue;
    const [x,z]=i.centre(c);if(Interior.step([i],x,z,b.y+y*3,()=>b.y)!==null)walkable++;
   }
  }
 }
 assert.ok(rooms>100&&spots>100&&walkable>100);
 console.log({rooms,spots,walkable});
});
test('actual homes and office plans including empty modules receive only mounted bands on present exposed bays',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {Simulation}=await import('../web/src/sim.ts');
 const sim=await Simulation.create(await readFile(new URL('../web/wasm/engine.wasm',import.meta.url)),{size:256,seed:7,countries:1,cities:2,people:900});
 const data=sim.buildings(1e6).slice(),f=new Float32Array(data.buffer);
 let found=0,trim=0;
 for(let k=0,at=1;k<data[0];k++){
  if(!data[at+1]){at+=17;continue;}
  const w=data[at+6],d=data[at+7],floors=data[at+8],n=w*d*4*floors;
  const b={slot:data[at],handle:data[at+14],kind:data[at+2],style:data[at+3],x:data[at+4],z:data[at+5],w,d,floors,side:data[at+9]&3,seed:data[at+10],y:f[at+11],progress:1,integrity:1,modules:new Uint8Array(data.buffer,(at+17)*4,n).slice(),glass:new Uint8Array(n),scars:new Uint8Array(n)};
  at+=17+Math.ceil(n/4)*3;
  if(![0,1,2,5].includes(b.kind)||!b.modules.includes(0))continue;
  const i=Interior.of(b);assert.ok(i);found++;
  for(const far of [false,true]){
   const r=bake({id:1,b,shell:true,rooms:false}),q=mesh(far?r.far:r.near);
   for(const t of q){
    if(t.mat!==6)continue;
    // Pick the explicitly offset .06 side bands, as opposed to facade/props.
    const xs=t.xyz.map(p=>p[0]),zs=t.xyz.map(p=>p[2]),ys=t.xyz.map(p=>p[1]);
    if(Math.max(...ys)-Math.min(...ys)<.1||Math.max(...ys)-Math.min(...ys)>.28)continue;
    const x=xs.reduce((a,p)=>a+p,0)/3,z=zs.reduce((a,p)=>a+p,0)/3,y=Math.floor((Math.min(...ys)-b.y)/3);
    const edge=(v,o,s)=>Math.abs(Math.abs((v-o)/s-Math.round((v-o)/s))*s-.06)<.003;
    const ex=xs.every(v=>Math.abs(v-xs[0])<.001)&&edge(x,i.x0,i.sx);
    const ez=zs.every(v=>Math.abs(v-zs[0])<.001)&&edge(z,i.z0,i.sz);
    if(!ex&&!ez)continue;
    const one=i.cellAt(x+(ex?.12:0),z+(ez?.12:0)),two=i.cellAt(x-(ex?.12:0),z-(ez?.12:0));
    assert.notEqual(i.present(one,y),i.present(two,y),'trim only where a real bay meets outside');
    trim++;
   }
  }
 }
 assert.ok(found>0&&trim>50,'real notched building has finish geometry');
 console.log({actualNotchedPlans:found,trim});
});
