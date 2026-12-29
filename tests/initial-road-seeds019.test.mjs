// Stable initial city layouts when changing unrelated civilian systems.
// Intentional city-generator revisions must explicitly review/update this
// versioned reference, not silently change seeds through shared RNG calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {Simulation} from '../web/src/sim.ts';

const previous=await readFile(new URL('../assets/engine-BSHb4Btj.wasm',import.meta.url)); // published 0.1.8
const current=await readFile(new URL('../web/wasm/engine.wasm',import.meta.url));
const size=256, chunk=32, per=size/chunk;
const options={size,countries:3,cities:2,people:900};
function roads(sim){
  const result=new Uint8Array(size*size),seen=new Set();
  while(true){
    const data=sim.chunks(64);
    if(!data[0])break;
    let at=1;
    for(let k=0;k<data[0];k++){
      const id=data[at++],cx=id%per*chunk,cz=Math.floor(id/per)*chunk;
      assert.ok(id<per*per&&!seen.has(id),'all streamed chunks occur exactly once');
      seen.add(id);
      for(let z=0;z<chunk;z++)for(let x=0;x<chunk;x++)
        result[(cz+z)*size+cx+x]=+(!!(data[at+z*chunk+x]&0x1000));
      at+=chunk*chunk+(chunk+1)*(chunk+1);
    }
    assert.equal(at,data.length);
  }
  assert.equal(seen.size,per*per);
  return result;
}
const fixtures=[
  [7,2166,544,983],
  [13,2297,573,1208],
  [31,2211,569,1130],
  [42,2267,561,1110],
  [83,2360,581,1159]
];
for(const [seed,count,buildings,vehicles] of fixtures){
  test(`seed ${seed}: civilian initial roads and population retain the 0.1.8 layout`,async()=>{
    const reference=await Simulation.create(previous,{...options,seed});
    const candidate=await Simulation.create(current,{...options,seed});
    const a=roads(reference),b=roads(candidate);
    assert.equal(a.reduce((sum,v)=>sum+v,0),count);
    assert.equal(b.reduce((sum,v)=>sum+v,0),count);
    // Compare bytes without dumping a whole 65K-cell map on failure.
    const mismatch=a.findIndex((v,i)=>v!==b[i]);
    assert.equal(mismatch,-1,`first changed road cell ${mismatch%size},${Math.floor(mismatch/size)}`);
    for(const sim of [reference,candidate]){
      const w=sim.describe(0,0);
      assert.equal(w.tick,4200,'initial fixture must not advance simulation');
      assert.equal(w.population,5400);
      assert.equal(w.cities.length,6);
      assert.equal(w.buildings,buildings);
      assert.equal(w.vehicles,vehicles);
    }
  });
}
