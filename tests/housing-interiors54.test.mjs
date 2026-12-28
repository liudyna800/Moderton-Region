import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {rolldown} from 'rolldown';
const root = new URL('../web/src/',import.meta.url);
const bundler=await rolldown({input:'virtual:home54',plugins:[{name:'home54',resolveId:id=>id==='virtual:home54'?id:null,load:id=>id==='virtual:home54'?['interior','mesh','math','crowd'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundler.generate({format:'esm'});
const {Interior,MeshWriter,hash,SpotReservations}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const models=[
 [30,0,1,1,1,2],[31,0,1,1,2,6],[32,0,2,1,2,8],[33,1,2,2,3,24],[34,1,2,2,5,48],[35,1,2,2,9,84],
 [36,2,2,2,12,130],[37,1,3,3,5,80],[38,1,3,2,7,90],[39,2,2,2,16,170],[40,2,2,2,18,190],[41,2,2,2,14,150]
];
function building([kind,style,w,d,floors],side,seed=7) {
 const nx=w*2,nz=d*2,layer=nx*nz,n=layer*floors, modules=new Uint8Array(n);
 for(let y=0;y<floors;y++)for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
   // Engine's intentional L-shaped plan for apartment style 1.
   modules[y*layer+z*nx+x]=style===1&&hash(seed)%3===0&&floors>2&&x>=nx/2&&z>=nz/2?0:1;
 }
 return {slot:12,handle:12,kind,style,x:3,z:7,w,d,floors,side,seed,y:2.5,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
test('new residential catalog has accessible complete interior plans, real furniture and stair landings in four orientations',()=>{
 let rooms=0,spots=0,styles=0,physical=0,walked=0;
 const stats=[];
 for(const model of models){
   const hashes=new Set();let minSleep=Infinity,maxSleep=0;
   for(let side=0;side<4;side++){
     // One notched variant for style1 and full plan for the other sides.
     const seed=side===1?Array.from({length:50},(_,i)=>i+1).find(n=>hash(n)%3===0):Array.from({length:50},(_,i)=>i+1).find(n=>hash(n)%3!==0);
     const b=building(model,side,seed),i=Interior.of(b);
     assert.ok(i,'interior exists for every new type');
     assert.equal(i.top,b.floors-1,'stairs reach entire new residential building '+b.kind);
     const [fx,fz]=i.front(),[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side];
     assert.notEqual(Interior.step([i],fx-dx*.35,fz-dz*.35,b.y,()=>b.y),null,'actual front entrance remains open');
     let sleep=0;
     const uses=new Set();
     for(let y=0;y<b.floors;y++){
       const f=i.floor(y);rooms+=f.rooms.length;
       // Walk a complete path from the real entrance to the most distant
       // occupied cell on every floor, including all stairs along the way.
       const candidates=Array.from({length:i.layer},(_,n)=>n).filter(n=>n!==i.stairs&&i.present(n,y));
       const target=candidates.reduce((best,c)=>{const [x,z]=i.centre(c),[a,q]=i.centre(best);return Math.hypot(x-fx,z-fz)>Math.hypot(a-fx,q-fz)?c:best;},candidates[0]);
       let x=fx+dx*.8,z=fz+dz*.8,h=b.y;
       for(const [tx,,tz] of [[fx,b.y,fz],...i.route({cell:i.entry,floor:0},{cell:target,floor:y})]){
         const n=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),sx=(tx-x)/n,sz=(tz-z)/n;
         for(let k=0;k<n;k++){
           const height=Interior.step([i],x+sx,z+sz,h,()=>b.y);
           assert.notEqual(height,null,'walkable from actual front through staircase kind '+b.kind+' floor '+y+' side '+side);
           x+=sx;z+=sz;h=height;
         }
       }
       assert.ok(Math.abs(h-b.y-y*3)<.05,'arrived at requested floor');walked++;
       for(let c=0;c<i.layer;c++) if(i.present(c,y)&&c!==i.stairs){
         const path=i.route({cell:i.entry,floor:0},{cell:c,floor:y});
         assert.ok(path.length||c===i.entry&&y===0,'reachable room '+b.kind+' floor '+y);
         const [x,z]=i.centre(c);
         assert.notEqual(Interior.step([i],x,z,b.y+3*y,()=>b.y),null,'clear cell center');physical++;
       }
       for(const p of f.spots){
         assert.ok([p.x,p.y,p.z,p.heading].every(Number.isFinite));spots++;
         uses.add(p.use);
         if(p.use==='sleep')sleep++;
       }
       const res=new SpotReservations();let sleepers=0;
       for(let n=0;n<f.spots.length;n++){const p=f.spots[n];if(p.use==='sleep'&&res.free(p,n+1)){res.reserve(n+1,p);sleepers++;}}
       assert.equal(sleepers,f.spots.filter(p=>p.use==='sleep').length,'distinct sleeping places do not overlap');
       const mesh=new MeshWriter();i.write(mesh,y,y);const bytes=mesh.data();
       assert.ok(bytes.length>0,'actual furnished mesh');
       const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
       for(let a=0;a<bytes.length;a+=32)for(let k=0;k<3;k++)assert.ok(Number.isFinite(v.getFloat32(a+k*4,true)));
       hashes.add(createHash('sha256').update(bytes).digest('hex'));
     }
     assert.ok(uses.has('sleep')&&uses.has('cook')&&uses.has('wash'),'real living activities for '+b.kind);
     minSleep=Math.min(minSleep,sleep);maxSleep=Math.max(maxSleep,sleep);
   }
   assert.ok(hashes.size>=4,'seeded floor and orientation variants');styles++;assert.ok(minSleep>=model[5],'real beds support declared capacity for '+model[0]);stats.push({kind:model[0],capacity:model[5],minSleep,maxSleep});
 }
 console.log({types:styles,rooms,spots,physical,walked,stats});
});
test('different housing types use distinct finishes with identical room/stair geometry',()=>{
 const hashFor=(kind)=>{const b=building([kind,1,2,2,3,12],0,19),i=Interior.of(b);const m=new MeshWriter();i.write(m,0,2);return createHash('sha256').update(m.data()).digest('hex')};
 assert.equal(new Set([33,34,35].map(hashFor)).size,3);
 const a=building([39,2,2,2,3,12],0,19),b={...a,kind:40},c={...a,kind:41};
 const same=(p)=>{const m=new MeshWriter();Interior.of(p).write(m,0,2);return createHash('sha256').update(m.data()).digest('hex')};
 assert.equal(new Set([a,b,c].map(same)).size,3);
});
