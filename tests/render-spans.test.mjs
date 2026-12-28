import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { damagedBuilding } from './wreck-perf.fixture.mjs';
const entry = new URL('../web/src/',import.meta.url).pathname;
const all = await rolldown({input:'\0entry',plugins:[{name:'fixture',resolveId(s){if(s==='\0entry')return s;},load(s){if(s==='\0entry')return `export * from "${entry}bake.ts";export * from "${entry}render-spans.ts";export * from "${entry}math.ts";`;}}]});
const result = await all.generate({format:'esm'});
const { bake,meshSpans,visibleSpans,SPAN_VERTICES,lookTo,perspective,mul,ortho,visibleStatic,meshBounds }=await import('data:text/javascript;base64,'+Buffer.from(result.output[0].code).toString('base64'));
const identity = Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);

test('offscreen groups can be omitted; boundary triangles, order and partial final groups are retained',()=>{
  const n=SPAN_VERTICES*5+3, bytes=new Uint8Array(n*32), data=new Float32Array(bytes.buffer);
  for(let k=0;k<n;k++){ const block=Math.floor(k/SPAN_VERTICES);data[k*8]=(block===0||block===2||block===5)?0:4; }
  // A long triangle is relevant even when almost all its vertices are outside.
  data[(SPAN_VERTICES+1)*8]=-4;
  const bounds=meshSpans(bytes);
  assert.deepEqual(visibleSpans(identity,bounds,n),[{at:0,count:SPAN_VERTICES*3},{at:SPAN_VERTICES*5,count:3}]);
  assert.equal(visibleSpans(identity,undefined,n)[0].count,n);
});
function outsideTriangle(vp,data,k){
  for(let p=0;p<6;p++){
    const a=p>>1,s=p&1?-1:1,nx=vp[3]+s*vp[a],ny=vp[7]+s*vp[4+a],nz=vp[11]+s*vp[8+a],d=vp[15]+s*vp[12+a];
    let all=true;
    for(let j=0;j<3;j++){
      const at=(k+j)*8;
      if(nx*data[at]+ny*data[at+1]+nz*data[at+2]+d>=0)all=false;
    }
    if(all)return true;
  }
  return false;
}
test('actual damaged interiors submit fewer triangles without skipping any potentially visible triangle',()=>{
  let before=0,after=0,draws=0,ms=0;
  for(const style of [1,2,5,12]){
    const b=damagedBuilding(style,0,77,style);
    const out=bake({id:1,b,shell:false,rooms:true}),verts=out.wreck.length/32, data=new Float32Array(out.wreck.buffer);
    assert.deepEqual(out.wreckSpans,meshSpans(out.wreck));
    const x=b.x*12, z=b.z*12;
    for(const [eye,dir] of [[[x+8,b.y+2,z+8],[.8,.05,.6]],[[x+13,b.y+5,z-6],[0,.1,1]],[[x+14,b.y+8,z+18],[-1,-.1,0]],[[x+30,b.y+5,z+9],[1,0,0]]]){
      const vp=mul(perspective(Math.PI/3,1.6,.1,300),lookTo(eye,dir));
      const t=performance.now(),runs=visibleSpans(vp,out.wreckSpans,verts);ms+=performance.now()-t;
      before+=verts;after+=runs.reduce((s,r)=>s+r.count,0);draws+=runs.length;
      assert.ok(runs.length<=12);
      let ii=0,last=0;
      for(const r of runs){assert.ok(r.at>=last&&r.at%3===0&&r.count%3===0);last=r.at+r.count;assert.ok(last<=verts);}
      for(let k=0;k<verts;k+=3){
        while(ii<runs.length && runs[ii].at+runs[ii].count<=k)ii++;
        if(ii<runs.length && runs[ii].at<=k)continue;
        assert.ok(outsideTriangle(vp,data,k),'a removed triangle must be fully outside one clip plane');
      }
    }
  }
  console.log({beforeTriangles:before/3,afterTriangles:after/3,savedPercent:(100*(1-after/before)).toFixed(1),draws,views:16,cpuCullMs:ms.toFixed(2)});
  assert.ok(after<before*.75,'must eliminate at least 25% of submitted vertices in fixture views');
});

test('medium, far and shadow views omit offscreen facade ranges at the exact previously selected LOD',()=>{
  let near=0,far=0;
  const ranges=[], meshes=[];
  for(let k=0;k<16;k++){
    const b=damagedBuilding(k%4,0,77,k);
    b.x=2+(k%4)*7;b.z=2+Math.floor(k/4)*7;
    const baked=bake({id:k,b,shell:true,rooms:false});
    const nearCount=baked.near.length/32,farCount=baked.far.length/32;
    const r={nearAt:near,nearCount,farAt:far,farCount,nearClip:baked.nearClip,farClip:baked.farClip};
    assert.deepEqual(r.nearClip,meshBounds(baked.near));assert.deepEqual(r.farClip,meshBounds(baked.far));
    ranges.push(r);meshes.push(baked);near+=nearCount;far+=farCount;
  }
  for(const r of ranges)r.farAt+=near;
  let before=0,after=0,draws=0;
  for(const vp of [
    mul(ortho(270,180,1,1000),lookTo([250,300,290],[-.3,-.8,-.5])),
    mul(ortho(260,180,1,1000),lookTo([80,300,120],[.2,-.9,.15])),
    mul(perspective(Math.PI/3,1.6,.1,1000),lookTo([300,65,300],[-.2,-.15,-1])),
    mul(perspective(Math.PI/3,1.6,.1,1000),lookTo([150,140,60],[.35,-.35,1]))
  ])for(const lod of [false,true]){
    const base=lod?near:0,count=lod?far:near;
    const runs=visibleStatic(vp,ranges,lod,base,count);
    before+=count;after+=runs.reduce((s,r)=>s+r.count,0);draws+=runs.length;
    assert.ok(runs.length<=12);
    for(let i=0;i<16;i++){
      const r=ranges[i], at=lod?r.farAt:r.nearAt, n=lod?r.farCount:r.nearCount;
      if(runs.some(run=>run.at<=at&&at+n<=run.at+run.count))continue;
      const data=new Float32Array(meshes[i][lod?'far':'near'].buffer);
      for(let k=0;k<n;k+=3)assert.ok(outsideTriangle(vp,data,k),'culled facade triangle is outside the view');
    }
  }
  console.log({facadeBeforeTriangles:before/3,facadeAfterTriangles:after/3,savedPercent:(100*(1-after/before)).toFixed(1),views:8,draws});
  assert.ok(after<before*.75);
});
