// Optional full-build touch regression. Use the same browser packages and
// MODERTON_GAME_URL / MODERTON_BROWSER_MODULES as the other .browser.mjs tests.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-iso-pan0114';
await mkdir(output,{recursive:true});
const url=new URL(process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/');
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
try {
 const p=await browser.newPage(),errors=[];
 p.on('pageerror',e=>errors.push(String(e)));
 await p.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');
 const center=await p.evaluate(()=>[moderton.camera.x,moderton.camera.z]);
 const errorsPx=[];
 for(const [name,yaw,pitch,dx,dy,x,y,steps] of [
  ['upper',.58,.44,96,62,85,201,6],['lower',-1.22,.44,-132,-70,272,653,9],['middle',.8,.85,72,90,108,410,10]
 ]){
  // Only preset the same ordinary camera and identify its starting world
  // point. Send the entire gesture through the browser's actual touch API.
  const hit=await p.evaluate(({center,yaw,pitch,x,y})=>{
   const e=moderton,c=e.camera;c.x=center[0];c.z=center[1];c.zoom=260;c.pitch=pitch;c.yaw=yaw;c.update(e.renderer.ground);
   const u=x/innerWidth,v=y/innerHeight,o=c.eye,d=c.ray(u,v),hit=e.pick(u,v);
   if(!hit)throw Error('test camera missed the town');
   const t=Math.abs(d[0])>Math.abs(d[2])?(hit.x-o[0])/d[0]:(hit.z-o[2])/d[2];
   return [hit.x,o[1]+d[1]*t,hit.z];
  },{center,yaw,pitch,x,y});
  await p.touchscreen.touchStart(x,y);
  for(let i=1;i<=steps;i++)await p.touchscreen.touchMove(x+dx*i/steps,y+dy*i/steps);
  await p.touchscreen.touchEnd();
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const projected=await p.evaluate(hit=>moderton.screen(...hit),hit);
  assert.ok(projected,'grabbed city point is still visible');
  const drift=Math.hypot(projected[0]-x-dx,projected[1]-y-dy);
  console.log(name,'drift (CSS px):',drift);
  errorsPx.push(drift);
  if(name==='upper')await p.screenshot({path:resolve(output,'dragged-town.png')});
 }
 assert.ok(errorsPx.every(v=>v<1.5),'street remains under the moving finger: '+errorsPx.join(', '));
 assert.deepEqual(errors,[]);
} finally {await browser.close();}
