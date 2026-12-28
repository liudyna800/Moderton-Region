import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
const {output}=await (await rolldown({input:new URL('../web/src/particles.ts',import.meta.url).pathname})).generate({format:'esm'});
const {Particles}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const CAPACITY=16384,FLOATS=12;
function mockGL(){
    return {
        ARRAY_BUFFER:1,DYNAMIC_DRAW:2,FLOAT:3,TRIANGLE_STRIP:4,
        bound:null,uploads:[],draws:[],data:new Float32Array(CAPACITY*FLOATS),
        createBuffer(){return {};},createVertexArray(){return {start:-1};},
        bindVertexArray(vao){this.bound=vao;},bindBuffer(){},enableVertexAttribArray(){},vertexAttribDivisor(){},
        bufferData(_,data){this.data.set(data);},
        vertexAttribPointer(index,size,type,norm,stride,offset){if(index===0)this.bound.start=offset/stride;},
        bufferSubData(target,byteOffset,data,start,length){this.uploads.push([byteOffset,length]);this.data.set(data.subarray(start,start+length),byteOffset/4);},
        drawArraysInstanced(mode,first,verts,count){this.draws.push([this.bound.start,count]);},
    };
}
function emit(p,t,life,i){p.emit(3,t,i,2,3,4,5,6,life,8,9);}
function verify(g,p,now){
    g.draws.length=0;
    const n=p.draw(now);
    assert.equal(n,g.draws.length);
    const active=[],shown=[];
    for(let k=0;k<p.count;k++){
        const start=g.data[k*FLOATS+3],life=g.data[k*FLOATS+7];
        const age=Math.fround(Math.fround(now)-start),t=Math.fround(age/life);
        if(t>=0&&t<1)active.push(k);
    }
    let end=0;
    for(const [start,count] of g.draws){
        assert.ok(start>=end,'physical blend order changed');
        assert.ok(start+count<=p.count);
        end=start+count;
        for(let k=start;k<end;k++){
            const age=Math.fround(Math.fround(now)-g.data[k*FLOATS+3]),t=Math.fround(age/g.data[k*FLOATS+7]);
            if(t>=0&&t<1)shown.push(k);
        }
    }
    assert.deepEqual(shown,active,'culled a potentially visible instance or changed blend order');
    return g.draws.reduce((sum,[,count])=>sum+count,0);
}
test('particle page expiry keeps exact visible slots and draw order while skipping dead bursts',()=>{
    const g=mockGL(),p=new Particles(g);
    // Keep one long-lived smoke in the ring while a heavy short burst expires.
    for(let i=0;i<CAPACITY;i++)emit(p,1,i>=CAPACITY-256?15:0.5,i);
    p.flush();
    assert.equal(verify(g,p,1.1),CAPACITY);
    assert.equal(verify(g,p,2),256);
    assert.equal(g.draws.length,1);
    assert.deepEqual(g.draws[0],[CAPACITY-256,256]);
});
test('scheduled future particles, overwritten slots, quiet resets and float32 time boundaries are safe',()=>{
    const g=mockGL(),p=new Particles(g);
    for(let i=0;i<CAPACITY+700;i++)emit(p,50000,(i%781===0)?18:.7,i);
    p.flush();
    // Force ring wrap before flush; its full upload contains newest slot values.
    for(const now of [50000,50000.695,50000.699,50000.703,50001,50016])verify(g,p,now);
    for(let i=0;i<900;i++)emit(p,50001+(i%3)*.1,i<600?1:3,i);
    p.flush();
    for(const now of [50001.05,50001.2,50002,50003,50005])verify(g,p,now);
    emit(p,50030,1,17);p.flush();
    assert.equal(p.count,1);
    assert.equal(verify(g,p,50030.1),1);
    assert.equal(g.data[0],17);
});
test('separated long-lived ranges preserve physical blend ordering without excessive draw calls',()=>{
    const g=mockGL(),p=new Particles(g);
    for(let i=0;i<CAPACITY;i++)emit(p,1,Math.floor(i/256)%2===0?5:.3,i);
    p.flush();
    // Highly fragmented ranges take the exact existing single-draw path.
    assert.equal(verify(g,p,2),CAPACITY);
    assert.equal(g.draws.length,1);
    assert.equal(verify(g,p,6.1),0);
});
test('new particle stream uploads the exact float payload with unchanged PRNG call count',()=>{
    const g=mockGL(),p=new Particles(g);
    const old=Math.random;let calls=0;Math.random=()=>{calls++;return .123456789;};
    try{p.emit(3,1.01234,2.5,3,4,5,6,7,8,9,10);p.flush();}finally{Math.random=old;}
    assert.deepEqual(Array.from(g.data.slice(0,FLOATS)),Array.from(new Float32Array([2.5,3,4,1.01234,5,6,7,8,9,3,10,.123456789])));
    assert.equal(calls,1);
});
