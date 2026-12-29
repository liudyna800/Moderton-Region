import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {rolldown} from 'rolldown';

const bundle=await rolldown({input:new URL('../web/src/street.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {writeStreets}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('all street and neighbor masks retain the exact baseline mesh with fewer terrain samples',()=>{
  const ground=(x,z)=>Math.sin(x*.005)*30+Math.cos(z*.013)*17+(x%13)*.002+(z%7)*.003;
  const hash=createHash('sha256');
  let calls=0;
  for(let a=0;a<16;a++)for(let m=0;m<16;m++)for(const [x,z] of [[0,0],[128,17],[-2,-1]]){
    const cell=(i,j)=>i===x&&j===z?(16|a)<<8:
      (i===x&&j===z-1&&m&1)||(i===x+1&&j===z&&m&2)||(i===x&&j===z+1&&m&4)||(i===x-1&&j===z&&m&8)?16<<8:0;
    const data=writeStreets(cell,(x,z)=>{calls++;return ground(x,z);},x,z,1);
    hash.update(Buffer.from(data.buffer));
  }
  // Recorded from Alpha .86: all 768 meshes, including normals, vertex
  // ordering and non-flat heights, match byte for byte.
  assert.equal(hash.digest('hex'),'25765061d04aabd4cc96873d9de45638d1ed8af7f209ffbfe4d6ab01cee56874');
  assert.equal(calls,44544,'eliminate repeated fan samples (previously 62976)');
});
