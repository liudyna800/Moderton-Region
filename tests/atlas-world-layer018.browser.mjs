// Optional production-client regression. Use the browser dependencies from
// mobile-controls018.browser.mjs. Only ordinary map viewing and card taps.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const out=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-atlas-world-layer018'; await mkdir(out,{recursive:true});
const url=new URL(process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/');
for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
try{
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(String(e)));
 await p.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:120000});
 await p.waitForFunction(()=>window.moderton?.active && document.querySelector('#menu').hidden,{timeout:120000});
 await p.tap('[data-speed="0"]');
 const layer=()=>p.$eval('#layer',e=>e.getAttribute('aria-pressed'));
 const atlas=async()=>{await p.tap('#states');await p.waitForFunction(()=>!document.querySelector('#atlas').hidden && document.querySelector('#places button:not(:disabled)'));};
 const pick=await p.evaluate(async()=>{
   const e=moderton;
   for(let y=220;y<innerHeight-175;y+=16)for(let x=60;x<innerWidth-50;x+=19){
     const h=e.pick(x/innerWidth,y/innerHeight);if(!h || e.renderer.vehicleAt(h.x,h.z))continue;
     const c=await e.describe(6,h.cell);if(!c?.building||c.city<0||await e.citizenNear(h.x,h.z,3))continue;
     return [x,y];
   }
   throw new Error('expected an inspectable building in the paused city');
 });
 const card=async()=>{await p.touchscreen.tap(...pick);await p.waitForFunction(()=>!document.querySelector('#card').hidden);
   return p.$eval('#card',e=>({title:e.querySelector('#title').textContent,house:Array.from(e.querySelectorAll('dt')).some(n=>n.textContent==='Этажей')}));};
 assert.equal(await layer(),'false');
 const before=await card();assert.equal(before.house,true);await p.tap('#close');
 await atlas();await p.tap('#districtMode');await p.waitForFunction(()=>document.querySelector('#places .districtPlace'));
 const action=await p.$eval('#show',e=>e.textContent);
 await p.tap('#dismiss');const after=await card();
 console.log('Before/after ordinary atlas visit:', before,after,'world overlay:',await layer(), 'atlas action:',action);
 await p.screenshot({path:resolve(out,'after-atlas-tap.png')});
 assert.deepEqual(after,before,'after viewing the atlas the same tap must still inspect the same building');
 assert.equal(await layer(),'false');assert.match(action,/Показать/);await p.tap('#close');
 await atlas();await p.tap('#show');assert.equal(await layer(),'true');
 await atlas();await p.tap('#dismiss');assert.equal(await layer(),'true');
 assert.equal((await card()).house,false,'explicit political pick opens the city');await p.tap('#close');
 await atlas();await p.tap('#show');assert.equal(await layer(),'false');assert.deepEqual(await card(),before);
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
