// Run against a production build, using the same optional Chromium packages as
// iso-pan0114.browser.mjs. Only ordinary menu, atlas and speed controls are used.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
const req=createRequire(resolve(process.env.MODERTON_BROWSER_MODULES??'.','package.json'));
const {default:puppeteer}=await import(pathToFileURL(req.resolve('puppeteer-core')).href);
const {default:chromium}=await import(pathToFileURL(req.resolve('@sparticuz/chromium')).href);
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
const output=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-modal-focus017';
await mkdir(output,{recursive:true});
const root=process.env.MODERTON_GAME_URL??'http://127.0.0.1:8110/';
try {
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 const focus=()=>page.evaluate(()=>document.activeElement.id);
 for(const [width,height,touch] of [[390,844,true],[1200,800,false]]){
  await page.setViewport({width,height,deviceScaleFactor:1,isMobile:touch,hasTouch:touch});
  await page.goto(root,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.moderton);
  await page.keyboard.press('Tab');
  const initial=await focus();
  const url=new URL(root);
  for(const [k,v] of Object.entries({seed:7,countries:1,cities:1,people:120,size:128,quality:'low'}))url.searchParams.set(k,v);
  await page.goto(url.href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden,{timeout:120000});
  await page.click('[data-speed="0"]');
  await page.click('#states');
  await page.waitForFunction(()=>document.querySelector('#places button')&&!document.querySelector('#atlas').hidden);
  // Traverse the short route from the first modal control backwards to the
  // HUD. If x50 is still reachable, activate it exactly as a keyboard user can.
  await page.focus('#dismiss');
  let escaped=false;
  await page.keyboard.down('Shift');
  for(let i=0;i<36;++i){
   await page.keyboard.press('Tab');
   if(await page.evaluate(()=>document.activeElement.dataset.speed==='50')){escaped=true;break;}
  }
  await page.keyboard.up('Shift');
  if(escaped)await page.keyboard.press('Enter');
  const speed=await page.evaluate(()=>window.moderton.speed);
  await page.screenshot({path:resolve(output,'atlas-'+width+'.png')});
  console.log({width,height,initial,atlasReachedSpeed50:escaped,speed});
  assert.equal(initial,'fresh','first Tab must focus Quick Start, not the scene');
  assert.equal(escaped,false,'atlas must never route Tab to the covered HUD');
  assert.equal(speed,0,'opening/interacting with the atlas preserves pause');
  await page.keyboard.press('Escape');
  assert.equal(await focus(),'states','closing atlas restores its opener');
  await page.click('#open');
  assert.equal(await focus(),'back');
  await page.keyboard.press('Enter');
  assert.equal(await focus(),'open','continuing returns focus to the opener');
  await page.click('[data-speed="1"]');
  assert.equal(await page.evaluate(()=>window.moderton.speed),1,'HUD remains usable after close');
 }
 assert.deepEqual(errors,[]);
} finally {await browser.close();}
