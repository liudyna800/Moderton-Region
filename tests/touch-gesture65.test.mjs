import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';

const bundled=await rolldown({input:new URL('../web/src/controls.ts',import.meta.url).pathname});
const {output}=await bundled.generate({format:'esm'});
const {Controls}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

function fixture(){
 const handlers=new Map();
 globalThis.addEventListener=(event,handler)=>handlers.set(event,handler);
 globalThis.document={pointerLockElement:null,addEventListener(){}};
 const canvas={style:{},clientHeight:400,addEventListener:(event,handler)=>handlers.set(event,handler),setPointerCapture(){},hasPointerCapture(){return false;},releasePointerCapture(){},getBoundingClientRect:()=>({left:0,top:0,width:400,height:400})};
 const camera={mode:'pixel',height:200,pixelStep:[1,1],x:200,z:200,zoom:200,update(){}};
 const engine={canvas,camera,sound:{unlock(){}},renderer:{size:128,ground:()=>0},pick:()=>null};
 const controls=new Controls(engine), brush=[],taps=[];
 controls.brush=(u,v)=>brush.push([u,v]);controls.onTap=(u,v)=>taps.push([u,v]);
 return {controls,camera,brush,taps,handlers,fire:(type,id,x,y)=>handlers.get(type)({type,pointerId:id,pointerType:'touch',button:0,clientX:x,clientY:y})};
}
test('a pinch on an active terrain brush stays a camera gesture until all fingers lift',()=>{
 const {fire,brush,taps,camera}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,250,250);
 fire('pointermove',2,260,260);
 fire('pointermove',2,270,270);
 fire('pointerup',2,270,270);
 const x=camera.x;
 fire('pointermove',1,130,100);
 fire('pointerup',1,130,100);
 assert.equal(brush.length,0,'no unintended terrain stroke from the remaining pinch finger');
 assert.equal(taps.length,0);
 assert.notEqual(camera.x,x,'remaining finger can pan the map');
 fire('pointerdown',3,100,100);
 fire('pointermove',3,110,100);
 fire('pointerup',3,110,100);
 assert.equal(brush.length,1,'new single finger paints as usual');
});
test('a cancelled pinch likewise cannot start a stroke with the surviving finger',()=>{
 const {fire,brush,controls}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,250,250);
 fire('pointercancel',2,250,250);
 fire('pointermove',1,130,100);
 assert.equal(brush.length,0);
 controls.reset();
 fire('pointerdown',3,100,100);
 fire('pointermove',3,110,100);
 assert.equal(brush.length,1);
});

test('Space activates a focused HUD button rather than being swallowed by the canvas keyboard handler',()=>{
 const {controls,handlers}=fixture();
 class Element { constructor(tag){this.tag=tag;} matches(selector){return selector.split(',').includes(this.tag);} closest(selector){return this.matches(selector)?this:null;} }
 globalThis.HTMLElement=Element;
 let prevented=false;
 const press=(code,target)=>{prevented=false;handlers.get('keydown')({code,target,preventDefault(){prevented=true;}});return prevented;};
 assert.equal(press('Space',new Element('button')),false);
 assert.equal(controls.held('Space'),false);
 assert.equal(press('Space',new Element('canvas')),true);
 handlers.get('keyup')({code:'Space'});
 assert.equal(controls.held('Space'),false);
 assert.equal(press('ArrowLeft',new Element('canvas')),true);
 assert.equal(controls.held('ArrowLeft'),true);
});

test('pinch applies the first movement even if the browser delivers only one touch move',()=>{
 const {fire,camera}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,200,100);
 fire('pointermove',2,250,100);
 assert.ok(Math.abs(camera.zoom-200*100/150)<1e-6,'first movement must change zoom');
 fire('pointerup',2,250,100);
 fire('pointerup',1,100,100);
});
test('three-finger transition and delayed lost capture retain the current two-finger baseline',()=>{
 const {fire,camera}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,200,100);
 fire('pointerdown',3,150,200);
 fire('pointerup',3,150,200);
 fire('lostpointercapture',3,150,200);
 fire('pointermove',2,250,100);
 assert.ok(Math.abs(camera.zoom-200*100/150)<1e-6,'first move after returning to two contacts must zoom');
});

const cameraBundle=await rolldown({input:new URL('../web/src/camera.ts',import.meta.url).pathname});
const cameraOutput=await cameraBundle.generate({format:'esm'});
const {Camera}=await import('data:text/javascript;base64,'+Buffer.from(cameraOutput.output[0].code).toString('base64'));

