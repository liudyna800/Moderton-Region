// Optional real-game mobile touch regression. Same browser dependencies and
// environment overrides as daylight.browser.mjs; no dependencies in the game.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const root=process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/';
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-mobile-controls018';
await mkdir(output,{recursive:true});
const url=new URL(root);
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
try {
 const p=await browser.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(String(e)));
 const viewport=(width,height)=>p.setViewport({width,height,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await viewport(360,800);
 await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');await p.tap('#views');await p.tap('[data-mode="person"]');
 await p.waitForFunction(()=>document.body.dataset.view==='watch',{timeout:30000});
 await p.tap('#body');await p.waitForFunction(()=>document.body.dataset.view==='walk',{timeout:30000});
 const profile=()=>p.evaluate(()=>{
  const r=id=>document.getElementById(id).getBoundingClientRect().toJSON();
  const body=r('body'),stick=r('stick');
  return {body,stick,coarse:matchMedia('(pointer:coarse)').matches,
   overlap:Math.max(0,Math.min(body.right,stick.right)-Math.max(body.left,stick.left))*Math.max(0,Math.min(body.bottom,stick.bottom)-Math.max(body.top,stick.top)),
   leftHit:document.elementFromPoint(body.left+10,(body.top+body.bottom)/2)?.id,
   rightHit:document.elementFromPoint(body.right-10,(body.top+body.bottom)/2)?.id};
 });
 for(const [width,height] of [[320,640],[360,800],[390,844],[412,915],[800,360],[800,960]]){
  await viewport(width,height);await p.waitForFunction((w,h)=>innerWidth===w&&innerHeight===h,{},width,height);
  const info=await profile();console.log(width,height,info.overlap,info.leftHit,info.rightHit);
  assert.ok(info.coarse);assert.equal(info.overlap,0,'touch movement pad must not cover release control');
  assert.equal(info.leftHit,'body');assert.equal(info.rightHit,'body');
  assert.ok(info.body.left>=0&&info.body.right<=width);
  if(width===360||height===360)await p.screenshot({path:resolve(output,`walk-${width}x${height}.png`)});
 }
 await viewport(360,800);await p.waitForFunction(()=>innerWidth===360&&innerHeight===800);
 const info=await profile();await p.touchscreen.tap(info.body.left+10,(info.body.top+info.body.bottom)/2);
 await p.waitForFunction(()=>document.body.dataset.view==='watch',{timeout:30000});
 await p.tap('#body');await p.waitForFunction(()=>document.body.dataset.view==='walk',{timeout:30000});
 // Simulate a held movement value when opening the picker. The real UI
 // must release it before hiding the pad, not retain invisible movement.
 await p.evaluate(()=>{window.moderton.controls.stick.x=.7;});await p.tap('#views');
 assert.deepEqual(await p.evaluate(()=>[getComputedStyle(document.querySelector('#stick')).display,getComputedStyle(document.querySelector('#body')).display,window.moderton.controls.stick.x]),['none','none',0]);
 await p.screenshot({path:resolve(output,'walk-mode-picker.png')});
 await p.tap('#views');assert.equal(await p.$eval('#stick',e=>getComputedStyle(e).display),'block');
 await p.tap('#views');await p.tap('[data-mode="free"]');await p.waitForFunction(()=>document.body.dataset.view==='free');
 assert.deepEqual(await p.evaluate(()=>[getComputedStyle(document.querySelector('#stick')).display,getComputedStyle(document.querySelector('#lift')).display]),['block','flex']);
 await p.evaluate(()=>{window.moderton.controls.lift=1;});await p.tap('#views');
 assert.deepEqual(await p.evaluate(()=>[getComputedStyle(document.querySelector('#stick')).display,getComputedStyle(document.querySelector('#lift')).display,window.moderton.controls.lift]),['none','none',0]);
 await p.tap('#views');assert.equal(await p.$eval('#lift',e=>getComputedStyle(e).display),'flex');
 assert.deepEqual(errors,[]);
 // Desktop uses the original centered body button and no touch pad. In
 // particular the coarse-only responsive selector must not change it.
 const desktop=await browser.newPage();await desktop.setViewport({width:1024,height:768,deviceScaleFactor:1,isMobile:false,hasTouch:false});
 await desktop.goto(root,{waitUntil:'domcontentloaded',timeout:120000});
 const layout=await desktop.evaluate(()=>{document.body.dataset.view='walk';document.querySelector('#menu').hidden=true;const button=document.querySelector('#body');button.hidden=false;const r=button.getBoundingClientRect();return {coarse:matchMedia('(pointer:coarse)').matches,center:(r.left+r.right)/2,pad:getComputedStyle(document.querySelector('#stick')).display};});
 assert.deepEqual(layout,{coarse:false,center:512,pad:'none'});
 console.log('Mobile release hit test, mode-switch reset, restored flight controls and desktop layout passed.');
}finally{await browser.close();}
