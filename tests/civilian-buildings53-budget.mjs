import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Simulation} from '../web/src/sim.ts';
import {rolldown} from 'rolldown';
const b=await rolldown({input:'virtual:geo',plugins:[{name:'geo',resolveId(id){if(id==='virtual:geo')return id;},load(id){if(id==='virtual:geo')return ['bake','interior','mesh'].map(f=>'export * from '+JSON.stringify(new URL('../web/src/'+f+'.ts',import.meta.url).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {bake,Interior,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const wasm=await readFile(new URL('../web/wasm/engine.wasm',import.meta.url));
const sim=await Simulation.create(wasm,{size:256,seed:7,countries:1,cities:2,people:900});
const kinds=new Set([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,21,22,23,24,25,26,27,28,29]);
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
 let near=0,far=0,rooms=0,issues=0,groundIssues=0;const hash=createHash('sha256');
 const check=(bytes,b)=>{const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength); for(let at=0;at<bytes.length;at+=32){const x=dv.getFloat32(at,true),y=dv.getFloat32(at+4,true),z=dv.getFloat32(at+8,true);if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||x<b.x*12-2||x>(b.x+b.w)*12+2||z<b.z*12-2||z>(b.z+b.d)*12+2){issues++;if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||y<b.y+3)groundIssues++;}}};
 for(let side=0;side<4;side++){const b={...model,side,seed:42+side};const r=bake({id:1,b,shell:true,rooms:false});near+=r.near.length/96;far+=r.far.length/96;check(r.near,b);check(r.far,b);hash.update(r.near);hash.update(r.far);const i=Interior.of(b);if(i){const m=new MeshWriter();i.write(m,0,i.top);rooms+=m.count/3;check(m.data(),b);hash.update(m.data());}}
 stats.push({kind,style:model.style,w:model.w,d:model.d,floors:model.floors,near,far,rooms,issues,groundIssues,sha:hash.digest('hex')});
}
const prior={"0":"db711e3a1a0698f93e124761754c5211afa36fda75f184f4ab366d0db1c2c702","1":"4c2979a5687a547ba68441729ccd4b3d3eed4148b29c8cd2c5997324f4a19e5e","2":"9ca966c1a6b27aff51675c2203569d5292d8ebed7370233bedf9fa2dff0dcd2c","3":"ef208383d1b98d6f81636d2b82b916cdb0b38eda7780d2dc2e454f00b5f58310","4":"9874cca8a71dc8886b0b01f626af79f68f7e72993b4b4fe8e9f634a0fb97a1cb","5":"e2d4b549a1552d20f25cc2ca1a12d108339305c10d665998c3f98e73aa5e477c","6":"3679a4f4c5ab71f3a629439126b0ce43cbb5d8b5a7b7bae8a601f52341764915","7":"982bd640bd8c35a8ccb5efd3fbe44bf2f6799fa6d5084ec4fdc6be2bca0fe394","8":"008821a0f11d89961a90c9a49a8fb0677d5f29ac14bba3c0aae6e8f2b304e7cd","9":"b63be1c0267420a8df783215bfe06f4dfc8ab022b45c1fab0ee2cd7d3fa3abdc","10":"b4a7e88a53d141bec8ec28762c30b908d0cb67c323174671df173782a2ed9ece","11":"8ff2935c8247acc9c1390b7195296135a1ae9c496cf6ffffb3714f78107e91e8","12":"ebf620d6250c421fa4ee69febc6bc5d557f872ade0935a83ac54fb47b82414ee","13":"05b94ef3af61c67064c3b3ddb08aa6b1a83fefa43527d0aa3ae35322df7fc836","14":"e1fa5e5eef98cd4e1ed000cdb3b620be64e7e77a4d29e0d030dd780b69b7571e","15":"5eccd1725af7cb04526d029c0bcbf0640adc05b037d854bac1fbd43a09d315fb","16":"c8804dfb150863406ef72d4417f65c54e20d82e1d8cacbd79c4e9dad7b00851a","21":"8e9f928e04d8a8134a839be5e2e5753bc51a2e6c5e0749d3150de05060fca21e","22":"66c830b0316149188eeb1671a4788d90460489d3ec3620c06b9b9761beb01994","23":"b25c8e9e3f6f5a8ff5679d51395d3b1305757e8d6bb64fdda9912daba42959dc","24":"0f4c53480b1c4a880937f4ef69f69c812a4e57df82636bac9976a477b6210e4d","25":"a938c522bff59f05e9bcc2a008d1fc4b94e48cd347d1d3a2100f162dd1457d24","26":"e04fafe478e7999080d714bab7fd6cceaf9f7c2520ea49190687145433ef7c9c","27":"9b131dacfe01f3ace7c9d507c3ad11a7c6e0d34efcc57edf115c3d137ebef2c1","28":"2e599a95856d21cb43717faa905960a6f3a30b85ceb0c2f4052531aa8b0ccb17","29":"4db02c645a49b88e1cc626287628f437ceb24b1a6ca49fcac136409ae9a906fd"};
assert.equal(picked.size,kinds.size,'all 26 civilian building types must be generated');
for (const s of stats) {assert.notEqual(s.sha,prior[s.kind],'expected updated actual mesh for civilian kind '+s.kind);assert.equal(s.groundIssues,0,'ground-level geometry exceeds footprint at kind '+s.kind);if(s.issues)console.error('high overhang geometry at kind '+s.kind+': '+s.issues);assert.ok(s.near>=s.far,'far shell exceeds near triangle count at kind '+s.kind);}
console.log(JSON.stringify(stats.sort((a,b)=>a.kind-b.kind),null,2));
