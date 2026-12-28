import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundler=await rolldown({input:'virtual:residences58',plugins:[{name:'residences58',resolveId:id=>id==='virtual:residences58'?id:null,load:id=>id==='virtual:residences58'?['interior','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundler.generate({format:'esm'});
const {Interior,hash}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
// Include every legacy procedurally varied height as well as every appended
// residential type. All fixtures are intact abstract room plans.
const models=[[0,0,1,1,2],[1,1,2,2,5],[1,1,2,2,6],...Array.from({length:5},(_,n)=>[2,2,2,2,12+n]),
 [30,0,1,1,1],[31,0,1,1,2],[32,0,2,1,2],[33,1,2,2,3],[34,1,2,2,5],[35,1,2,2,9],
 [36,2,2,2,12],[37,1,3,3,5],[38,1,3,2,7],[39,2,2,2,16],[40,2,2,2,18],[41,2,2,2,14]];
const full=Array.from({length:256},(_,v)=>v).find(v=>hash(v)%3!==0);
const notch=Array.from({length:256},(_,v)=>v).find(v=>hash(v)%3===0);
function building([kind,style,w,d,floors],side,seed){
 const nx=w*2,nz=d*2,layer=nx*nz,n=layer*floors,modules=new Uint8Array(n);
 for(let y=0;y<floors;y++)for(let z=0;z<nz;z++)for(let x=0;x<nx;x++)
  modules[y*layer+z*nx+x]=style===1&&floors>2&&hash(seed)%3===0&&x>=nx/2&&z>=nz/2?0:1;
 return {slot:12,handle:12,kind,style,w,d,x:3,z:7,y:2.5,floors,side,seed,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
test('every residential shape variant preserves real routes and floor-by-floor walking',()=>{
 let layouts=0,rooms=0,walked=0;const directions=[[0,-1],[1,0],[0,1],[-1,0]];
 for(const model of models)for(const seed of model[1]===1?[full,notch]:[full])for(let side=0;side<4;side++){
   const b=building(model,side,seed),i=Interior.of(b),label=b.kind+'/'+b.floors+'/'+side+'/'+seed;
   assert.ok(i,label);assert.equal(i.top,b.floors-1,label);
   const entry={cell:i.entry,floor:0},[fx,fz]=i.front(),[dx,dz]=directions[side];
   for(let y=0;y<b.floors;y++){
     const cells=Array.from({length:i.layer},(_,c)=>c).filter(c=>i.present(c,y)&&c!==i.stairs);
     for(const c of cells){assert.ok(i.route(entry,{cell:c,floor:y}).length,label+' room '+y+'/'+c);rooms++;}
     let target=cells[0];for(const c of cells){const [x,z]=i.centre(c),[tx,tz]=i.centre(target);if(Math.hypot(x-fx,z-fz)>Math.hypot(tx-fx,tz-fz))target=c;}
     let x=fx+dx*.8,z=fz+dz*.8,h=b.y;
     for(const [tx,,tz] of [[fx,b.y,fz],...i.route(entry,{cell:target,floor:y})]){
       const n=Math.max(1,Math.ceil(Math.hypot(tx-x,tz-z)/.08)),sx=(tx-x)/n,sz=(tz-z)/n;
       for(let k=0;k<n;k++){const next=Interior.step([i],x+sx,z+sz,h,()=>b.y);assert.notEqual(next,null,label+' physical route floor '+y);x+=sx;z+=sz;h=next;}
     }
     assert.ok(Math.abs(h-b.y-y*3)<.05,label+' actual requested floor');walked++;
   }
   layouts++;
 }
 assert.equal(layouts,108);console.log({layouts,rooms,walked});
});
