import { visible, type Mat4 } from './math';
import type { DrawRange } from './render-spans';

/** A conservative radial bound around every actual model vertex. Rotation
 * about the model origin preserves the norm, including pitch/yaw. */
export function modelRadius(data:Float32Array):number {
  let r=0;
  for(let i=0;i<data.length;i+=8)r=Math.max(r,Math.hypot(data[i],data[i+1],data[i+2]));
  return r;
}
const PROP_SPAN=16, STREET_SPAN=768;

function bounds(count:number,span:number,visit:(k:number)=>readonly number[]):Float32Array {
  const out=new Float32Array(Math.ceil(count/span)*6);
  for(let at=0,j=0;at<count;at+=span,j+=6){
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    for(let k=at;k<Math.min(count,at+span);k++){
      const [x,y,z,X,Y,Z]=visit(k);
      x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z);
      x1=Math.max(x1,X);y1=Math.max(y1,Y);z1=Math.max(z1,Z);
    }
    // Covers float32 arithmetic at the world and view transform boundaries.
    out.set([x0-.05,y0-.05,z0-.05,x1+.05,y1+.05,z1+.05],j);
  }
  return out;
}

/** Keep original instance order and conservatively cover wind bending
 * (at most 2% of scaled height along X), pitch, yaw, all model variants.
 * Rotating decorative parts about the origin also preserves this sphere. */
export function propSpans(data:Float32Array,radius:number):Float32Array {
  return bounds(data.length/12,PROP_SPAN,k=>{
    const at=k*12,x=data[at],y=data[at+1],z=data[at+2];
    const r=radius*Math.max(Math.abs(data[at+4]),Math.abs(data[at+5]),Math.abs(data[at+6]))*1.03;
    return [x-r,y-r,z-r,x+r,y+r,z+r];
  });
}

/** Street vertices are world positions and normals, six floats per
 * vertex. Unlike terrain's height shader, their positions do not move. */
export function streetSpans(data:Float32Array):Float32Array {
  return bounds(data.length/6,STREET_SPAN,k=>{
    const i=k*6,x=data[i],y=data[i+1],z=data[i+2];return [x,y,z,x,y,z];
  });
}

/** Draw only ranges that can intersect the current frustum. Preserve the
 * exact original order, joining only offscreen gaps to bound draw cost. */
function runs(vp:Mat4,spans:Float32Array,span:number,count:number):DrawRange[] {
  const out:DrawRange[]=[];let last:DrawRange|undefined;
  for(let i=0;i<spans.length;i+=6){
    const b=spans.subarray(i,i+6);
    if(b.every(Number.isFinite)&&!visible(vp,b[0],b[1],b[2],b[3],b[4],b[5]))continue;
    const at=i/6*span,n=Math.min(span,count-at);
    if(last&&last.at+last.count===at)last.count+=n;
    else out.push(last={at,count:n});
  }
  while(out.length>8){
    let best=0,gap=Infinity;
    for(let i=0;i+1<out.length;i++){
      const d=out[i+1].at-out[i].at-out[i].count;
      if(d<gap){gap=d;best=i;}
    }
    const a=out[best],b=out[best+1];a.count=b.at+b.count-a.at;out.splice(best+1,1);
  }
  const submitted=out.reduce((n,r)=>n+r.count,0);
  return out.length>1&&submitted>count*.8?[{at:0,count}]:out;
}
export const visibleProps=(vp:Mat4,spans:Float32Array,count:number):DrawRange[]=>runs(vp,spans,PROP_SPAN,count);
export const visibleStreets=(vp:Mat4,spans:Float32Array,count:number):DrawRange[]=>runs(vp,spans,STREET_SPAN,count);
