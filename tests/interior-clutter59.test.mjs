import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:clutter59',plugins:[{name:'clutter59',resolveId(id){if(id==='virtual:clutter59')return id;},load(id){if(id==='virtual:clutter59')return ['mesh','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {MeshWriter,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('visual loose interior pieces remain in their room envelope and rest on actual floor',()=>{
 let checked=0;
 for(let seed=1;seed<=4;seed++)for(let side=0;side<4;side++){
   const floors=5,n=16*floors,y=3,b={slot:11,handle:12,kind:34,style:1,x:7,z:7,w:2,d:2,floors,side,seed,progress:1,integrity:.95,y:2,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:true};
   const rotate=(x,z)=>{for(let k=0;k<side;k++)[x,z]=[3-z,x];return z*4+x;};
   // A manually authored room opening, unrelated to any damage-producing event.
   const gone=rotate(0,0),edge=rotate(1,0);
   for(const k of [y-1,y,y+1])b.modules[k*16+gone]=128;
   b.scars[y*16+edge]=3|(1<<(2+side));b.modules[y*16+edge]=1|6;
   const i=Interior.of(b),m=new MeshWriter(),run=m.box.bind(m);
   m.box=(...a)=>{
     const from=m.count;run(...a);if(!m.move||a[1]!==0||a[4]>.65||a[4]<=0)return;
     const c=i.cellAt((a[0]+a[3])/2,(a[2]+a[5])/2);
     if(c<0)return;
     const bytes=m.since(from),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
     let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity,bottom=Infinity;
     for(let k=0;k<bytes.length;k+=32){const x=view.getFloat32(k,true),h=view.getFloat32(k+4,true),z=view.getFloat32(k+8,true);assert.ok([x,h,z].every(Number.isFinite));x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);bottom=Math.min(bottom,h);}
     if(!Number.isFinite(bottom))return;
     const landed=Math.max(0,Math.min(y,Math.round((bottom-b.y)/3)));
     let h0=Infinity,h1=-Infinity;
     for(const x of [x0,(x0+x1)/2,x1])for(const z of [z0,(z0+z1)/2,z1]){
       assert.equal(i.cellAt(x,z),c,'loose piece crosses into adjacent room');
       const h=i.land(c,landed,x,z);h0=Math.min(h0,h);h1=Math.max(h1,h);
     }
     assert.ok(h1-h0<.31,'loose piece crosses a missing room-floor polygon');
     assert.ok(bottom>=h1-.03&&bottom<=h1+.08,'loose piece does not rest on its displayed surface');
     checked++;
   };
   i.write(m,y,y);assert.ok(m.count>0);
 }
 console.log({checkedLoosePieces:checked});assert.ok(checked>=100);
});
