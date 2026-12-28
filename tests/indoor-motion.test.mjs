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
