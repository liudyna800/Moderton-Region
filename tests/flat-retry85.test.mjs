import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:reassignment',plugins:[{name:'fixture',resolveId:id=>id==='virtual:reassignment'?id:null,load:id=>id==='virtual:reassignment'?['interior','occupants'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(side){
 const floors=5,n=16*floors;
 return {slot:12,handle:12,kind:34,style:1,x:4,z:6,w:2,d:2,floors,side,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function roster(flat,floor){return new Uint32Array([101,0,flat,12,0,0,0,0,floor]);}
const point=p=>[p.x,p.y,p.z];
const delta=(a,b)=>Math.hypot(...a.map((v,k)=>v-b[k]));
for(let side=0;side<4;side++)for(const [flat,floor] of [[2,0],[10,2]])test('blocked resident walks to reassigned flat without teleporting, orientation '+side+', floor '+floor,()=>{
 const b=building(side),i=Interior.of(b),g=new Occupants();
 const old=i.flatUnit(1,0),next=i.flatUnit(flat,floor);
 assert.ok(old&&next&&(old[0]!==next[0]||old[1]!==next[1]));
 g.sync(b,roster(1,0),0);const p=g.people.get(101),before=point(p);
 assert.equal(p.spot.floor,0);assert.equal(i.room(p.spot.cell,0).unit,old[1]);
 p.routeBlocked=true;p.blockedRetry=50;
 g.sync(b,roster(flat,floor),1);
 assert.ok(p.local&&p.path.length,'new apartment assignment triggers a walk even when ordinary home activity stays the same');
 assert.equal(p.spot.floor,floor);assert.equal(i.room(p.spot.cell,floor).unit,next[1]);
 assert.ok(delta(before,point(p))<.01);
 let maxStep=0;
 for(let t=2;t<3000&&p.local;t++){
  const from=point(p);
  if(t%15===0){const local=p.local;g.sync(b,roster(flat,floor),t,false);assert.equal(p.local,local,"unchanged assignment must not restart active walk");}
  g.update(.1,t);maxStep=Math.max(maxStep,delta(from,point(p)));
 }
 assert.equal(p.local,undefined);
 assert.ok(maxStep<.4,'max step '+maxStep);
 assert.ok(Math.abs(p.y-(b.y+floor*3))<.1);
 assert.equal(i.room(i.cellAt(p.x,p.z),floor).unit,next[1]);
 console.log({side,floor,maxStep});
});
