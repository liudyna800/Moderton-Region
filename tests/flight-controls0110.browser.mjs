// Optional real WebGL regression for free-camera touch controls with the
// ordinary construction tray open. The map and city are kept paused.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const root=process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/';
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-flight-controls0110';
await mkdir(output,{recursive:true});
const url=new URL(root);
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
try {
 const p=await browser.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(String(e)));
 const viewport=async(width,height)=>{
  await p.setViewport({width,height,deviceScaleFactor:1,isMobile:true,hasTouch:true});
  await p.waitForFunction((w,h)=>innerWidth===w&&innerHeight===h,{},width,height);
 };
 await p.setViewport({width:640,height:360,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');await p.tap('#views');await p.tap('[data-mode="free"]');
 await p.waitForFunction(()=>document.body.dataset.view==='free');
 const selectors=['#stick','#rise','#sink','#dispatch','#layer','#open','[data-speed="0"]','[data-speed="1"]','[data-speed="5"]','[data-speed="50"]'];
 const check=async(width,height,stage)=>{
  const points=await p.evaluate(selectors=>{
    return [...selectors,...Array.from(document.querySelectorAll('#tray:not([hidden]) #tools button')).map(b=>'[data-tool="'+b.dataset.tool+'"]'),...(document.querySelector('#tray').hidden||document.querySelector('#kind').hidden?[]:['#kind'])].map(selector=>{
      const e=document.querySelector(selector),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,
        // Sample a 50%-diameter cross entirely inside the circular pad or
        // button. A center-only check misses partially covered controls.
        sampled=[[x,y],[x-b.width/4,y],[x+b.width/4,y],[x,y-b.height/4],[x,y+b.height/4]];
      return {selector,rect:b.toJSON(),covered:sampled.filter(([u,v])=>!e.contains(document.elementFromPoint(u,v))).map(([u,v])=>document.elementFromPoint(u,v)?.closest('button,#stick,#kind')?.id??'none')};
    });
  },selectors);
  for(const {selector,rect,covered} of points) {
    assert.ok(rect.width>=40&&rect.height>=40,stage+' '+width+'×'+height+' '+selector+' remains usable');
    assert.ok(rect.x>=0&&rect.y>=0&&rect.right<=width+1&&rect.bottom<=height+1,stage+' '+selector+' fits');
    assert.deepEqual(covered,[],stage+' '+width+'×'+height+' '+selector+' covered by another control');
  }
  console.log(stage,width,height,'all controls hit-tested');
 };
 // Before 0.1.10, these lift buttons hit the map layer / city service HUD
 // at their centers in this genuine free-camera + construction state.
 await p.tap('[data-group="found"]');
 await check(640,360,'construction');
 for(const [width,height] of [[568,320],[640,320],[640,360],[800,360],[915,412],[360,800],[800,960]]){
  await viewport(width,height);await check(width,height,'construction');
 }
 // Selecting the building chooser adds another row on narrow screens;
 // prove the scale/position still works and no ordinary controls are lost.
 await p.tap('[data-tool="build"]');
 for(const [width,height] of [[568,320],[640,320],[640,360],[800,360],[915,412],[360,800],[800,960]]){
  await viewport(width,height);await check(width,height,'chooser');
 }
 await viewport(640,360);
 await p.screenshot({path:resolve(output,'flight-chooser-640x360.png')});
 const held=async(id,v)=>{
   const b=await p.$eval('#'+id,e=>e.getBoundingClientRect().toJSON());
   const height=await p.evaluate(()=>window.moderton.camera.eye[1]);
   await p.touchscreen.touchStart(b.x+b.width/2,b.y+b.height/2);
   await p.waitForFunction(v=>window.moderton.controls.lift===v,{},v);
   await p.waitForFunction((y,v)=>(window.moderton.camera.eye[1]-y)*v>0.15,{timeout:30000},height,v);
   const now=await p.evaluate(()=>window.moderton.camera.eye[1]);
   await p.touchscreen.touchEnd();
   await p.waitForFunction(()=>window.moderton.controls.lift===0);
   assert.ok((now-height)*v>0.15,'real vertical camera movement');
   assert.equal(await p.$eval('#card',e=>e.hidden),true,'unrelated city service card remains closed');
   console.log(id,'physical camera delta',now-height);
 };
 await held('rise',1);await held('sink',-1);
 // The pad is transformed as a whole, so its normalized touch motion and
 // knob remain in sync even in the shortest landscape viewport.
 await viewport(568,320);
 const b=await p.$eval('#stick',e=>e.getBoundingClientRect().toJSON());
 await p.touchscreen.touchStart(b.x+b.width*.83,b.y+b.height*.5);
 await p.waitForFunction(()=>window.moderton.controls.stick.x>.55);
 const pad=await p.evaluate(()=>{let s=document.querySelector('#stick').getBoundingClientRect(),k=document.querySelector('#knob').getBoundingClientRect();return {s:s.toJSON(),k:k.toJSON()};});
 assert.ok(pad.k.left>=pad.s.left&&pad.k.right<=pad.s.right+1);
 await p.touchscreen.touchEnd();
 await p.waitForFunction(()=>window.moderton.controls.stick.x===0);
 // Preserve previous camera picker handling, portrait vertical layout, and
 // normal landscape controls after the tray is closed.
 await p.tap('#hand');await check(568,320,'normal');
 await p.tap('#views');
 assert.equal(await p.$eval('#stick',e=>getComputedStyle(e).display),'none');
 assert.equal(await p.$eval('#lift',e=>getComputedStyle(e).display),'none');
 await p.tap('#views');
 await viewport(360,800);await check(360,800,'normal portrait');
 assert.equal(await p.$eval('#lift',e=>getComputedStyle(e).flexDirection),'column');
 assert.equal(await p.$eval('#stick',e=>e.getBoundingClientRect().width),124);
 // Fine-pointer controls stay hidden even in these same landscape sizes.
 const desktop=await browser.newPage();
 desktop.on('pageerror',e=>errors.push(String(e)));
 await desktop.setViewport({width:800,height:360,deviceScaleFactor:1,isMobile:false,hasTouch:false});
 await desktop.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await desktop.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await desktop.click('[data-speed="0"]');await desktop.click('#views');await desktop.click('[data-mode="free"]');
 await desktop.waitForFunction(()=>document.body.dataset.view==='free');
 await desktop.click('[data-group="found"]');
 const d=await desktop.evaluate(()=>({coarse:matchMedia('(pointer:coarse)').matches,stick:getComputedStyle(document.querySelector('#stick')).display,lift:getComputedStyle(document.querySelector('#lift')).display}));
 assert.deepEqual(d,{coarse:false,stick:'none',lift:'none'});
 // The keyboard still drives the free camera when its tool tray is open.
 const y=await desktop.evaluate(()=>window.moderton.camera.eye[1]);
 await desktop.keyboard.down('e');
 await desktop.waitForFunction(y=>window.moderton.camera.eye[1]>y+.15,{timeout:30000},y);
 await desktop.keyboard.up('e');
 assert.deepEqual(errors,[]);
 console.log('PASS: actual flight controls, full hit targets and camera displacement');
} finally {await browser.close();}
