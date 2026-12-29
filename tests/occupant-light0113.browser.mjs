// Optional production WebGL2 regression. Test-only ordinary inhabitants and
// lighting rosters, paused time. No saved city is modified or advanced.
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
const out=process.env.MODERTON_SCREENSHOTS??'/tmp/moderton-occupant-light0113';
await mkdir(out,{recursive:true});
const browser=await puppeteer.launch({headless:true,args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],executablePath:await chromium.executablePath(),protocolTimeout:180000});
try{
 const p=await browser.newPage();const errors=[];p.on('pageerror',e=>errors.push(String(e)));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});p.setDefaultTimeout(90000);
 await p.setViewport({width:640,height:440,deviceScaleFactor:1});await p.goto(url.href,{waitUntil:'domcontentloaded'});
 await p.waitForFunction(()=>window.moderton?.active&&document.querySelector('#menu').hidden&&[...window.moderton.renderer.buildings.values()].some(b=>b.floors>=5&&b.style===1&&b.progress===1&&!b.hurt));
 await p.click('[data-speed="0"]');await p.click('#views');await p.click('[data-mode="free"]');
 const slot=await p.evaluate(()=>{const e=window.moderton,r=e.renderer,b=[...r.buildings.values()].filter(b=>b.floors>=5&&b.style===1&&b.progress===1&&!b.hurt&&(r.flags[b.slot]&1)).sort((a,b)=>a.slot-b.slot)[0];if(!b)throw Error('no powered neutral residence');
  e.camera.eye=[(b.x+b.w/2)*12,b.y+7.5,(b.z+b.d/2)*12];return b.slot;});
 await p.waitForFunction(slot=>{const r=window.moderton.renderer,b=r.buildings.get(slot);return r.rooms.get(slot)?.from===1&&b.open&&b.mesh&&!b.shellDue&&!r.waiting.has(b)&&!r.bakingSlots.has(slot);},{},slot);
 const data=await p.evaluate(slot=>{
  const e=window.moderton,r=e.renderer,c=e.camera,gl=r.gl,b=r.buildings.get(slot),floor=2,flat=floor*b.w*b.d+1,tick=r.words[0];
  const sid=0xf111,cid=0xf112;
  const person=(id,act,flat)=>[id,act,flat,slot+1,0,0,0,0,floor],light=(id,act,flat)=>[slot,id,flat|floor<<12|act<<20];
  const list=Uint32Array.from([...person(sid,1,flat),...person(cid,12,flat+1)]);
  const mask=Uint32Array.from([...light(sid,1,flat),...light(cid,12,flat+1)]);
  r.syncOccupants(slot,list,tick);const g=r.occupants,i=g.inside;
  const sleeper=g.people.get(sid),cook=g.people.get(cid),a=i.cellAt(sleeper.x,sleeper.z),z=i.cellAt(cook.x,cook.z);
  if(a===z)throw Error('fixture needs different rooms');r.hour=1;
  const pose=(person)=>{const cell=i.cellAt(person.x,person.z),[cx,cz]=i.centre(cell);let dx=cx-person.x,dz=cz-person.z;
   if(Math.hypot(dx,dz)<.1){dx=1;dz=1;}const h=person.y+(person.act===1?.45:1.0),len=Math.hypot(dx,dz),d=Math.min(2,len);
   c.eye=[person.x+d*dx/len,b.y+floor*3+1.75,person.z+d*dz/len];c.lookYaw=Math.atan2(-dx,-dz);c.lookPitch=Math.atan2(h-c.eye[1],d);};
  const readings=[];
  const power=(on)=>{r.flags[slot]=on?r.flags[slot]|1:r.flags[slot]&~1;r.syncLights(mask,true);r.updateOccupants(0,tick);r.updateOccupants(0,tick);};
  for(const [label,actor,hide] of [['sleep',sleeper,cid],['cook',cook,sid]]){pose(actor);
   for(const on of [false,true]){power(on);r.render(c,0,0,hide);
    const scene=e.canvas.toDataURL().split(',')[1];
    // Render just this existing indoor actor pass on the same framebuffer
    // to measure person pixels independently of the lit wall behind them.
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);gl.depthMask(true);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    r.drawIndoorOccupants(r.programs.agent,c,hide);
    const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let total=0,count=0;for(let k=0;k<pixels.length;k+=4){const rgb=pixels[k]+pixels[k+1]+pixels[k+2];if(rgb){total+=rgb;count++;}}
    readings.push({label,on,total,count,gl:gl.getError(),scene});
   }
  }
  return {readings,slot,kind:b.kind,a,z,floor,tick,night:r.night};
 },slot);
 for(const item of data.readings){const {scene,...summary}=item;console.log(summary);await writeFile(resolve(out,item.label+'-'+(item.on?'on':'off')+'.png'),Buffer.from(scene,'base64'));assert.equal(item.gl,0);assert.ok(item.count>30,'actual actor pixels rendered');}
 const [s0,s1,c0,c1]=data.readings;
 assert.equal(s0.count,s1.count);assert.equal(c0.count,c1.count);
 assert.ok(c1.total>c0.total*1.15,'actual kitchen lamp still illuminates the cook');
 assert.equal(s0.total,s1.total,'sleeping actor in a dark room cannot brighten just because the building has power');
 assert.deepEqual(errors,[]);console.log('night',data.night,'sleep/cook cells',data.a,data.z,'PASS room-resolved actor illumination');
}finally{await browser.close();}