test('consecutive wheel events before the next render preserve the point under the mouse',()=>{
 for(const mode of ['iso','pixel']){
  const {controls,handlers}=fixture(),camera=new Camera();
  camera.mode=mode;camera.x=500;camera.z=500;camera.zoom=200;camera.width=400;camera.height=400;
  const ground=()=>0;
  camera.update(ground);
  const pick=(u,v)=>{
   const o=camera.origin(u,v),d=camera.ray(u,v),t=-o[1]/d[1];
   return {x:o[0]+d[0]*t,z:o[2]+d[2]*t};
  };
  controls.engine.camera=camera;controls.engine.pick=pick;
  const target=pick(.75,.35);
  for(let j=0;j<3;j++)handlers.get('wheel')({deltaY:-120,clientX:300,clientY:140,preventDefault(){}});
  // Flush the next real camera frame; also verify it doesn't change the anchor.
  for(let j=0;j<2;j++){
   const actual=pick(.75,.35);
   assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<1e-6,mode+' zoom must retain ground anchor');
   camera.update(ground);
  }
 }
});

test('free-camera wheel follows a look turn delivered before the next render',()=>{
 const {controls,handlers}=fixture(),camera=new Camera();
 camera.mode='free';camera.eye=[500,150,500];camera.lookYaw=0;camera.lookPitch=0;camera.update(()=>0);
 controls.engine.camera=camera;
 // A browser may deliver a drag and wheel or keyboard event in a single frame.
 camera.lookYaw=Math.PI/2;camera.lookPitch=-.3;
 const d=[Math.cos(.3),-Math.sin(.3),0];
 handlers.get('wheel')({deltaY:-120,clientX:200,clientY:200,preventDefault(){}});
 const distance=(1-Math.exp(-120*.0016))*260;
 for(let i=0;i<3;i++)assert.ok(Math.abs(camera.eye[i]-([500,150,500][i]+d[i]*distance))<1e-8,'wheel axis '+i);
});
test('free-camera keyboard flight follows a look turn delivered before the next render',()=>{
 const {controls}=fixture(),camera=new Camera();
 camera.mode='free';camera.eye=[500,150,500];camera.lookYaw=Math.PI/2;camera.lookPitch=-.3;camera.update(()=>0);
 controls.engine.camera=camera;
 camera.lookYaw=0;camera.lookPitch=.2;
 const before=[...camera.eye];
 controls.keys.add('KeyW');controls.keys.add('KeyD');
 controls.update(.1);
 const step=45*.1/Math.sqrt(2);
 const expected=[before[0]-step,before[1]+Math.sin(.2)*step,before[2]+Math.cos(.2)*step];
 for(let i=0;i<3;i++)assert.ok(Math.abs(camera.eye[i]-expected[i])<1e-8,'flight axis '+i);
});

test('a drag ending before a pointermove event is delivered cannot become a map tap',()=>{
 const {fire,taps}=fixture();
 fire('pointerdown',1,100,100);
 // A busy browser can deliver the release at a new coordinate while
 // omitting the intervening pointermove. Do not select/build at release.
 fire('pointerup',1,200,100);
 assert.equal(taps.length,0);
 fire('pointerdown',2,100,100);
 fire('pointermove',2,102,100);
 fire('pointerup',2,106,100);
 assert.equal(taps.length,0,'total path includes the final segment');
 fire('pointerdown',3,100,100);
 fire('pointerup',3,102,101);
 assert.deepEqual(taps,[[102/400,101/400]],'small tap jitter still selects');
});

test('a captured pointer released just outside the map does not select anything',()=>{
 const {fire,taps}=fixture();
 fire('pointerdown',1,1,100);
 fire('pointerup',1,-1,100);
 fire('pointerdown',2,399,100);
 fire('pointerup',2,401,100);
 assert.deepEqual(taps,[]);
 fire('pointerdown',3,1,100);
 fire('pointerup',3,2,100);
 assert.deepEqual(taps,[[2/400,100/400]]);
});

