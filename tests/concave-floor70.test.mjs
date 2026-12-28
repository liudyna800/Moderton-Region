import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:concave',plugins:[{name:'concave',resolveId:id=>id==='virtual:concave'?id:null,load:id=>id==='virtual:concave'?['wreck','mesh'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {brokenSlab,carries,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const cross=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
const contains=(p,a,b,c)=>{const x=cross(a,b,p),y=cross(b,c,p),z=cross(c,a,p);return (x>=-1e-7&&y>=-1e-7&&z>=-1e-7)||(x<=1e-7&&y<=1e-7&&z<=1e-7);};
test('visual irregular floor mesh never fills a gap outside its local polygon',()=>{
 let samples=0,ghost=0,missing=0;
 for(let mask=1;mask<16;mask++)for(const seed of [1,7,23,58,180]){
  const w=4.7,d=4.7,y=3,sides=Array.from({length:4},(_,k)=>!!(mask&(1<<k))),top=[],m=new MeshWriter(),tri=m.tri.bind(m);
  m.tri=(a,b,c,n,...rest)=>{if(n[1]===1&&[a,b,c].every(p=>Math.abs(p[1]-y-.02)<1e-6))top.push([a,b,c].map(p=>[p[0],p[2]]));return tri(a,b,c,n,...rest);};
  brokenSlab(m,0,y,0,w,d,sides,seed,0,0,0);
  assert.ok(top.length);
  for(let x=-w/2+.013;x<w/2;x+=.11)for(let z=-d/2+.017;z<d/2;z+=.11){
   const actual=top.some(t=>contains([x,z],...t)),expected=carries(w,d,sides,seed,x,z);
   ghost+=Number(actual&&!expected);missing+=Number(!actual&&expected);samples++;
  }
 }
 console.log({samples,ghost,missing});assert.equal(ghost,0);assert.equal(missing,0);
});
import {createHash} from 'node:crypto';
test('convex display floor retains its original vertex bytes',()=>{
 const m=new MeshWriter();brokenSlab(m,0,3,0,4.7,4.7,[false,false,false,false],7,0,0,0);
 assert.equal(m.data().byteLength,10752);
 assert.equal(createHash('sha256').update(m.data()).digest('hex'),'0d5a8244e05637f8dd0cc33cf4c88686d3aacfcafef245254e0c003e247e7eda');
});
