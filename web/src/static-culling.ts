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

/** Store one expanded bound without constructing temporary coordinate arrays. */
function writeBounds(out:Float32Array,j:number,x0:number,y0:number,z0:number,x1:number,y1:number,z1:number):void {
  out[j]=x0-.05;out[j+1]=y0-.05;out[j+2]=z0-.05;
  out[j+3]=x1+.05;out[j+4]=y1+.05;out[j+5]=z1+.05;
}

/** Keep original instance order and conservatively cover wind bending
 * (at most 2% of scaled height along X), pitch, yaw, all model variants.
 * Rotating decorative parts about the origin also preserves this sphere. */
export function propSpans(data:Float32Array,radius:number):Float32Array {
  const count=data.length/12,out=new Float32Array(Math.ceil(count/PROP_SPAN)*6);
  for(let at=0,j=0;at<count;at+=PROP_SPAN,j+=6){
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    const end=Math.min(count,at+PROP_SPAN)*12;
    for(let k=at*12;k<end;k+=12){
      const x=data[k],y=data[k+1],z=data[k+2];
      const r=radius*Math.max(Math.abs(data[k+4]),Math.abs(data[k+5]),Math.abs(data[k+6]))*1.03;
      x0=Math.min(x0,x-r);y0=Math.min(y0,y-r);z0=Math.min(z0,z-r);
      x1=Math.max(x1,x+r);y1=Math.max(y1,y+r);z1=Math.max(z1,z+r);
    }
    writeBounds(out,j,x0,y0,z0,x1,y1,z1);
  }
  return out;
}

/** Street vertices are world positions and normals, six floats per
 * vertex. Unlike terrain's height shader, their positions do not move. */
export function streetSpans(data:Float32Array):Float32Array {
  const count=data.length/6,out=new Float32Array(Math.ceil(count/STREET_SPAN)*6);
  for(let at=0,j=0;at<count;at+=STREET_SPAN,j+=6){
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    const end=Math.min(count,at+STREET_SPAN)*6;
    for(let k=at*6;k<end;k+=6){
      const x=data[k],y=data[k+1],z=data[k+2];
      x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z);
      x1=Math.max(x1,x);y1=Math.max(y1,y);z1=Math.max(z1,z);
    }
    writeBounds(out,j,x0,y0,z0,x1,y1,z1);
  }
  return out;
}

/** Draw only ranges that can intersect the current frustum. Preserve the
 * exact original order, joining only offscreen gaps to bound draw cost. */
function runs(vp:Mat4,spans:Float32Array,span:number,count:number):DrawRange[] {
  const out:DrawRange[]=[];let last:DrawRange|undefined;
  for(let i=0;i<spans.length;i+=6){
    const x0=spans[i],y0=spans[i+1],z0=spans[i+2],x1=spans[i+3],y1=spans[i+4],z1=spans[i+5];
    if(Number.isFinite(x0)&&Number.isFinite(y0)&&Number.isFinite(z0)&&Number.isFinite(x1)&&Number.isFinite(y1)&&Number.isFinite(z1)&&!visible(vp,x0,y0,z0,x1,y1,z1))continue;
    const at=i/6*span,n=Math.min(span,count-at);
    if(last&&last.at+last.count===at)last.count+=n;
    else out.push(last={at,count:n});
  }
  if(out.length>8){
    // Merging the smallest gaps repeatedly leaves the seven largest ones.
    // On equal gaps the original scan merged the earliest first, so preserve
    // the latest gap first. Keep seven candidates in descending order rather
    // than repeatedly scanning and splicing a potentially huge run array.
    const keep:number[]=[],sizes:number[]=[];
    for(let i=0;i+1<out.length;i++){
      const d=out[i+1].at-out[i].at-out[i].count;
      let j=keep.length;
      while(j>0&&d>=sizes[j-1])j--;
      if(j>=7)continue;
      keep.splice(j,0,i);sizes.splice(j,0,d);
      if(keep.length>7){keep.pop();sizes.pop();}
    }
    keep.sort((a,b)=>a-b);
    let start=out[0].at,write=0;
    for(const i of keep){
      const end=out[i].at+out[i].count;
      out[write++]={at:start,count:end-start};
      start=out[i+1].at;
    }
    const end=out[out.length-1].at+out[out.length-1].count;
    out[write++]={at:start,count:end-start};out.length=write;
  }
  const submitted=out.reduce((n,r)=>n+r.count,0);
  return out.length>1&&submitted>count*.8?[{at:0,count}]:out;
}
export const visibleProps=(vp:Mat4,spans:Float32Array,count:number):DrawRange[]=>runs(vp,spans,PROP_SPAN,count);
export const visibleStreets=(vp:Mat4,spans:Float32Array,count:number):DrawRange[]=>runs(vp,spans,STREET_SPAN,count);