test('a canvas hidden during held input does not produce invalid camera coordinates or taps',()=>{
 const {fire,handlers,controls,camera,taps}=fixture();
 controls.brush=null;
 fire('pointerdown',1,100,100);
 controls.engine.canvas.clientHeight=0;
 controls.engine.canvas.getBoundingClientRect=()=>({left:0,top:0,width:0,height:0});
 fire('pointermove',1,110,110);
 assert.equal(camera.x,200);assert.equal(camera.z,200);
 fire('pointerup',1,110,110);
 fire('pointerdown',2,0,0);
 fire('pointerup',2,0,0);
 assert.deepEqual(taps,[]);
 const before=camera.zoom;
 handlers.get('wheel')({deltaY:120,clientX:0,clientY:0,preventDefault(){}});
 assert.equal(camera.zoom,before);
});

test('minor jitter on the terrain tool is a single tap, not a brush stroke plus tap',()=>{
 const {fire,brush,taps}=fixture();
 fire('pointerdown',1,100,100);
 fire('pointermove',1,102,101);
 fire('pointerup',1,103,101);
 assert.deepEqual(brush,[],'small jitter cannot paint during a tap');
 assert.deepEqual(taps,[[103/400,101/400]]);
 fire('pointerdown',2,100,100);
 fire('pointermove',2,110,100);
 fire('pointerup',2,110,100);
 assert.deepEqual(brush,[[110/400,100/400]],'ordinary drag still paints');
 assert.equal(taps.length,1);
});

test('captured terrain stroke does not paint outside canvas but resumes inside',()=>{
 const {fire,brush,taps}=fixture();
 fire('pointerdown',1,390,200);
 fire('pointermove',1,405,200);
 fire('pointermove',1,407,200);
 assert.deepEqual(brush,[],'no terrain paint outside canvas');
 fire('pointermove',1,380,200);
 fire('pointerup',1,380,200);
 assert.deepEqual(brush,[[380/400,200/400]]);
 assert.deepEqual(taps,[]);
});

test('coincident pinch contacts do not snap the isometric camera around',()=>{
 const {controls,fire}=fixture(),camera=new Camera();
 camera.mode='iso';camera.x=500;camera.z=500;camera.zoom=200;camera.width=400;camera.height=400;
 const ground=()=>0;camera.update(ground);
 controls.engine.camera=camera;
 const yaw=camera.yaw;
 fire('pointerdown',1,100,100);
 fire('pointerdown',2,100,200);
 fire('pointermove',2,100,100);
 assert.equal(camera.yaw,yaw,'angle at zero separation is undefined');
 // Resume using the new angle as a baseline; crossing the coincident point
 // cannot turn the city by half a revolution.
 fire('pointermove',2,100,90);
 assert.equal(camera.yaw,yaw);
 fire('pointermove',2,110,90);
 assert.ok(Math.abs(camera.yaw-yaw-Math.PI/4)<1e-8,'ordinary twist resumes');
 fire('pointerup',2,110,90);
 fire('pointerup',1,100,100);
});

test('free camera pinch distance is independent of event subdivision and reversible',()=>{
 const run=points=>{
  const {controls,fire}=fixture(), camera=new Camera();
  camera.mode='free';camera.eye=[100,200,100];camera.lookYaw=.3;camera.lookPitch=-.4;
  controls.engine.camera=camera;
  const initial=[...camera.eye];
  fire('pointerdown',1,100,100);fire('pointerdown',2,200,100);
  for(const x of points)fire('pointermove',2,x,100);
  const end=[...camera.eye];
  fire('pointermove',2,200,100);
  assert.ok(Math.hypot(...camera.eye.map((v,i)=>v-initial[i]))<1e-7,'returning to initial separation must return the camera');
  return end;
 };
 const a=run([300]),b=run([225,250,275,300]);
 assert.ok(Math.hypot(...a.map((v,i)=>v-b[i]))<1e-7,'same pinch should move equally at different event rates');
});

