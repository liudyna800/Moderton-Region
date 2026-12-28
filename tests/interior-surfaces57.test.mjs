import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:surfaces57',plugins:[{name:'surfaces57',resolveId(id){if(id==='virtual:surfaces57')return id;},load(id){if(id==='virtual:surfaces57')return ['mesh','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {MeshWriter,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style=2,side=0){const w=2,d=2,floors=8,n=w*d*4*floors;return {slot:25,handle:26,kind:style,style,x:4,z:6,w,d,floors,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};}
for(let side=0;side<4;side++)test('stair opening is not a ghost connection when upper tile is absent '+side,()=>{
 const b=building(2,side),i=Interior.of(b),level=3,c=i.stairs;
 assert.ok(c>=0);const entry={cell:i.entry,floor:0};
 assert.ok(i.route(entry,{cell:i.landing,floor:level+1}).length);
 const [x,z]=i.centre(c);const h=b.y+level*3+1.5;
 assert.ok(i.support(x,z,h)!==null,'intact flight must exist');
 const broken={...b,modules:b.modules.slice(),hurt:true};broken.modules[(level+1)*i.layer+c]=128;
 const j=Interior.of(broken);
 assert.equal(j.stairs,c);assert.equal(j.present(c,level),true);assert.equal(j.present(c,level+1),false);
 assert.ok(j.route(entry,{cell:j.landing,floor:level}).length);
 assert.deepEqual(j.route(entry,{cell:j.landing,floor:level+1}),[]);
 assert.equal(j.support(x,z,h),null,'must not support phantom stair');
 const flightPieces=i=>i.floor(level).pieces.filter(p=>p.cell===c&&p.y0>i.b.y+level*3+.06&&p.y1<i.b.y+level*3+3.05&&p.y1-p.y0<.31&&Math.min(p.x1-p.x0,p.z1-p.z0)>.45);
 assert.ok(flightPieces(i).length>0,'intact staircase pieces');
 assert.equal(flightPieces(j).length,0,'no fake treads in broken shaft');
});
test('edge of the visible uneven slab has identical movement and placement limits',()=>{
 const b=building(),i=Interior.of(b),level=4;
 const c=Array.from({length:i.layer},(_,k)=>k).find(k=>k!==i.stairs&&k!==i.landing&&i.next(k,1)>0&&i.next(k,1)!==i.stairs&&i.next(k,1)!==i.landing);
 const n=i.next(c,1),copy={...b,modules:b.modules.slice(),hurt:true};
 copy.modules[(level-1)*i.layer+n]=copy.modules[level*i.layer+n]=128;
 const j=Interior.of(copy),[x,z]=j.centre(c),base=b.y+level*3;
 assert.equal(j.slab(c,level),3);
 assert.equal(j.support(x,z,base),base);
 let absent=0,present=0;
 for(let dx=-j.sx/2+.06;dx<j.sx/2;dx+=.13)for(let dz=-j.sz/2+.06;dz<j.sz/2;dz+=.13){
   const visible=j.land(c,level,x+dx,z+dz)>=base-.01;
   if(visible){present++;assert.equal(j.support(x+dx,z+dz,base),base);}
   else{absent++;assert.equal(j.support(x+dx,z+dz,base),null);assert.equal(j.clearStanding(x+dx,z+dz,base),false);}
 }
 assert.ok(absent>0&&present>0);
 for(const s of j.spotsOnFloor(level).filter(s=>s.cell===c))assert.equal(j.support(s.x,s.z,base),base);
});
test('decorative ceiling fragments stay absent where planned upper tile is absent',()=>{
 const b=building(5),i=Interior.of(b),level=2;
 const cell=Array.from({length:i.layer},(_,c)=>c).find(c=>i.room(c,level)?.kind==='office');
 assert.ok(cell>=0);const stained={...b,scars:b.scars.slice(),hurt:true};stained.scars[level*i.layer+cell]=3;
 const open={...stained,modules:b.modules.slice()};open.modules[(level+1)*i.layer+cell]=128;
 const count=snapshot=>{
   const i=Interior.of(snapshot),m=new MeshWriter(),box=m.box.bind(m),[x,z]=i.centre(cell),base=b.y+level*3;let n=0;
   m.box=(...args)=>{const [x0,y0,z0,x1,y1,z1]=args;if(Math.abs(y0-base-2.865)<.001&&Math.abs(y1-y0-.03)<.001&&x0>=x-i.sx/2&&x1<=x+i.sx/2&&z0>=z-i.sz/2&&z1<=z+i.sz/2)n++;return box(...args);};
   i.write(m,level,level);assert.ok(m.count>0);return n;
 };
 assert.ok(count(stained)>0,'existing ceiling fragments');
 assert.equal(count(open),0,'floating decorative tiles in absent ceiling');
});
