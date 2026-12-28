import type { Building } from './buildings';
import type { MeshWriter } from './mesh';
import { CELL } from './protocol';

const rgb=(hex:number)=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
const concrete=4;
export interface PaintedBay {stall:number; across:number; depth:number}
/** Mirrors traffic.rs bay_layout exactly. The front row omits two spaces
 * for the real road access cell; stall 6..13 are always the rear row. */
export function paintedBays(entrance:number):PaintedBay[]{
  const centres=Array.from({length:8},(_,k)=>k*3-10.5);
  return [...centres.filter(x=>Math.abs(x-entrance)>=3).slice(0,6).map((across,stall)=>({stall,across,depth:7})),
    ...centres.map((across,k)=>({stall:6+k,across,depth:-7}))];
}

/** Paint, not barriers: ordinary vehicles and pedestrians retain their
 * existing navigable surface, including the entire entrance and aisle. */
export function writeParking(m:MeshWriter,b:Building,far:boolean):void{
  const cx=(b.x+b.w/2)*CELL,cz=(b.z+b.d/2)*CELL;
  const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][b.side];
  const entry=b.parkingEntrance??0;
  const at=(a:number,d:number):[number,number]=>[cx-dz*a+dx*d,cz+dx*a+dz*d];
  const paint=(a0:number,d0:number,a1:number,d1:number,height:number,color:number):void=>{
    if(a1<=a0||d1<=d0)return;
    const [x,z]=at(a0,d0),[X,Z]=at(a1,d1),x0=Math.min(x,X),x1=Math.max(x,X),z0=Math.min(z,Z),z1=Math.max(z,Z);
    const y=b.y+height;
    m.quad([x0,y,z1],[x1,y,z1],[x1,y,z0],[x0,y,z0],[0,1,0],rgb(color),concrete,[0,0,x1-x0,z1-z0]);
  };
  paint(-12,-12,12,12,.012,0x424850);
  // Flush contrasting pedestrian edging, with an uninterrupted swept
  // driveway apron. Segments never protrude into the road outside the lot.
  paint(-12,-12,12,-10.6,.046,0x8a9398);
  for(const a of [-12,11.55])paint(a,-10.6,a+.45,10.6,.046,0x8a9398);
  paint(-12,10.6,entry-3,12,.046,0x8a9398);
  paint(entry+3,10.6,12,12,.046,0x8a9398);
  // Narrow asphalt tint distinguishes the manoeuvring aisle and gate from
  // the bays, without imposing a fictitious one-way circulation direction.
  paint(-11.55,-4.1,11.55,4.1,.042,0x505963);
  paint(entry-3,4.1,entry+3,12,.042,0x505963);
  const lines=new Set<string>(), bays=paintedBays(entry);
  const width=far?.16:.12;
  for(const {across,depth} of bays){
    const lo=depth>0?4.25:-10,hi=depth>0?10:-4.25;
    // Only the boundaries of actual indexed bays are painted, once each.
    for(const edge of [across-1.5,across+1.5]){
      const key=depth+':'+edge;if(lines.has(key))continue;lines.add(key);
      paint(Math.max(-12,edge-width/2),lo,Math.min(12,edge+width/2),hi,.083,0xe6e7dc);
    }
    // Small cap between separators at the closed end of each bay.
    const end=depth>0?hi:lo+width;
    paint(across-1.5+width/2,end-width,across+1.5-width/2,end,.083,0xe6e7dc);
    if(!far){
      // Durable yellow marker on the closed end, flush like the road paint.
      paint(across-.42,depth>0?9.58:-9.78,across+.42,depth>0?9.78:-9.58,.082,0xe3b759);
    }
  }
  // Dashed wayfinding at the REAL entrance only; no false parking space
  // and no physical post, speed bump or curb across its six-metre width.
  for(const s of [-1,1])for(let d=4.65;d+1<=10.7;d+=1.6){
    const x=entry+s*2.72;
    paint(x-.075,d,x+.075,d+1.0,.084,0xe9bd4a);
  }
  // A crossing into the lot, painted flat at its mouth. Disjoint rectangles
  // mean no competing coplanar faces and no collision geometry.
  for(let a=entry-2.55;a<entry+2.6;a+=.8)
    paint(a,11.05,a+.43,11.75,.084,0xe6e7dc);
  // Near-only short aisle centre dashes avoid clutter in the far picture.
  if(!far)for(let a=-10;a<10;a+=4){
    paint(a,-.055,a+1.5,.055,.083,0xadb6ba);
  }
}
