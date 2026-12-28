// Snapshot only the unchanged geometry. A parapet triangle has the concrete
// material and lies entirely on the roof and rail-height planes, including
// at least one rail-height vertex. Apply only to the far shell.
export function withoutFarParapets(bytes,b){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),top=b.y+b.floors*3;
 const close=(a,b)=>Math.abs(a-b)<.0001,parts=[];
 for(let i=0;i<bytes.length;i+=96){
   const ys=[0,32,64].map(j=>d.getFloat32(i+j+4,true));
   const rail=[0,32,64].every(j=>(d.getUint8(i+j+19)&31)===4)&&ys.every(y=>close(y,top)||close(y,top+.55))&&ys.some(y=>close(y,top+.55));
   if(!rail)parts.push(bytes.subarray(i,i+96));
 }
 return Buffer.concat(parts);
}
