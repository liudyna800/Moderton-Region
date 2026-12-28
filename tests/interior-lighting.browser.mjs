import {rolldown} from 'rolldown';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
// Optional browser dependencies: keep them out of the game's package lock.
// Set MODERTON_BROWSER_MODULES to a directory containing node_modules.
const requireBrowser = createRequire(resolve(process.env.MODERTON_BROWSER_MODULES ?? '.', 'package.json'));
const {default:puppeteer} = await import(pathToFileURL(requireBrowser.resolve('puppeteer-core')).href);
const {default:chromium} = await import(pathToFileURL(requireBrowser.resolve('@sparticuz/chromium')).href);
const path = new URL('../web/src/shaders.ts', import.meta.url).pathname;
const build=await rolldown({input:path});const {output}=await build.generate({format:'esm'});
const {BUILDING_FS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:[...chromium.args,'--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],headless:true});
try{
 const page=await browser.newPage();
 const result=await page.evaluate((after)=>{
  const c=document.createElement('canvas');c.width=c.height=8;const gl=c.getContext('webgl2',{preserveDrawingBuffer:true});
  if(!gl)throw Error('no webgl2');
  const head='#version 300 es\nprecision highp float;precision highp int;precision highp usampler2D;precision highp sampler2DShadow;\n';
  const vs=`out vec3 v_p;out vec3 v_n;out vec3 v_c;out vec2 v_uv;flat out int v_mat;flat out int v_dmg;flat out uint v_slot;flat out uint v_info;flat out int v_turn;
  uniform int damage,material;uniform vec3 normal;void main(){vec2 q=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(q*2.-1.,0.,1.);v_p=vec3(3.+q.x*.1,1.5,3.+q.y*.1);v_n=normal;v_c=vec3(.91,.90,.88);v_uv=vec2(3.)-v_p.xz;v_mat=material;v_dmg=damage;v_slot=0u;v_info=0u;v_turn=0;}`;
  function program(fs){const p=gl.createProgram();for(const [kind,src] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){const s=gl.createShader(kind);gl.shaderSource(s,head+src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));gl.attachShader(p,s);}gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));return p}
  function tex(unit,format,w,pixFormat,pixType,data){gl.activeTexture(gl.TEXTURE0+unit);const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texImage2D(gl.TEXTURE_2D,0,format,w,1,0,pixFormat,pixType,data);return t;}
  const powerTex=tex(0,gl.R8UI,1,gl.RED_INTEGER,gl.UNSIGNED_BYTE,new Uint8Array([1]));
  tex(1,gl.RGBA32UI,1,gl.RGBA_INTEGER,gl.UNSIGNED_INT,new Uint32Array([0,0,65793,1]));
  tex(2,gl.R32UI,2,gl.RED_INTEGER,gl.UNSIGNED_INT,new Uint32Array([0,1]));
  const shadow=tex(3,gl.DEPTH_COMPONENT16,1,gl.DEPTH_COMPONENT,gl.UNSIGNED_SHORT,new Uint16Array([65535]));gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE);
  gl.viewport(0,0,8,8);gl.bindVertexArray(gl.createVertexArray());
  function run(fs){
   const p=program(fs);gl.useProgram(p);let at=n=>gl.getUniformLocation(p,n);
   for(const [n,i] of [['u_flags',0],['u_roomMeta',1],['u_roomBits',2],['u_shadow',3]])gl.uniform1i(at(n),i);
   gl.uniform4i(at('u_open'),-1,-1,-1,-1);gl.uniform3f(at('u_eye'),3.,1.5,0.);
   const values=[];
   for(const night of [0,1])for(const powered of [0,1])for(const [surface,normal] of [['ceiling',[0,-1,0]],['wall',[1,0,0]],['floor',[0,1,0]]])for(const material of [12,14]){
    gl.uniform1f(at('u_night'),night);gl.uniform3fv(at('u_skyCol'),night?[.05,.055,.07]:[.55,.65,.8]);gl.uniform3fv(at('u_groundCol'),night?[.03,.035,.05]:[.32,.30,.25]);gl.uniform3fv(at('u_sunCol'),night?[0,0,0]:[1,.9,.75]);gl.uniform3fv(at('normal'),normal);gl.uniform1i(at('material'),material);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,powerTex);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,gl.RED_INTEGER,gl.UNSIGNED_BYTE,new Uint8Array([powered]));
    const render=damage=>{gl.uniform1i(at('damage'),damage);gl.drawArrays(gl.TRIANGLES,0,3);const out=new Uint8Array(4);gl.readPixels(4,4,1,1,gl.RGBA,gl.UNSIGNED_BYTE,out);if(gl.getError())throw Error('gl error');return [...out];};
    const intact=render(0),damaged=render(72),unlit=render(8);
    values.push({night,powered,surface,material,intact,damaged,unlit,delta:Math.max(...intact.map((x,i)=>Math.abs(x-damaged[i])))});
   }return values;
  }
  return run(after);
 },BUILDING_FS);
 const max=x=>Math.max(...x.map(x=>x.delta));
 if(max(result)!==0)throw Error(JSON.stringify(result));
 const dark=result.filter(x=>x.powered&&x.night).every(x=>x.unlit[0]<x.intact[0]);
 if(!dark)throw Error('unlit incorrectly bright');
 console.log(JSON.stringify({cases:result.length,maxChannelDifference:max(result),poweredNightUnlitStillDarker:dark,dayOffCeiling:result[0]},null,2));
}finally{await browser.close();}
