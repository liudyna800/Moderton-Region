import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {Simulation} from '../web/src/sim.ts';
import {rolldown} from 'rolldown';
const b=await rolldown({input:'virtual:geo',plugins:[{name:'geo',resolveId(id){if(id==='virtual:geo')return id;},load(id){if(id==='virtual:geo')return ['bake','interior','mesh'].map(f=>'export * from '+JSON.stringify(new URL('../web/src/'+f+'.ts',import.meta.url).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {bake,Interior,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const wasm=await readFile(new URL('../web/wasm/engine.wasm',import.meta.url));
const sim=await Simulation.create(wasm,{size:256,seed:7,countries:1,cities:2,people:900});
const kinds=new Set([3,4,6,7,11,21,26]);
const bytes=sim.buildings(1e6).slice(), floats=new Float32Array(bytes.buffer), picked=new Map();
function unpack(d,f,at){
 const total=d[at+6]*2*d[at+7]*2*d[at+8],pad=Math.ceil(total/4);
 return {slot:d[at],kind:d[at+2],style:d[at+3],x:d[at+4],z:d[at+5],w:d[at+6],d:d[at+7],floors:d[at+8],side:d[at+9]&3,seed:d[at+10],y:f[at+11],progress:1,integrity:1,handle:d[at+14],modules:new Uint8Array(d.buffer,(at+17)*4,total).slice(),glass:new Uint8Array(total),scars:new Uint8Array(total)};
}
for(let k=0,at=1;k<bytes[0];k++){
 if(!bytes[at+1]){at+=17;continue;}
 const a=unpack(bytes,floats,at),n=a.modules.length;at+=17+Math.ceil(n/4)*3;
 if(kinds.has(a.kind)&&!picked.has(a.kind))picked.set(a.kind,a);
}
for(const kind of kinds) if(!picked.has(kind)){
 let ok=false;for(let z=2;z<250&&!ok;z+=5)for(let x=2;x<250&&!ok;x+=5)ok=!!sim.command([7,kind,x,z,-1,1]);
 if(ok){const d=sim.buildings(1e6).slice(),f=new Float32Array(d.buffer);for(let k=0,at=1;k<d[0];k++){if(!d[at+1]){at+=17;continue;}const a=unpack(d,f,at);at+=17+Math.ceil(a.modules.length/4)*3;if(a.kind===kind&&!picked.has(kind))picked.set(kind,a);}}
}
const stats=[];
for(const [kind,model] of picked){
 let near=0,far=0,rooms=0,issues=0;
 const check=(bytes,b)=>{const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength); for(let at=0;at<bytes.length;at+=32){const x=dv.getFloat32(at,true),y=dv.getFloat32(at+4,true),z=dv.getFloat32(at+8,true);if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||x<b.x*12-2||x>(b.x+b.w)*12+2||z<b.z*12-2||z>(b.z+b.d)*12+2)issues++;}};
 for(let side=0;side<4;side++){const b={...model,side,seed:42+side};const r=bake({id:1,b,shell:true,rooms:false});near+=r.near.length/96;far+=r.far.length/96;check(r.near,b);check(r.far,b);const i=Interior.of(b);if(i){const m=new MeshWriter();i.write(m,0,i.top);rooms+=m.count/3;check(m.data(),b);}}
 stats.push({kind,style:model.style,w:model.w,d:model.d,floors:model.floors,near,far,rooms,issues});
}
assert.equal(picked.size,kinds.size,'all seven civilian building types must be generated');
for (const s of stats) {assert.equal(s.issues,0,'nonfinite or out-of-lot mesh at kind '+s.kind);assert.ok(s.near>=s.far,'far shell exceeds near triangle count at kind '+s.kind);}
console.log(JSON.stringify(stats.sort((a,b)=>a.kind-b.kind),null,2));
