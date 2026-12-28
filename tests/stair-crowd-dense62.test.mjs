// Ordinary indoor crowd navigation on an intact multi-storey building.
import assert from 'node:assert/strict';
import test from 'node:test';
import{rolldown}from'rolldown';
const root=new URL('../web/src/',import.meta.url);const bundle=await rolldown({input:'virtual:stair62',plugins:[{name:'stair62',resolveId:id=>id==='virtual:stair62'?id:null,load:id=>id==='virtual:stair62'?['occupants','interior','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const{output}=await bundle.generate({format:'esm'});const{Occupants,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(){const n=4*4*4;return{slot:12,handle:12,kind:1,style:1,x:4,z:6,w:2,d:2,floors:4,side:0,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
test('twelve opposing walkers clear dense multi-floor landing queues',()=>{
 const b=building(),i=Interior.of(b),g=new Occupants(),n=12,a=new Uint32Array(n*9);
 for(let k=0;k<n;k++)a.set([100+k,8,0,13,0,0,0,0,Math.floor(k/3)],k*9);g.sync(b,a,0);
 const spots=[];for(let y=0;y<4;y++){
  const candidates=i.standingSpots(i.landing,y);const layer=[];for(const s of candidates){if(layer.every(q=>Math.hypot(s.x-q.x,s.z-q.z)>.72))layer.push(s);if(layer.length===3)break;}assert.equal(layer.length,3);spots.push(...layer);
 }
 for(let k=0;k<n;k++){const p=g.people.get(100+k),s=spots[k];Object.assign(p,{spot:s,x:s.x,y:s.y,z:s.z,heading:s.heading});}
 for(let k=0;k<n;k++)g.send(g.people.get(100+k),spots[n-1-k],100+k);
 let doneAt=0,min=Infinity,maxStep=0;
 for(let t=1;t<=1800;t++){
  const people=[...g.people.values()],old=people.map(p=>[p.x,p.y,p.z]);g.update(.1,t);
  for(let j=0;j<n;j++){const p=people[j];maxStep=Math.max(maxStep,Math.hypot(p.x-old[j][0],p.y-old[j][1],p.z-old[j][2]));for(let k=0;k<j;k++){const q=people[k];if(Math.abs(p.y-q.y)<1.2)min=Math.min(min,Math.hypot(p.x-q.x,p.z-q.z));}}
  if(t===300){const positions=people.map(p=>[p.x,p.y,p.z]);for(let k=0;k<8;k++)g.update(.1,t);assert.deepEqual(people.map(p=>[p.x,p.y,p.z]),positions);}
  if(people.every(p=>!p.local)){doneAt=t;break;}
 }
 console.log({n,doneAt,min,maxStep});
 assert.ok(doneAt>0,'all twelve actual residents complete opposing stairs routes');assert.ok(min>.48,'maintain physical spacing');assert.ok(maxStep<1,'no multi-metre motion steps');
});
