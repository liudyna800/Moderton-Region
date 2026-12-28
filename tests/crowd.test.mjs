import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const b=await rolldown({input:'virtual:crowd',plugins:[{name:'crowd-test',resolveId(id){if(id==='virtual:crowd')return id;},load(id){if(id==='virtual:crowd')return ['occupants','interior','crowd'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const {Occupants,Interior,SpotReservations}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(style,w,d,floors){const n=w*d*4*floors;return {slot:12,handle:12,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function roster(b,n,act=8){const a=new Uint32Array(n*9);for(let j=0;j<n;j++)a.set([j+100,act,0,b.slot+1,0,0,0,0,j%b.floors],j*9);return a;}
test('a large crowd occupies reachable positions across rooms without overlapping or losing ids',()=>{
 const b=building(1,2,2,4),i=Interior.of(b),g=new Occupants(),n=180,a=roster(b,n);
 g.sync(b,a,0);
 assert.equal(g.people.size,n);assert.equal(g.count,n);
 const people=[...g.people.values()];const rooms=new Set();let min=Infinity;
 for(let k=0;k<people.length;k++){
  const p=people[k],s=p.spot,c=i.cellAt(s.x,s.z);assert.equal(c,s.cell,'not in exterior overflow');
  assert.ok(i.present(c,s.floor));assert.ok(i.route({cell:i.entry,floor:0},s).length);
  if(!s.seated)assert.notEqual(Interior.step([i],s.x,s.z,s.y,()=>b.y),null,'not in furniture');
  rooms.add(s.floor+':'+i.room(c,s.floor).id);
  for(let j=0;j<k;j++){const q=people[j].spot;if(q.floor!==s.floor)continue;const d=Math.hypot(q.x-s.x,q.z-s.z);min=Math.min(min,d);assert.ok(d>=((s.seated&&q.seated)?.409:.499),'overlap '+d);}
 }
 assert.ok(rooms.size>=12);console.log({n,rooms:rooms.size,min});
 // Culling floors reduces GPU instances, not the authoritative roster.
 g.update(0,0,true,[1,1]);assert.ok(g.count>0&&g.count<n);assert.equal(g.people.size,n);
 g.update(0,0,true);assert.equal(g.count,n);
});
test('an overloaded small house does not pile bodies at one centre',()=>{
 const b=building(0,1,1,1),g=new Occupants();g.sync(b,roster(b,36),0);
 const all=[...g.people.values()];assert.equal(all.length,36);
 for(let k=0;k<all.length;k++)for(let j=0;j<k;j++)assert.ok(Math.hypot(all[k].x-all[j].x,all[k].z-all[j].z)>=.409);
});
test('reservation checks neighboring bins and frees the actual departing resident',()=>{
 const r=new SpotReservations(),s={use:'stand',x:.61,z:0,y:0,heading:0,floor:0,cell:0,seated:false};
 r.reserve(1,s);assert.equal(r.free({...s,x:.64},2),false);
 r.release(1);assert.equal(r.free({...s,x:.64},2),true);
});
