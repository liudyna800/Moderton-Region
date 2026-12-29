// Optional production Chromium regression. Purely visual, manually authored
// building snapshots on a paused generated town: no gameplay incident / save.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const url=new URL(process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/');
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:300,size:128,quality:'low'}))url.searchParams.set(k,v);
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-partition-door0112';
await mkdir(output,{recursive:true});
const browser=await puppeteer.launch({headless:true,args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],executablePath:await chromium.executablePath(),protocolTimeout:150000});
try{
 const p=await browser.newPage();p.setDefaultTimeout(90000);const errors=[];
 p.on('pageerror',e=>errors.push(String(e)));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 await p.setViewport({width:640,height:480,deviceScaleFactor:1});
 await p.goto(url.href,{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden);
 await p.click('[data-speed="0"]');await p.click('#views');await p.click('[data-mode="free"]');
 const slot=await p.evaluate(()=>{const e=window.moderton,r=e.renderer,b=[...r.buildings.values()].filter(b=>b.style===1&&b.progress===1&&!b.hurt&&b.floors>=3).sort((a,b)=>a.slot-b.slot)[0];
  if(!b)throw Error('no residential facade in fixture');
  e.camera.eye=[(b.x+b.w*.5)*12,b.y+4.5,(b.z+b.d*.5)*12];return b.slot;
 });
 await p.waitForFunction(slot=>window.moderton.renderer.doorMesh.entries.some(q=>q.interior.b.slot===slot),{},slot);
 const chosen=await p.evaluate(slot=>{
  const e=window.moderton,r=e.renderer,b=r.buildings.get(slot),i=r.doorMesh.entries.find(q=>q.interior.b.slot===slot).interior;
  for(const l of i.leaves(1,1).filter(l=>!l.front)){
   const bb={...b,modules:b.modules.slice(),scars:b.scars.slice(),glass:b.glass.slice(),hurt:true};bb.scars[i.layer*l.floor+l.cell]=64;
   const next=i.constructor.of(bb);
   if(next.wallDamage(l.cell,l.floor,l.side)!=='bow')continue;
   const d=[0,1,0,-1][l.side],z=[-1,0,1,0][l.side],c=e.camera;
   // Use unchanged indoor viewpoint for before/after; look directly at
   // the planned side from inside its furnished room.
   c.eye=[l.x-d*2.4,b.y+3*l.floor+1.24,l.z-z*2.4];c.lookPitch=0;c.lookYaw=Math.atan2(d,z);
   window.doorFixture={bb,b,i,l};
   return {slot,cell:l.cell,side:l.side,floor:l.floor,coordinates:[l.x,l.z],tick:r.words[0]};
  }throw Error('no authored doorway fixture');
 },slot);
 const shot=async label=>{
  const data=await p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>ok(window.moderton.canvas.toDataURL('image/png').split(',')[1]))));
  await writeFile(resolve(output,label+'.png'),Buffer.from(data,'base64'));
 };
 await shot('normal');
 await p.evaluate(()=>{
  const e=window.moderton,r=e.renderer,{bb:b}=window.doorFixture,n=b.modules.length,words=Math.ceil(n/4),d=new Uint32Array(18+words*3),f=new Float32Array(d.buffer);
  // Usual building snapshot protocol used by the renderer. Change only
  // the single room surface flag in a private visual fixture.
  d[0]=1;d.set([b.slot,1,b.kind,b.style,b.x,b.z,b.w,b.d,b.floors,b.side,b.seed],1);
  f[12]=b.y;f[13]=b.progress;d[15]=b.handle;f[16]=b.integrity;
  const bytes=new Uint8Array(d.buffer);bytes.set(b.modules,18*4);bytes.set(b.glass,(18+words)*4);bytes.set(b.scars,(18+2*words)*4);
  r.applyBuildings(d);
 });
 await p.waitForFunction(({slot})=>{const r=window.moderton.renderer,b=r.buildings.get(slot),q=r.rooms.get(slot);
  return b?.hurt&&q?.b===b&&b?.wreck?.count&&!b.shellDue&&!b.roomsDue&&!r.waiting.has(b)&&!r.bakingSlots.has(slot);},{},chosen);
 await shot('blocked-door');
 const state=await p.evaluate(({slot,cell,side,floor})=>{
  const r=window.moderton.renderer,{i:original}=window.doorFixture,b=r.buildings.get(slot),i=original.constructor.of(b);
  const f=i.floor(floor),t=f.tears.find(t=>t.side===side&&t.cell===cell),m=new r.writer.constructor();i.tear(m,t,floor);
  const bytes=m.data(),dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let wood=0,steel=0,grid=0;
  for(let o=0;o<bytes.length;o+=32){const c=dv.getUint32(o+16,true)&0xffffff;wood+=+(c===0x3c5f8a||c===0x5a8ab9);steel+=+(c===0xa8a29a);grid+=+(c===0x2c394b);}
  return {wood,steel,grid,dynamicDuplicate:r.doorMesh.entries.some(q=>q.interior===i&&q.leaf.cell===cell&&q.leaf.side===side&&q.leaf.floor===floor),gl:r.gl.getError(),tick:r.words[0]};
 },chosen);
 console.log('authored blocked doorway',chosen,state);
 assert.equal(state.tick,chosen.tick);assert.equal(state.gl,0);assert.equal(state.dynamicDuplicate,false);
 assert.ok(state.wood>0&&state.steel>0,'authored wooden leaf and handle missing from the blocked doorway');assert.equal(state.grid,0);
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
