// Optional real game WebGL regression. Uses the same external test browser
// packages as the project's other browser checks; no gameplay dependencies.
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
const out=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-entry-leaf0111';
await mkdir(out,{recursive:true});
const browser=await puppeteer.launch({headless:true,args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],executablePath:await chromium.executablePath(),protocolTimeout:120000});
try{
 const p=await browser.newPage(),errors=[];
 p.setDefaultTimeout(90000);
 p.on('pageerror',e=>errors.push(String(e)));
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 await p.setViewport({width:720,height:520,deviceScaleFactor:1});
 await p.goto(url.href,{waitUntil:'domcontentloaded'});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden&&[...window.moderton.renderer.buildings.values()].some(b=>b.floors>=5&&b.style===1&&b.progress===1&&!b.hurt));
 await p.click('[data-speed="0"]');await p.click('#views');await p.click('[data-mode="free"]');
 await p.waitForFunction(()=>document.body.dataset.view==='free');
 const choice=await p.evaluate(()=>{
  const e=window.moderton,r=e.renderer,b=[...r.buildings.values()].filter(b=>b.floors>=5&&b.style===1&&b.progress===1&&!b.hurt).sort((a,b)=>a.slot-b.slot)[0];
  const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][b.side];
  const c=e.camera,px=(b.x+b.w*.5)*12+dx*(b.w*6-2.5),pz=(b.z+b.d*.5)*12+dz*(b.d*6-2.5);
  c.eye=[px+dx*7,b.y+1.7,pz+dz*7];c.lookYaw=Math.atan2(-dx,-dz);c.lookPitch=-.05;
  return {slot:b.slot,side:b.side,kind:b.kind,dx,dz,y:b.y};
 });
 const ready=from=>p.waitForFunction(({slot,from})=>{
  const r=window.moderton.renderer,b=r.buildings.get(slot),room=r.rooms.get(slot);
  return b?.open&&room?.from===from&&b.mesh&&!b.shellDue&&!r.waiting.has(b)&&!r.bakingSlots.has(slot)&&r.doorMesh.entries.some(q=>q.interior.b.slot===slot);
 },{}, {slot:choice.slot,from});
 await ready(-1);
 const entry=await p.evaluate(slot=>{const records=window.moderton.renderer.doorMesh.entries.filter(q=>q.interior.b.slot===slot&&q.leaf.front);
  if(records.length!==1)throw Error('ground-floor control missing or duplicate');return {x:records[0].leaf.x,z:records[0].leaf.z};
 },choice.slot);
 // Camera stays 10 m in front of the same real door. At 7.5 m height
 // its active floors are 1..3; the ground threshold is still in view.
 for(const [height,from,label] of [[1.7,-1,'street'],[7.5,1,'upstairs'],[10.5,2,'higher'],[1.7,-1,'back']]){
  await p.evaluate(({height,choice,entry})=>{const c=window.moderton.camera;c.eye=[entry.x+choice.dx*10,choice.y+height,entry.z+choice.dz*10];c.lookYaw=Math.atan2(-choice.dx,-choice.dz);c.lookPitch=Math.atan2(1.15-height,10);},{height,choice,entry});
  await ready(from);
  const actual=await p.evaluate(slot=>{
   const r=window.moderton.renderer,room=r.rooms.get(slot),list=r.doorMesh.entries.filter(q=>q.interior.b.slot===slot);
   const fronts=list.filter(q=>q.leaf.front),otherOutside=list.filter(q=>!q.leaf.front&&(q.leaf.floor<room.from||q.leaf.floor>room.from+2));
   return {from:room.from,fronts:fronts.length,otherOutside:otherOutside.length,frontVertices:fronts.reduce((n,e)=>n+e.length/32,0),gl:r.gl.getError()};
  },choice.slot);
  console.log(label,choice,actual);
  if(label==='street'||label==='upstairs'){
   const shot=await p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>ok(window.moderton.canvas.toDataURL('image/png').split(',')[1]))));
   await writeFile(resolve(out,label+'.png'),Buffer.from(shot,'base64'));
  }
  assert.equal(actual.fronts,1,'front door must remain visible from the upper-floor camera window');
  assert.equal(actual.otherOutside,0);assert.ok(actual.frontVertices>0);assert.equal(actual.gl,0);
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