test('browser shortcuts and focused text fields do not keep moving the game camera',()=>{
 const {controls,handlers}=fixture();
 class Element {
  constructor(tag){this.tag=tag;}
  matches(selector){return selector.split(',').includes(this.tag);}
  closest(selector){return this.matches(selector)?this:null;}
 }
 globalThis.HTMLElement=Element;
 const canvas=new Element('canvas'),input=new Element('input');
 const press=(code,target=canvas,modifiers={})=>handlers.get('keydown')({code,target,preventDefault(){},...modifiers});
 press('KeyW');
 assert.equal(controls.held('KeyW'),true);
 handlers.get('focusin')?.({target:input});
 assert.equal(controls.held('KeyW'),false,'opening a text input must stop held movement');
 press('KeyW',input);
 assert.equal(controls.held('KeyW'),false);
 press('KeyA',canvas,{ctrlKey:true});
 assert.equal(controls.held('KeyA'),false,'browser select all must not strafe');
 press('KeyS',canvas,{metaKey:true});
 assert.equal(controls.held('KeyS'),false,'browser save must not reverse camera');
 press('ArrowLeft',canvas,{altKey:true});
 assert.equal(controls.held('ArrowLeft'),false,'browser back must not pan');
 press('KeyW');
 press('ControlLeft',canvas,{ctrlKey:true});
 assert.equal(controls.held('KeyW'),false,'starting a shortcut clears held movement');
 press('KeyD');
 assert.equal(controls.held('KeyD'),true,'ordinary movement remains active');
});

test('camera uses a coalesced final pan or pinch movement at pointer release',()=>{
 const {fire,camera,controls,taps}=fixture();controls.brush=null;
 fire('pointerdown',1,100,100);fire('pointermove',1,110,100);fire('pointerup',1,140,100);
 assert.equal(camera.x,180,'final 30px segment pans too');
 assert.deepEqual(taps,[]);
 fire('pointerdown',1,100,100);fire('pointerdown',2,200,100);
 fire('pointermove',2,250,100);fire('pointerup',2,300,100);
 assert.ok(Math.abs(camera.zoom-100)<1e-6,'last pinch segment must zoom before release');
 fire('pointerup',1,100,100);
 assert.deepEqual(taps,[]);
});

test('small tap jitter does not pan or turn the camera and first deliberate drag is complete',()=>{
 const {fire,camera,controls,taps}=fixture();controls.brush=null;
 fire('pointerdown',1,100,100);fire('pointermove',1,102,101);fire('pointerup',1,103,101);
 assert.deepEqual([camera.x,camera.z],[200,200],'a tap must not shift the map underneath the selection');
 assert.equal(taps.length,1);
 fire('pointerdown',2,100,100);fire('pointermove',2,102,100);fire('pointermove',2,106,100);fire('pointerup',2,110,100);
 assert.equal(camera.x,195,'crossing the drag threshold retains the first motion and final release');
 assert.equal(taps.length,1);
 const c=new Camera();c.mode='free';c.lookYaw=.2;c.lookPitch=.1;controls.engine.camera=c;
 fire('pointerdown',3,100,100);fire('pointermove',3,102,101);fire('pointerup',3,103,101);
 assert.deepEqual([c.lookYaw,c.lookPitch],[.2,.1],'small stationary touch must not rotate free camera');
});

test('wheel delta mode uses pixel-equivalent zoom for line and page input',()=>{
 const run=(deltaY,deltaMode)=>{
  const {camera,handlers}=fixture();
  handlers.get('wheel')({deltaY,deltaMode,clientX:200,clientY:200,preventDefault(){}});
  return camera.zoom;
 };
 // DOM_DELTA_LINE is a line scroll, not a one-pixel scroll. A typical
 // mouse detent's three lines should be comparable to a 48px event.
 assert.equal(run(3,1),run(48,0));
 assert.equal(run(-3,1),run(-48,0));
 // One page on a 400px canvas is clamped just like a large pixel event.
 assert.equal(run(1,2),run(400,0));
 assert.equal(run(-1,2),run(-400,0));
});

test('touch pinch and translation keep the ground point under the moving midpoint',()=>{
 for(const mode of ['pixel','iso']){
  const {controls,fire}=fixture(),camera=new Camera();
  camera.mode=mode;camera.x=500;camera.z=500;camera.zoom=200;camera.width=400;camera.height=400;
  const ground=()=>0;camera.update(ground);
  const pick=(u,v)=>{const o=camera.origin(u,v),d=camera.ray(u,v),t=-o[1]/d[1];return{x:o[0]+d[0]*t,z:o[2]+d[2]*t};};
  controls.engine.camera=camera;controls.engine.pick=pick;
  const old=pick(150/400,100/400);
  fire('pointerdown',1,100,100);fire('pointerdown',2,200,100);
  fire('pointermove',2,280,100);camera.update(ground);
  const next=pick(190/400,100/400);
  assert.ok(Math.hypot(next.x-old.x,next.z-old.z)<1e-6,mode+' midpoint should carry the same geographic point');
 }
});

