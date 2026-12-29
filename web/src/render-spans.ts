import { visible, boxVisibility, type BoxVisibility, type Mat4 } from './math';

/** Contiguous groups of 256 triangles, in original draw order. Each entry
 * has minXYZ,maxXYZ. No geometry changes; bounds cover the actual packed
 * vertices (including shifted furniture and dangling damage). */
export const SPAN_VERTICES = 768;
export function meshSpans(bytes: Uint8Array): Float32Array {
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const n = bytes.byteLength / 32;
  if (n <= SPAN_VERTICES) return new Float32Array(0);
  const spans = new Float32Array(Math.ceil(n / SPAN_VERTICES) * 6);
  for (let at = 0, i = 0; at < n; at += SPAN_VERTICES, i += 6) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const end = Math.min(n, at + SPAN_VERTICES) * 8;
    for (let k = at * 8; k < end; k += 8) {
      const x = data[k], y = data[k+1], z = data[k+2];
      x0 = Math.min(x0,x); y0 = Math.min(y0,y); z0 = Math.min(z0,z);
      x1 = Math.max(x1,x); y1 = Math.max(y1,y); z1 = Math.max(z1,z);
    }
    // A small margin guards against rounding at clip planes. Non-finite
    // bounds fail open, never silently suppress visible geometry.
    spans[i] = x0 - .02; spans[i+1] = y0 - .02; spans[i+2] = z0 - .02;
    spans[i+3] = x1 + .02; spans[i+4] = y1 + .02; spans[i+5] = z1 + .02;
  }
  return spans;
}

export type DrawRange = { at: number; count: number };

/** Merge smallest gaps exactly, keeping later gaps on tie. O(n*limit). */
export function mergeDrawRanges(out:DrawRange[],limit:number):void {
  if(out.length>limit){
    // Merging the smallest gaps repeatedly leaves the largest gaps.
    // On equal gaps the original scan merged the earliest first, so preserve
    // the latest gap first. Keep only the needed candidates in descending order rather
    // than repeatedly scanning and splicing a potentially huge run array.
    const keep:number[]=[],sizes:number[]=[];
    for(let i=0;i+1<out.length;i++){
      const d=out[i+1].at-out[i].at-out[i].count;
      let j=keep.length;
      while(j>0&&d>=sizes[j-1])j--;
      if(j>=limit-1)continue;
      keep.splice(j,0,i);sizes.splice(j,0,d);
      if(keep.length>limit-1){keep.pop();sizes.pop();}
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
}


/** Cull only entirely offscreen groups, keeping original vertex order and
 * bounding extra GL draw overhead. A modest saving is not worth extra draws. */
export function visibleSpans(vp: Mat4, spans: Float32Array | undefined, count: number): DrawRange[] {
  if (!count) return [];
  if (!spans?.length) return [{ at: 0, count }];
  const runs: DrawRange[] = [];
  let last: DrawRange | undefined;
  if(spans.length>=288){
    // Interior meshes may contain hundreds of span bounds; reuse the
    // six double-precision frustum planes for this entire visibility pass.
    const testBox=boxVisibility(vp);
    for(let i=0;i<spans.length;i+=6){
      if(!testBox(spans[i],spans[i+1],spans[i+2],spans[i+3],spans[i+4],spans[i+5]))continue;
      const at=i/6*SPAN_VERTICES,n=Math.min(SPAN_VERTICES,count-at);
      if(last&&last.at+last.count===at)last.count+=n;
      else runs.push(last={at,count:n});
    }
  }else{
    for (let i = 0; i < spans.length; i += 6) {
      if (!visible(vp, spans[i],spans[i+1],spans[i+2],spans[i+3],spans[i+4],spans[i+5])) continue;
      const at = i / 6 * SPAN_VERTICES, n = Math.min(SPAN_VERTICES, count-at);
      if (last && last.at + last.count === at) last.count += n;
      else runs.push(last = {at, count:n});
    }
  }
  // When a highly fragmented mesh would require many draws, join runs
  // across the smallest invisible gaps. Joined groups are still legal.
  mergeDrawRanges(runs,12);
  let submitted = 0;
  for (const r of runs) submitted += r.count;
  return runs.length > 1 && submitted > count * .8 ? [{at:0,count}] : runs;
}


/** Exact combined clip box for a static mesh. The existing coarse bounds
 * remain in use for choosing LOD; this bound is used only to reject geometry. */
export function meshBounds(bytes: Uint8Array): Float32Array | undefined {
  if (!bytes.length) return undefined;
  const a = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let k=0;k<a.length;k+=8){
    const x=a[k],y=a[k+1],z=a[k+2];
    x0=Math.min(x0,x);y0=Math.min(y0,y);z0=Math.min(z0,z);
    x1=Math.max(x1,x);y1=Math.max(y1,y);z1=Math.max(z1,z);
  }
  return new Float32Array([x0-.02,y0-.02,z0-.02,x1+.02,y1+.02,z1+.02]);
}
export interface StaticRange { nearAt:number; nearCount:number; farAt:number; farCount:number; nearClip?:Float32Array; farClip?:Float32Array }
/** Mid/distant and shadow chunks used to submit all buildings even along
 * the edge of the frustum. Preserve exactly the chosen LOD and draw order. */
export function visibleStatic(vp:Mat4, ranges:readonly StaticRange[], far:boolean, at:number, count:number, testBox?:BoxVisibility):DrawRange[]{
  if(ranges.length<=24)return visibleStaticSmall(vp,ranges,far,at,count);
  return visibleStaticLarge(vp,ranges,far,at,count,testBox??boxVisibility(vp));
}

function visibleStaticLarge(vp:Mat4,ranges:readonly StaticRange[],far:boolean,at:number,count:number,testBox:BoxVisibility):DrawRange[]{
  if(!ranges.length)return [{at,count}];
  const runs:DrawRange[]=[];
  let last:DrawRange|undefined, submitted=0;
  for(const r of ranges){
    const n=far?r.farCount:r.nearCount;if(!n)continue;
    const b=far?r.farClip:r.nearClip;
    if(b&&!testBox(b[0],b[1],b[2],b[3],b[4],b[5]))continue;
    const pos=far?r.farAt:r.nearAt;
    submitted+=n;
    if(last&&last.at+last.count===pos)last.count+=n;
    else {
      runs.push(last={at:pos,count:n});
      // The run count can never decrease in this ordered scan. Once the
      // draw-call limit is exceeded, the previous result is the full batch
      // regardless of all remaining bounds.
      if(runs.length>12)return [{at,count}];
    }
  }
  return runs.length>1&&submitted>count*.8 ? [{at,count}] : runs;
}

// For small batches the early-exit test seldom saves substantial work.
// Keep the original tight loop for these common small batches.
function visibleStaticSmall(vp:Mat4, ranges:readonly StaticRange[], far:boolean, at:number, count:number):DrawRange[]{
  if(!ranges.length)return [{at,count}];
  const runs:DrawRange[]=[];
  let last:DrawRange|undefined, submitted=0;
  for(const r of ranges){
    const n=far?r.farCount:r.nearCount;if(!n)continue;
    const b=far?r.farClip:r.nearClip;
    if(b&&!visible(vp,b[0],b[1],b[2],b[3],b[4],b[5]))continue;
    const pos=far?r.farAt:r.nearAt;
    submitted+=n;
    if(last&&last.at+last.count===pos)last.count+=n;
    else runs.push(last={at:pos,count:n});
  }
  return runs.length>12 || runs.length>1&&submitted>count*.8 ? [{at,count}] : runs;
}
