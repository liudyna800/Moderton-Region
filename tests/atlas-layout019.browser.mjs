// Optional real WebGL/mobile atlas regression. See mobile-controls018.browser.mjs
// for browser dependencies. Use a neutral paused city, never a private save.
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
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-atlas-layout019';
await mkdir(output,{recursive:true});
const url=new URL(root);
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
try {
 const p=await browser.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(String(e)));
 const viewport=async(width,height,touch=true)=>{
  await p.setViewport({width,height,deviceScaleFactor:1,isMobile:touch,hasTouch:touch});
  await p.waitForFunction((w,h)=>innerWidth===w&&innerHeight===h,{},width,height);
 };
 await p.setViewport({width:360,height:800,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');
 const open=async()=>{
  await p.tap('#states');
  await p.waitForFunction(()=>document.querySelectorAll('#places button').length>0,{timeout:120000});
  if(await p.$eval('#districtMode',e=>e.getAttribute('aria-pressed'))==='false')await p.tap('#districtMode');
  await p.waitForFunction(()=>document.querySelector('#places .districtPlace'),{timeout:120000});
  await p.evaluate(()=>{for(const id of ['#atlas','#sheet aside','#places'])document.querySelector(id).scrollTop=0;});
 };
 await open();
 const metrics=()=>p.evaluate(()=>{
  const r=id=>{const e=document.querySelector(id),b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,scrollWidth:e.scrollWidth,scrollHeight:e.scrollHeight,clientWidth:e.clientWidth,clientHeight:e.clientHeight,scrollTop:e.scrollTop};};
  return {sheet:r('#sheet'),atlas:r('#atlas'),canvas:r('#geo'),aside:r('#sheet aside'),legend:r('#districtLegend'),places:r('#places'),dismiss:r('#dismiss')};
 });
 for(const [width,height,touch] of [[320,640,true],[360,800,true],[390,844,true],[412,915,true],[568,320,true],[640,360,true],[800,360,true],[800,960,true]]){
  await viewport(width,height,touch);
  const a=await metrics();
  console.log('layout',width,height,'list',a.places.h,'map',a.canvas.w,a.canvas.h,'sheet',a.sheet.w,a.sheet.h);
  assert.ok(a.places.h>=132,'city/plot list must have a real scroll window');
  assert.ok(a.legend.scrollWidth<=a.legend.clientWidth+1,'district legend must not clip horizontally');
  assert.ok(Math.abs(a.canvas.w-a.canvas.h)<=1,'map stays square for correct picking');
  assert.ok(a.canvas.w>=160,'map cannot collapse to an unreadable strip');
  assert.ok(a.canvas.x>=0&&a.canvas.x+a.canvas.w<=width+1);
  if(width>height&&height<=500){
   assert.ok(a.sheet.h<=height-27,'landscape sheet fits the viewport');
   assert.ok(a.canvas.y>=0&&a.canvas.y+a.canvas.h<=height+1);
   assert.ok(a.canvas.x+a.canvas.w<=a.aside.x+1,'controls are beside the map');
   assert.ok(a.aside.scrollHeight>a.aside.clientHeight,'details can scroll independently');
   assert.equal(a.atlas.scrollHeight,a.atlas.clientHeight,'landscape does not move the whole map offscreen');
  }
  if([320,568].includes(width))await p.screenshot({path:resolve(output,'atlas-'+width+'x'+height+'.png')});
 }
 // Genuine touch swipe on short portrait: reveal the list and lower action.
 await viewport(320,640);
 const swipe=async(x,y,to)=>{
  await p.touchscreen.touchStart(x,y);
  for(let i=1;i<=12;i++)await p.touchscreen.touchMove(x,y+(to-y)*i/12);
  await p.touchscreen.touchEnd();
 };
 await swipe(135,483,285);
 await p.waitForFunction(()=>document.querySelector('#atlas').scrollTop>40,{timeout:10000});
 let a=await metrics();assert.ok(a.places.y<640-80,'portrait swipe reveals the rows');
 await p.screenshot({path:resolve(output,'portrait-list.png')});
 // A scroll within the visible row list must let the player reach later plots.
 await p.evaluate(()=>document.querySelector('#places').scrollTop=0);
 a=await metrics();const listY=Math.min(a.places.y+a.places.h-10,630);
 await swipe(a.places.x+a.places.w/2,listY,Math.max(a.places.y+4,listY-90));
 await p.waitForFunction(()=>document.querySelector('#places').scrollTop>0,{timeout:10000});
 await p.tap('#districtLegend'); // no row is selected by scrolling
 assert.equal(await p.$eval('#atlas',e=>e.hidden),false);
 // Landscape details scroll without moving the square map. The close header
 // remains tappable even when viewing rows below the fold.
 await viewport(568,320);
 await p.evaluate(()=>{document.querySelector('#atlas').scrollTop=0;document.querySelector('#sheet aside').scrollTop=0;});
 const before=await metrics();
 await swipe(before.aside.x+before.aside.w*.58,265,90);
 await p.waitForFunction(()=>document.querySelector('#sheet aside').scrollTop>60,{timeout:10000});
 const after=await metrics();
 assert.deepEqual(after.canvas,before.canvas,'scrolling details must keep the map fixed');
 assert.ok(after.dismiss.y>=0&&after.dismiss.y+after.dismiss.h<=320);
 assert.equal(await p.evaluate(()=>{const b=document.querySelector('#dismiss').getBoundingClientRect();return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.id;}),'dismiss');
 await p.screenshot({path:resolve(output,'landscape-list.png')});
 await p.tap('#dismiss'); assert.equal(await p.$eval('#atlas',e=>e.hidden),true);
 // Search and actual list row are usable in the narrow mobile atlas.
 await viewport(320,640); await open();
 await p.evaluate(()=>document.querySelector('#citySearch').scrollIntoView({block:'center'}));
 await p.tap('#citySearch');await p.type('#citySearch','Жилой');
 await p.waitForFunction(()=>Array.from(document.querySelectorAll('#places .districtPlace')).some(b=>!b.hidden),{timeout:10000});
 assert.ok((await p.$$eval('#places .districtPlace',es=>es.filter(e=>!e.hidden).map(e=>e.textContent))).every(s=>s.includes('Жилой')));
 await p.evaluate(()=>document.querySelector('#citySearch').blur());
 const row=await p.$('#places .districtPlace:not([hidden])');
 await row.tap();
 await p.waitForFunction(()=>document.querySelector('#atlas').hidden&&!document.querySelector('#card').hidden,{timeout:30000});
 assert.ok((await p.$eval('#title',e=>e.textContent)).length>0,'ordinary city card opened');
 await p.tap('#close');
 // Actual map tap with a neutral unowned cell gives the same coordinate
 // mapping on a resized landscape canvas, not a shifted/stretching image.
 await viewport(568,320);await open();
 const pick=await p.evaluate(async()=>{
  const e=window.moderton,n=e.renderer.size,grid=new Uint16Array(await e.describe(7)),b=document.querySelector('#geo').getBoundingClientRect();
  let at=-1;
  for(let z=Math.floor(n/4);z<Math.floor(n*3/4)&&at<0;z++)for(let x=Math.floor(n/4);x<Math.floor(n*3/4);x++)if(grid[z*n+x]===0){at=z*n+x;break;}
  if(at<0)throw Error('no neutral map cell');
  const x=at%n+.5,z=Math.floor(at/n)+.5;
  return {u:Math.round(b.x+b.width*x/n),v:Math.round(b.y+b.height*z/n),x,z,n,b:b.toJSON()};
 });
 await p.touchscreen.tap(pick.u,pick.v);
 await p.waitForFunction(()=>document.querySelector('#atlas').hidden,{timeout:20000});
 const camera=await p.evaluate(()=>({x:window.moderton.camera.x,z:window.moderton.camera.z}));
 assert.ok(Math.abs(camera.x-pick.x*12)<=pick.n*12/pick.b.width+1);
 assert.ok(Math.abs(camera.z-pick.z*12)<=pick.n*12/pick.b.height+1);
 assert.deepEqual(errors,[]);
 // A separate fine-pointer page avoids Chromium's emulation-toggle reload.
 const desktop=await browser.newPage();
 desktop.on('pageerror',e=>errors.push(String(e)));
 await desktop.setViewport({width:1024,height:768,deviceScaleFactor:1,isMobile:false,hasTouch:false});
 await desktop.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await desktop.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await desktop.click('[data-speed="0"]');await desktop.click('#states');
 await desktop.waitForFunction(()=>document.querySelectorAll('#places button').length>0,{timeout:120000});
 await desktop.click('#districtMode');
 await desktop.waitForFunction(()=>document.querySelector('#places .districtPlace'),{timeout:120000});
 const d=await desktop.evaluate(()=>{const box=id=>document.querySelector(id).getBoundingClientRect().toJSON();return {sheet:box('#sheet'),map:box('#geo'),aside:box('#sheet aside'),places:box('#places')};});
 assert.ok(d.places.height>=132&&d.map.width===d.map.height&&d.map.right<=d.aside.left+1);
 assert.ok(d.sheet.bottom<=768&&d.sheet.right<=1024);
 await desktop.screenshot({path:resolve(output,'atlas-1024x768.png')});
 await desktop.click('#dismiss');assert.equal(await desktop.$eval('#atlas',e=>e.hidden),true);
 assert.deepEqual(errors,[]);
 console.log('Atlas layout, real touch swipes, search/list tap, sticky close and resized map picking passed.',camera);
}finally{await browser.close();}
