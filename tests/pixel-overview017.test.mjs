import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/camera.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {Camera,pixelZoomLimit}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const ground=()=>0;
const projection=(c,x,y,z)=>
  [0,1,2].map(i=>c.vp[i]*x+c.vp[i+4]*y+c.vp[i+8]*z+c.vp[i+12]);
const hit=(c,u,v,y=0)=>{
  const o=c.origin(u,v),d=c.ray(u,v),t=(y-o[1])/d[1];
  assert.ok(t>=0 && t<1000,'ground/roof must be reached in front of ray and within the picking budget');
  return [o[0]+t*d[0],o[2]+t*d[2]];
};
test('wide map pixel zoom can actually show the entire grid in portrait and landscape',()=>{
  for(const [w,h] of [[1000,700],[360,800],[2560,1440]]) {
    const c=new Camera();c.mode='pixel';c.width=w;c.height=h;
    for(const size of [256*12,512*12,1024*12]) {
      c.x=c.z=size/2;c.zoom=pixelZoomLimit ? pixelZoomLimit(size,c.aspect) : Math.max(1200,size*1.1);c.update(ground);
      const [sx,sz]=c.pixelStep;
      assert.ok(sx*w>=size && sz*h>=size,`viewport ${w}×${h}, map ${size}, zoom ${c.zoom}: visible ${sx*w}×${sz*h}`);
      for(const x of [0,size])for(const z of [0,size]) {
        const p=projection(c,x,0,z);
        assert.ok(p.every(q=>Math.abs(q)<=1),`corner clipped ${p} in ${w}×${h} map ${size}`);
      }
    }
  }
});
test('pixel overview picking remains forward from terrain at all screen corners',()=>{
  const c=new Camera();c.mode='pixel';c.x=c.z=4096;c.zoom=9000;c.width=360;c.height=800;c.update(ground);
  for(const u of [0,.1,.5,.9,1])for(const v of [0,.1,.5,.9,1]) {
    const pos=hit(c,u,v,145),base=hit(c,u,v);
    assert.ok(c.origin(u,v)[1]>=145,'ray must start above an ordinary tall roof');
    const [x,z]=pos;
    assert.ok(Math.abs(x-base[0])<1e-9);
    assert.ok(Math.abs(z-base[1])>1);
  }
  const north=hit(c,.5,0),south=hit(c,.5,1);
  assert.ok(Math.abs(north[1]-south[1])>6000);
});
test('large pixel view retains its zoom after a free-camera round trip',()=>{
  const c=new Camera(),limit=pixelZoomLimit ? pixelZoomLimit(12288,.45) : 13516;
  c.width=360;c.height=800;c.mode='pixel';c.zoom=limit/2;c.x=c.z=6100;c.update(ground);
  const oldZoom=c.zoom;
  c.switchTo('free',ground,limit);c.switchTo('pixel',ground,limit);
  assert.ok(Math.abs(c.zoom-oldZoom)<1e-8);
});
test('ordinary close pixel art scales remain at the existing integer pixel sizes and densities',()=>{
  for(const [w,h] of [[1000,700],[360,800],[2560,1440]])for(const zoom of [45,100,200,400,800]) {
    const unit=Math.max(1,Math.round(h/700))*2,scale=h/zoom;
    let best=1e9,expected;
    for(const density of [.25,.5,1,2,4,6])for(let size=unit;size<=(density===6?5:1.5)*unit;size+=Math.max(1,unit/2)){
      const off=Math.abs(Math.log(density*size/scale));
      if(off<best-1e-6){best=off;expected=[density,size];}
    }
    const c=new Camera();c.mode='pixel';c.zoom=zoom;c.width=w;c.height=h;c.x=c.z=400;c.update(ground);
    assert.deepEqual([c.art.density,c.art.size],expected);
    assert.equal(c.far,3000);
  }
});
