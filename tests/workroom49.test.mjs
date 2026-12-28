import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:workroom',plugins:[{name:'workroom',resolveId(id){if(id==='virtual:workroom')return id;},load(id){if(id==='virtual:workroom')return ['occupants','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Occupants,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style=5){const w=3,d=2,floors=3,n=w*d*4*floors;return {slot:25,handle:26,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function roster(b,n,act){const a=new Uint32Array(n*9);for(let k=0;k<n;k++)a.set([100+k,act,0,b.slot+1,0,0,0,0,k%b.floors],k*9);return a;}
for(const [style,act] of [[5,2],[12,2],[12,6]])test('ordinary worker/learner cannot select a damaged room: '+style+'/'+act,()=>{
 const b=building(style),layer=b.w*b.d*4;
 b.scars.fill(2,0,layer);b.scars.fill(2,layer,2*layer);
 const i=Interior.of(b),g=new Occupants();
 g.sync(b,roster(b,18,act),0);
 assert.equal(g.people.size,18);
 for(const p of g.people.values()){
  const s=p.spot,c=i.cellAt(s.x,s.z);
  if(c>=0){assert.ok(i.fit(c,s.floor),'occupied damaged room');assert.ok(s.floor===2);}
  else assert.ok(!s.seated,'exterior waiting position cannot use a destroyed chair');
 }
});
test('when every room is unusable old rosters cannot render seated workers, and repaired rooms regain activity',()=>{
 const b=building();b.scars.fill(2);
 const i=Interior.of(b),g=new Occupants();assert.equal(i.activityRoom(123,2,0,0),null);
 const list=roster(b,10,2);
 g.sync(b,list,0);
 // The roster still represents residents physically inside the building.
 // Waiting in an existing walkable room is valid; inventing an exterior
 // position before the real exit would defeat the recovery rule.
 for(const p of g.people.values()){
  assert.equal(p.spot.seated,false);
  const c=i.cellAt(p.spot.x,p.spot.z);
  if(c>=0){assert.ok(i.present(c,p.spot.floor));assert.ok(i.clearStanding(p.spot.x,p.spot.z,p.spot.y));assert.equal(p.spot.use,'stand');}
  else assert.ok(!p.spot.seated);
 }
 const repaired={...b,scars:new Uint8Array(b.scars.length)},j=Interior.of(repaired);
 assert.ok(j.activityRoom(123,2,0,0));
 const again=new Occupants();again.sync(repaired,list,100);
 assert.ok([...again.people.values()].some(p=>p.spot.seated));
 assert.ok([...again.people.values()].every(p=>j.fit(p.spot.cell,p.spot.floor)));
});
