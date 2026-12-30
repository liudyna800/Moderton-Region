/* Independent civilian room-capacity regression, real renderer-side
 * Occupants + Interior routing. It is intentionally not a GPU FPS test.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { rolldown } from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:npc-stress',plugins:[{
 name:'civilian-model',resolveId(id){if(id==='virtual:npc-stress')return id},
 load(id){if(id==='virtual:npc-stress')return ['interior','occupants','indoor-motion'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';')}
}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function cottage(side){
 return {slot:14,handle:15,kind:0,style:0,x:3,z:7,w:1,d:1,floors:1,side,seed:889,y:1,
         progress:1,integrity:1,hurt:false,modules:new Uint8Array(4).fill(1),
         glass:new Uint8Array(4),scars:new Uint8Array(4)};
}
function roster(ids){return Uint32Array.from(ids.flatMap(id=>[id,0,0,15,0,0,0,0,0]));}
function gap(g,interior){
 const seen=[...g.people.entries()].filter(([,p])=>!p.unplaced&&!p.noInitialPosition);
 let min=Infinity;
 for(let j=0;j<seen.length;j++){
  const p=seen[j][1];
  if(interior.cellAt(p.x,p.z)<0)continue;
  for(let k=0;k<j;k++){
   const q=seen[k][1];
   if(interior.cellAt(q.x,q.z)<0 || Math.abs(p.y-q.y)>1.2)continue;
   min=Math.min(min,Math.hypot(p.x-q.x,p.z-q.z));
  }
 }
 return min;
}
for(let side=0;side<4;side++)test('overcrowded legitimate roster drains into physical available spaces, orientation '+side,()=>{
 const b=cottage(side),interior=Interior.of(b),g=new Occupants(),ids=Array.from({length:96},(_,k)=>500+k);
 const start=performance.now();g.sync(b,roster(ids),0);
 assert.equal(g.people.size,96,'no silently dropped resident from real roster');
 const waiting=[...g.people].filter(([,p])=>p.unplaced||p.noInitialPosition||interior.cellAt(p.x,p.z)<0).map(([id])=>id);
 assert.ok(waiting.length>=4,'fixture genuinely over capacity');
 const retained=waiting.slice(0,4);
 const before=new Map(retained.map(id=>{const p=g.people.get(id);return [id,[p.x,p.y,p.z,!!(p.unplaced||p.noInitialPosition)]];}));
 g.sync(b,roster(retained),25);
 assert.equal(g.people.size,retained.length);
 // An existing waiting body keeps its coordinate on the roster change.
 // A not-yet-placed roster entity has no visible coordinate to preserve.
 for(const id of retained){
   const p=g.people.get(id),q=before.get(id);
   if(!q[3])assert.deepEqual([p.x,p.y,p.z],q.slice(0,3),'existing standing body jumps on reassignment');
 }
 let settledAt=0,min=Infinity,maxStep=0,pausedDrift=0;
 for(let t=26;t<3600;t++){
  const old=new Map([...g.people].map(([id,p])=>[id,[p.x,p.y,p.z,!!(p.noInitialPosition||p.unplaced)]]));
  g.update(.1,t);
  min=Math.min(min,gap(g,interior));
  for(const [id,p] of g.people){
   const q=old.get(id);
   if(q&&!q[3]&&!p.unplaced&&!p.noInitialPosition) {
      maxStep=Math.max(maxStep,Math.hypot(p.x-q[0],p.y-q[1],p.z-q[2]));
   }
  }
  if(t===48){
   const a=[...g.people.values()].map(p=>[p.x,p.y,p.z]);
   for(let k=0;k<8;k++)g.update(.1,t);
   for(const [j,p] of [...g.people.values()].entries())pausedDrift=Math.max(pausedDrift,Math.hypot(p.x-a[j][0],p.y-a[j][1],p.z-a[j][2]));
  }
  if([...g.people.values()].every(p=>!p.local&&!p.unplaced&&!p.noInitialPosition&&interior.cellAt(p.x,p.z)>=0)){settledAt=t;break;}
 }
 console.log('NPC_QA',JSON.stringify({side,population:ids.length,waiting:waiting.length,released:retained.length,settledAt,min,maxStep,pausedDrift,wallMs:performance.now()-start}));
 assert.ok(settledAt,'all four previously blocked residents must recover when rooms empty');
 assert.ok(min===Infinity||min>=.489,'placed civilian bodies cross');
 assert.ok(maxStep<1.1,'position jumps without physical walking');
 assert.equal(pausedDrift,0,'repeat frame at same simulation tick drifts');
});