test('2.5D solo drag carries the actual grabbed street or elevated point to the finger, including coalesced release',()=>{
 for(const [pitch,yaw,top,roof,steps] of [[.44,.58,86,0,7],[.44,-1.22,305,18,1],[.85,.8,182,5,4]]){
  const {controls,fire,taps}=fixture(), camera=new Camera();
  const ground=(x,z)=>3+.035*(x-500)-.05*(z-500);
  camera.mode='iso';camera.x=camera.z=500;camera.zoom=200;camera.pitch=pitch;camera.yaw=yaw;
  camera.width=camera.height=400;camera.update(ground);
  Object.assign(controls.engine,{camera,renderer:{size:128,ground}});
  let anchor, picks=0;
  controls.engine.pick=(u,v)=>{
   picks++;const d=camera.ray(u,v),o=camera.eye, t=(ground(o[0],o[2])+roof-o[1])/(d[1]-.035*d[0]+.05*d[2]);
   anchor=o.map((a,i)=>a+t*d[i]);return {x:anchor[0],y:ground(anchor[0],anchor[2]),z:anchor[2]};
  };
  controls.brush=null;
  fire('pointerdown',1,115,top);fire('pointermove',1,116,top+1);
  assert.equal(picks,0,'minor tap jitter does not query terrain');
  for(let i=1;i<steps;i++)fire('pointermove',1,115+108*i/steps,top+50*i/steps);
  fire('pointerup',1,223,top+50);
  assert.equal(picks,1,'all move events share one real surface pick');assert.deepEqual(taps,[]);
  camera.update(ground);
  const d=camera.ray(223/400,(top+50)/400),t=(anchor[1]-camera.eye[1])/d[1];
  assert.ok(Math.hypot(camera.eye[0]+t*d[0]-anchor[0],camera.eye[2]+t*d[2]-anchor[2])<.012,'same grabbed point stays at the release pixel');
 }
});

test('2.5D drag on sky still pans, and a fresh drag never reuses a released surface',()=>{
 const {controls,fire}=fixture(),camera=new Camera(),ground=()=>0;
 camera.mode='iso';camera.x=camera.z=500;camera.zoom=200;camera.width=camera.height=400;camera.update(ground);
 Object.assign(controls.engine,{camera,renderer:{size:128,ground}});
 let picks=0;controls.engine.pick=()=>{picks++;return null;};controls.brush=null;
 for(let i=1;i<=2;i++){const before=camera.x;fire('pointerdown',i,110,150);fire('pointermove',i,136,153);fire('pointerup',i,154,170);assert.notEqual(camera.x,before);}
 assert.equal(picks,2,'no expensive repeat pick on a missed drag; new gesture starts fresh');
});

test('isometric drag rebases after pinch, wheel, camera relocation and edge clamping',()=>{
 const {fire,handlers,controls}=fixture(),c=new Camera(),ground=()=>0;
 c.mode='iso';c.x=c.z=500;c.width=c.height=400;c.zoom=200;c.update(ground);
 Object.assign(controls.engine,{camera:c,renderer:{size:128,ground}});
 const hit=(u,v)=>{c.update(ground);const d=c.ray(u,v),t=-c.eye[1]/d[1];return {x:c.eye[0]+d[0]*t,y:0,z:c.eye[2]+d[2]*t};};
 controls.engine.pick=hit;controls.brush=null;
 const advance=(x,y,nx,ny)=>{const a=hit(x/400,y/400);fire('pointermove',1,nx,ny);const b=hit(nx/400,ny/400);assert.ok(Math.hypot(a.x-b.x,a.z-b.z)<1e-5,'previous pixel, not stale grab');};
 fire('pointerdown',1,100,160);advance(100,160,112,165);
 fire('pointerdown',2,230,220);fire('pointermove',2,255,231);fire('pointerup',2,255,231);
 advance(112,165,132,176);
 handlers.get('wheel')({deltaY:-40,deltaMode:0,clientX:250,clientY:280,preventDefault(){}});
 advance(132,176,138,182);
 c.switchTo('pixel',ground);fire('pointermove',1,149,195);c.switchTo('iso',ground);
 c.x+=40;c.z-=25;advance(149,195,155,199);
 c.yaw=0;c.x=1;
 fire('pointermove',1,290,199);assert.equal(c.x,0);
 fire('pointermove',1,287,199);assert.ok(c.x>0,'reversing from hard edge pans immediately');
 fire('pointerup',1,287,199);
});
