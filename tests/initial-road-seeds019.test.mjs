// Stable initial city layouts when changing unrelated civilian systems.
// Intentional city-generator revisions must explicitly review/update this
// versioned reference, not silently change seeds through shared RNG calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {Simulation} from '../web/src/sim.ts';

const previous=await readFile(new URL('../assets/engine-B2A4eS7M.wasm',import.meta.url)); // 0.1.15 industrial layout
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
  [7, 2364, 569, 1224],
  [13, 2279, 557, 1050],
  [31, 2298, 574, 1169],
  [42, 2287, 565, 1134],
  [83, 2410, 588, 1229]
];
for(const [seed,count,buildings,vehicles] of fixtures){
  test(`seed ${seed}: civilian initial roads and population retain the 0.1.15 layout`,async()=>{
    const reference=await Simulation.create(previous,{...options,seed});
    const candidate=await Simulation.create(current,{...options,seed});
    const cities=candidate.describe(0,0).cities.map(id=>[candidate.describe(3,id),candidate.describe(11,id).blocks]);
    let plants=0;
    for (;;) {
      const record=candidate.buildings(1);
      if(!record[0])break;
      if(record[3]!==9)continue;
      const [city,blocks]=cities[record[14]-1];
      const bx=Math.floor((record[5]-city.x/12)/8),bz=Math.floor((record[6]-city.z/12)/8);
      assert.equal(blocks.find(b=>b.bx===bx&&b.bz===bz)?.planned,4,'CHP belongs in an industrial block');
      plants++;
    }
    assert.ok(plants>0);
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
