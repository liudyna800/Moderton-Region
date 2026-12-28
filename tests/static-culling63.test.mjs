import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:cull',plugins:[{name:'cull',resolveId(id){if(id==='virtual:cull')return id},load(id){if(id==='virtual:cull')return ['static-culling','math','models','street'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}}]});
const {output}=await b.generate({format:'esm'});
const {modelRadius,propSpans,streetSpans,visibleProps,visibleStreets,ortho,perspective,lookTo,mul,broadleaf,broadleafFar,conifer,coniferFar,lamp,trafficSignal,writeStreets}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function planes(vp){return Array.from({length:6},(_,p)=>{const a=p>>1,s=p&1?-1:1;return [vp[3]+s*vp[a],vp[7]+s*vp[4+a],vp[11]+s*vp[8+a],vp[15]+s*vp[12+a]];});}
function mask(runs,n,aligned=1){const out=new Uint8Array(n);let end=0;for(const r of runs){assert.ok(r.at>=end&&r.at%aligned===0&&r.count%aligned===0&&r.at+r.count<=n);out.fill(1,r.at,r.at+r.count);end=r.at+r.count;}assert.ok(runs.length<=8);return out;}
function outside(planes,points){return planes.some(([nx,ny,nz,d])=>points.every(([x,y,z])=>nx*x+ny*y+nz*z+d<0));}
function modelPoints(data,a,at,wind){
 const res=[],yaw=a[at+3],pitch=a[at+7],c=Math.cos(pitch),s=Math.sin(pitch),C=Math.cos(yaw),S=Math.sin(yaw);
 for(let j=0;j<data.length;j+=8){
  let x=data[j]*a[at+4],y=data[j+1]*a[at+5],z=data[j+2]*a[at+6];
  [y,z]=[y*c-z*s,y*s+z*c];[x,z]=[x*C+z*S,-x*S+z*C];
  if(data[j+6]===1)x+=wind*y*.02;
  res.push([a[at]+x,a[at+1]+y,a[at+2]+z]);
 }
 return res;
}
test('real trees, distant trees and street props: omitted instances entirely outside one plane at all tested wind/pitch/yaw',()=>{
 const list=new Float32Array(32*32*12);
 for(let k=0;k<1024;k++){let i=k*12;list.set([(k%32)*12+2,k%5,Math.floor(k/32)*12+2,k%17*.3,.8+k%3*.3,.7+k%5*.15,.9+k%4*.2,(k%7-3)*.06,0,0,0,1],i);}
 const views=[
 mul(perspective(1.05,1.6,.08,7000),lookTo([192,25,172],[0,.03,1])),
 mul(perspective(1.05,1.6,.08,7000),lookTo([160,30,220],[-1,-.16,0.2])),
 mul(ortho(88,65,.1,800),lookTo([70,150,260],[0,-1,0],[0,0,-1]))
 ];
 let before=0,after=0,draws=0;
 for(const variants of [[broadleaf(),broadleafFar()],[conifer(),coniferFar()],[lamp()],[trafficSignal()]]){
  const models=variants.map(v=>new Float32Array(v.data)),radius=Math.max(...models.map(modelRadius)),spans=propSpans(list,radius);
  for(const vp of views){
   const pp=planes(vp),runs=visibleProps(vp,spans,1024),kept=mask(runs,1024);
   before+=1024;after+=kept.reduce((n,v)=>n+v,0);draws+=runs.length;
   for(let i=0;i<1024;i++)if(!kept[i]){
    for(const m of models)for(const wind of [-1,1])assert.ok(outside(pp,modelPoints(m,list,i*12,wind)),'must not discard any potentially visible model vertex');
   }
  }
 }
 console.log({beforeInstances:before,afterInstances:after,draws,saved:1-after/before});assert.ok(after<before*.7);
});
test('actual raised pavement vertices omitted only when triangle is outside view; order preserved',()=>{
 const mesh=writeStreets((x,z)=>x%4===0||z%4===0?3|(31<<8):3,(x,z)=>Math.sin(x*.03)*2+Math.cos(z*.07)*.4,0,0,32),n=mesh.length/6,spans=streetSpans(mesh);
 let before=0,after=0;
 for(const vp of [mul(perspective(1.05,1.6,.08,7000),lookTo([150,24,210],[0,-.2,-1])),mul(ortho(60,40,.1,700),lookTo([130,200,100],[0,-1,0],[0,0,-1]))]){
  const pp=planes(vp),rs=visibleStreets(vp,spans,n),k=mask(rs,n,3);before+=n;after+=k.reduce((a,b)=>a+b,0);
  for(let i=0;i<n;i+=3)if(!k[i])assert.ok(outside(pp,[0,1,2].map(j=>Array.from(mesh.subarray((i+j)*6,(i+j)*6+3)))));
 }
 console.log({streetBefore:before/3,streetAfter:after/3,saved:1-after/before});assert.ok(after<before*.6);
});
