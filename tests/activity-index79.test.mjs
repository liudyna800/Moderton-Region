import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {rolldown} from 'rolldown';
const path=new URL('../web/src/interior.ts',import.meta.url).pathname;
const bundle=await rolldown({input:path});
const {output}=await bundle.generate({format:'esm'});
const {Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const make=(slot,kind,style,floors,w,d,side)=>{const n=w*d*4*floors;return {slot,handle:slot+1,kind,style,x:6,z:9,w,d,floors,side,seed:43,y:2.43,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)}};
const cases=[make(1,0,0,2,1,1,0),make(2,1,1,12,4,3,1),make(3,6,6,2,6,4,2),make(4,12,12,3,4,4,3)];
const queries=cases.map(b=>Array.from({length:30000},(_,k)=>[k*4163+1,k%24,k%3?0:1+k%23,k%b.floors]));
function check(){const sha=createHash('sha256');for(let j=0;j<cases.length;j++){const i=Interior.of(cases[j]);for(const q of queries[j]){const r=i.activityRoom(...q);sha.update(JSON.stringify(r));}}return sha.digest('hex')}
test('cached destination selection retains original weighted room choice and ordering',()=>{
 const digest=check();console.log({digest});assert.equal(digest,'d6086650f2cfca18f9fb58b5ca5390a9a4a0243f20cdb9095e01362561187b72');
});
test('warm ordinary room selection no longer scans candidate arrays to count rooms',()=>{
 const i=Interior.of(cases[1]);for(let k=0;k<24;k++)i.activityRoom(7,k,0,1);
 const reduce=Array.prototype.reduce;let scans=0;
 Array.prototype.reduce=function(...args){scans++;return reduce.apply(this,args)};
 try{for(let k=0;k<2400;k++)i.activityRoom(k,k%24,0,1);}finally{Array.prototype.reduce=reduce;}
 assert.equal(scans,0);
});
