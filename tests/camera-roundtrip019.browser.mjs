// Real production UI, ordinary camera buttons only. Uses the optional browser
// dependencies documented in the other .browser.mjs tests.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const out=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-roundtrip019';await mkdir(out,{recursive:true});
const url=new URL(process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/');
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
try{
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(String(e)));
 await p.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');
 const mode=async m=>{if(await p.$eval('#modes',e=>e.hidden))await p.tap('#views');await p.tap('[data-mode="'+m+'"]');await p.waitForFunction(m=>moderton.camera.mode===m,{},m);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
 const point=()=>p.evaluate(()=>{const c=moderton.camera;return [c.x,c.z,c.zoom]});
 const drift=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
 const results=[];
 for(const m of ['iso','pixel']){
   await mode(m);const start=await point();
   await p.screenshot({path:resolve(out,m+'-before.png')});
   for(let i=0;i<3;i++){await mode('free');await mode(m);}
   const end=await point(),delta=drift(start,end);
   await p.screenshot({path:resolve(out,m+'-after.png')});
   console.log({m,start,end,delta});results.push({delta,start,end});
 }
 for(const {delta,start,end} of results){assert.ok(delta<.03,'looking in free view without moving must not pan the city');assert.equal(end[2],start[2]);}
 // A deliberate look gesture invalidates the old bookmark: an actual
 // flight must not snap back to the previous map landmark.
 await mode('free');
 const priorYaw=await p.evaluate(()=>moderton.camera.lookYaw);
 await p.touchscreen.touchStart(150,400);
 await p.touchscreen.touchMove(180,405);await p.touchscreen.touchMove(225,415);
 await p.touchscreen.touchEnd();
 const moved=await p.evaluate(()=>{
   const c=moderton.camera,d=c.lookDirection(),limit=moderton.renderer.size*12;
   const bound=v=>Math.max(0,Math.min(limit,v));
   return {yaw:c.lookYaw,target:[bound(c.eye[0]+60*d[0]),bound(c.eye[2]+60*d[2])]};
 });
 assert.ok(Math.abs(priorYaw-moved.yaw)>.05,'real swipe turned the free camera');
 await mode('iso');
 assert.ok(drift(moved.target,await point())<.03,'moving the free view preserves the usual new location');
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
