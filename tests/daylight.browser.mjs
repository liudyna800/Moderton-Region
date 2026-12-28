// Optional real game-entrypoint WebGL2 smoke test. Serve the built root,
// set MODERTON_BROWSER_MODULES and MODERTON_GAME_URL as needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const root=process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/';
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-daylight';
await mkdir(output,{recursive:true});
try {
 const p=await browser.newPage();
 await p.setViewport({width:800,height:500,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 const errors=[];p.on('pageerror',e=>errors.push(String(e)));p.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
 await p.goto(root+'?seed=7&countries=1&cities=1&people=900&size=192&quality=low',{waitUntil:'networkidle2',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active&&window.moderton.status.people>=900&&window.moderton.renderer.buildings.size>50,{timeout:120000});
 await p.evaluate(()=>{const e=window.moderton;e.speed=0;const r=e.renderer,c=e.camera,x=c.x,z=c.z;
  c.mode='free';c.eye=[x-25,r.ground(x-25,z)+8,z];c.lookYaw=Math.PI*.45;c.lookPitch=.12;
  const old=r.render.bind(r);
  window.visualHour=12;
  r.render=(cam,dt,alpha,hide)=>{r.hour=window.visualHour;return old(cam,dt,alpha,hide)};
 });
 const values=[];
 for(const [h,yaw,pitch,label] of [[12,Math.PI*.45,.15,'noon'],[6.4,Math.PI*.40,.08,'dawn'],[17.6,-Math.PI*.40,.08,'dusk'],[0,Math.PI,.9,'midnight']]){
  await p.evaluate(([h,yaw,pitch])=>{window.visualHour=h;const e=window.moderton;e.camera.lookYaw=yaw;e.camera.lookPitch=pitch},[h,yaw,pitch]);
  await new Promise(ok=>setTimeout(ok,2200));
  const a=await p.evaluate(()=>{const e=window.moderton,r=e.renderer;return {hour:window.visualHour,active:e.active,night:r.night,error:r.gl.getError(),draws:r.hud.draws}});
  values.push(a);await p.screenshot({path:resolve(output,label+'.png')});
 }
 assert.ok(values.every(v=>v.active&&v.error===0&&v.draws>0));
 assert.equal(values[0].night,0);assert.equal(values[3].night,1);
 assert.deepEqual(errors,[]);console.log(JSON.stringify(values));
}finally{await browser.close()}
