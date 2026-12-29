import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:idle83',plugins:[{name:'fixture',resolveId:id=>id==='virtual:idle83'?id:null,load:id=>id==='virtual:idle83'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
test('resting indoor actors skip endpoint trigonometry and preserve original packed bytes',()=>{
 const n=5400, group=new Occupants();
 group.inside={b:{y:0},requiresFit:()=>false};group.refreshChats=()=>{};
 group.words=new Uint32Array(n*7);group.floats=new Float32Array(group.words.buffer);group.motion=new Float32Array(n*4);
 for(let k=0;k<n;k++){
  const x=k%50+1,z=k/50+1,heading=k%628*.01;
  group.people.set(k+1,{x,y:0,z,heading,pose:0,info:k*497,act:[0,1,2,12,13,15,17,19,20,21][k%10],spot:{x,y:0,z,heading,cell:k%10,floor:0,use:k%2?'sit':'stand',seated:!!(k%2)},path:[],journey:{phase:0},route:[],seen:0});
 }
 // Include both signed zeros on a boundary coordinate (rare in real worlds).
 group.people.get(1).x=-0;group.people.get(2).z=0;
 let trig=0,hypot=0;
 const sin=Math.sin,cos=Math.cos,h=Math.hypot;
 const hash=createHash('sha256');
 try{
  Math.sin=(...args)=>{trig++;return sin(...args)};
  Math.cos=(...args)=>{trig++;return cos(...args)};
  Math.hypot=(...args)=>{hypot++;return h(...args)};
  for(let t=0;t<8;t++){
   group.update(.016,t);
   assert.equal(group.count,n);
   hash.update(Buffer.from(group.words.buffer));hash.update(Buffer.from(group.motion.buffer));
  }
 }finally{Math.sin=sin;Math.cos=cos;Math.hypot=h;}
 assert.equal(hash.digest('hex'),'024888ca68d7cb53bbe0bbfa15295a61a85ba189d5c41dcd8e599bc27574aef1');
 assert.equal(trig,32);
 assert.equal(hypot,0);
});
