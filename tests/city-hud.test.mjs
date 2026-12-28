import test from 'node:test';
import assert from 'node:assert/strict';
import {cityMetrics,citizenMetrics,buildingMetrics,cityMarket} from '../web/src/city-hud.ts';
test('city indicators reflect actual people and energy, including over-supply and zero-demand',()=>{
 const c={people:100,adults:70,homeless:10,jobless:14,housing:120,jobs:80,mood:.8,supply:12,demand:10};
 assert.deepEqual(cityMetrics(c).map(x=>x.fraction),[.9,.8,1,.8]);
 assert.equal(cityMetrics({...c,supply:1,demand:0})[2].fraction,1);
 assert.equal(cityMetrics({...c,people:0,adults:0})[0].fraction,1);
});
test('needs remain finite and clamped for broken or outlying stats',()=>{
 assert.deepEqual(citizenMetrics({health:2,energy:-1,hunger:.25,joy:NaN}).map(m=>m.fraction),[1,0,.75,1,0]);
});
test('building metrics show real shifts and construction progress',()=>{
 assert.deepEqual(buildingMetrics({integrity:.75,progress:.5,workers:10,onDuty:3}).map(m=>m.fraction),[.75,.5,.3]);
 assert.equal(buildingMetrics({integrity:1,progress:1,workers:0,onDuty:0}).length,1);
});
test('market displays civilian resource stocks and prices from correct catalogue indices',()=>{
 const rows=cityMarket({stock:[10,20,30,40,50,60],price:[1,2,3,4,5,6],market:500,housing:100,jobs:90});
 assert.deepEqual(rows.slice(3).map(x=>x[1]),['10','1','20','2','30','3','40','4','60','6']);
});
