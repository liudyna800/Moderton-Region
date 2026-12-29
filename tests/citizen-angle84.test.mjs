import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const b=await rolldown({input:'virtual:angles',plugins:[{name:'fixture',resolveId:id=>id==='virtual:angles'?id:null,load:id=>id==='virtual:angles'?['citizen-motion','protocol'].map(f=>'export * from '+JSON.stringify(new URL('../web/src/'+f+'.ts',import.meta.url).pathname)).join(';'):null}]});
const {output}=await b.generate({format:'esm'});
const {TAU,wrapAngle,angleDelta,CitizenMotion,HEADER,AGENT_WORDS}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const old=a=>((a%TAU)+TAU)%TAU;
test('heading normalization is bit identical to the old modulo formula, including floating point boundaries',()=>{
 const special=[0,-0,NaN,Infinity,-Infinity,Number.MIN_VALUE,-Number.MIN_VALUE,Number.MAX_VALUE,-Number.MAX_VALUE,TAU,-TAU,2*TAU,-2*TAU];
 for(let k=-6;k<=6;k++)for(let j=-8;j<=8;j++)special.push(TAU*k+j*Number.EPSILON);
 for(const a of special){assert.ok(Object.is(wrapAngle(a),old(a)),String(a));for(const z of special)assert.ok(Object.is(angleDelta(a,z),old(z-a+Math.PI)-Math.PI));}
 let seed=42;
 for(let i=0;i<100000;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const a=(seed/2**32-.5)*TAU*3;seed=(Math.imul(seed,1664525)+1013904223)>>>0;const z=(seed/2**32-.5)*TAU*3;assert.ok(Object.is(wrapAngle(a),old(a)));assert.ok(Object.is(angleDelta(a,z),old(z-a+Math.PI)-Math.PI));}
});
test('ordinary stationary outdoor roster avoids zero-length hypot calls',()=>{
 const n=5400,w=new Uint32Array(HEADER+n*AGENT_WORDS),f=new Float32Array(w.buffer);
 w[4]=n;
 for(let j=0;j<n;j++){const k=HEADER+j*AGENT_WORDS;f[k]=f[k+2]=100+j%80;f[k+1]=f[k+3]=200+j%140;w[k+4]=1048577+j;w[k+5]=(j%4096)<<12|j%256;}
 const m=new CitizenMotion(),orig=Math.hypot;let calls=0;
 Math.hypot=(...a)=>{calls++;return orig(...a)};
 try{for(let i=0;i<3;i++)assert.equal(m.update(w,.4).length,n*4);}
 finally{Math.hypot=orig}
 assert.equal(calls,0);
});
