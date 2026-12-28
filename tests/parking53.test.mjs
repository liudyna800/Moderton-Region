import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:parking53',plugins:[{name:'parking53',resolveId:id=>id==='virtual:parking53'?id:null,load:id=>id==='virtual:parking53'?['bake','interior','parking-landscape'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior,paintedBays}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const dirs=[[0,-1],[1,0],[0,1],[-1,0]],rgb=h=>((h&255)<<16)|(h&0xff00)|(h>>16);
function lot(side,entrance){
  return {slot:29,handle:29,kind:29,style:29,x:9,z:12,w:2,d:2,floors:0,side,seed:42,y:3,progress:1,integrity:1,parkingEntrance:entrance,modules:new Uint8Array(0),glass:new Uint8Array(0),scars:new Uint8Array(0)};
}
function triangles(bytes,b){
  const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.length),[dx,dz]=dirs[b.side],cx=(b.x+b.w/2)*12,cz=(b.z+b.d/2)*12,out=[];
  for(let at=0;at<bytes.length;at+=96){
    const p=[];
    for(let k=0;k<3;k++){
      const j=at+k*32,x=dv.getFloat32(j,true)-cx,z=dv.getFloat32(j+8,true)-cz,y=dv.getFloat32(j+4,true)-b.y;
      p.push([-dz*x+dx*z,y,dx*x+dz*z]);
    }
    out.push({p,color:dv.getUint32(at+16,true)&0xffffff});
  } return out;
}
test('all real parking bays and entries have consistent near/far paint across four rotations',()=>{
  let variants=0;
  for(let side=0;side<4;side++)for(const entrance of [-6,0,6]){
    const b=lot(side,entrance),bays=paintedBays(entrance),r=bake({id:1,b,shell:true,rooms:false});
    assert.equal(bays.length,14);assert.deepEqual(bays.map(x=>x.stall),Array.from({length:14},(_,k)=>k));
    assert.ok(bays.filter(x=>x.depth>0).every(x=>Math.abs(x.across-entrance)>=3));
    for(const bytes of [r.near,r.far]){
      const rows=triangles(bytes,b);
      assert.ok(rows.every(t=>t.p.every(p=>p.every(Number.isFinite)&&Math.abs(p[0])<=12.001&&Math.abs(p[2])<=12.001&&p[1]>=0&&p[1]<.09)));
      assert.equal(new Set(rows.map(t=>JSON.stringify(t))).size,rows.length,'no duplicate paint triangles');
      const white=rows.filter(t=>t.color===rgb(0xe6e7dc));
      // Bay separators reach the actual rear and front stall extent,
      // and never draw a line inside the real access gap.
      for(const bay of bays)for(const edge of [bay.across-1.5,bay.across+1.5])assert.ok(white.some(t=>t.p.every(p=>Math.abs(p[0]-edge)<.095)&&t.p.some(p=>Math.abs(Math.abs(p[2])-4.25)<.001)&&t.p.some(p=>Math.sign(p[2])===Math.sign(bay.depth))));
      assert.ok(white.filter(t=>t.p.some(p=>p[2]>4.2&&p[2]<10.1)).every(t=>t.p.every(p=>Math.abs(p[0]-entrance)>=2.91)));
      assert.ok(bytes.length<30000,'single cheap static lot mesh');
    }
    assert.ok(r.near.length>r.far.length);
    const unfinished=bake({id:1,b:{...b,progress:.5},shell:true,rooms:false});
    assert.equal(unfinished.near.length,0);assert.equal(unfinished.far.length,0);
    variants++;
  }
  console.log({variants,baysPerLot:14});
});
test('civilian auto businesses retain traversable interior work spots and clear sign geometry',()=>{
  let spots=0,routes=0;
  for(const kind of [27,28])for(let side=0;side<4;side++){
    const w=kind===27?3:2,d=2,floors=kind===27?2:1,n=w*d*4*floors;
    const b={...lot(side,0),w,d,floors,kind,style:kind,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
    const i=Interior.of(b),[x,z]=i.front(),[dx,dz]=dirs[side],r=bake({id:1,b,shell:true,rooms:false});
    const checkSign=bytes=>{
      const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);let count=0;
      for(let at=0;at<bytes.length;at+=32){
        const px=dv.getFloat32(at,true),py=dv.getFloat32(at+4,true),pz=dv.getFloat32(at+8,true);
        assert.ok([px,py,pz].every(Number.isFinite)&&px>=b.x*12-.01&&px<=(b.x+w)*12+.01&&pz>=b.z*12-.01&&pz<=(b.z+d)*12+.01);
        if((dv.getUint8(at+19)&31)===9&&Math.abs((px-x)*dx+(pz-z)*dz-.325)<.003)count++;
      }
      return count;
    };
    assert.ok(checkSign(r.near)>120);assert.equal(checkSign(r.near),checkSign(r.far));
    assert.notEqual(Interior.step([i],x-dx*.35,z-dz*.35,b.y,()=>b.y),null);
    for(let y=0;y<i.top+1;y++){
      const f=i.floor(y);
      for(const p of f.spots.filter(p=>p.use==='work'&&!p.seated)){
        assert.ok(i.route({cell:i.entry,floor:0},{cell:p.cell,floor:y}).length||p.cell===i.entry&&y===0);
        if(['garage','storage'].includes(f.rooms[f.room[p.cell]]?.kind)){
          assert.notEqual(Interior.step([i],p.x,p.z,p.y,()=>b.y),null,JSON.stringify({kind,side,y,spot:p,room:f.rooms[f.room[p.cell]]}));spots++;
        }routes++;
      }
    }
  }
  assert.ok(spots>20);
  console.log({spots,routes});
});
