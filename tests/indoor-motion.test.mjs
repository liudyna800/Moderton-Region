import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleRoute,journeyFraction} from '../web/src/indoor-motion.ts';
test('entry follows the door, corridor, stair landing and room, not a straight teleport',()=>{
 const route=[[0,0,0],[0,0,3],[0,3,3],[4,3,3]];
 assert.deepEqual(sampleRoute(route,0).point,[0,0,0]);
 assert.deepEqual(sampleRoute(route,0.3).point,[0,0,3]);
 assert.deepEqual(sampleRoute(route,0.45).point,[0,1.5,3]);
 assert.deepEqual(sampleRoute(route,1).point,[4,3,3]);
});
test('interrupted entry reverses at the exact same point with no jump',()=>{
 const route=[[0,0,0],[0,0,3],[0,3,3],[4,3,3]], entry={phase:1,start:0,end:100,from:0,floor:1};
 const f=journeyFraction(entry,55),exit={phase:3,start:55,end:110,from:f,floor:1};
 assert.deepEqual(sampleRoute(route,f).point,sampleRoute(route,journeyFraction(exit,55)).point);
 assert.deepEqual(sampleRoute(route,journeyFraction(exit,110)).point,[0,0,0]);
});

test('a closed leaf has an explicit pause before crossing in both directions',async()=>{
 const {withDoorStops}=await import('../web/src/indoor-motion.ts');
 const leaf={x:0,z:2,floor:0,open:0};
 const route=withDoorStops([[0,0,0],[0,0,2],[0,0,4]],[leaf],0);
 for(const reverse of [false,true]){
  let sawWait=false,sawPass=false;
  for(let k=0;k<=1000;k++){
   const f=reverse?1-k/1000:k/1000,s=sampleRoute(route,f,reverse);
   if(s.waiting&&s.leaf===leaf&&s.opening<.99){assert.ok(reverse?s.point[2]>2:s.point[2]<2);sawWait=true;}
   if(Math.abs(s.point[2]-2)<.08){assert.equal(s.opening,1);assert.ok(sawWait);sawPass=true;}
  }
  assert.ok(sawWait&&sawPass);
 }
});
