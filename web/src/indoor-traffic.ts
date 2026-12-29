import type { IndoorPoint } from './indoor-motion';

export interface IndoorBody { x:number; y:number; z:number; }
const BIN=.72, HEIGHT=1.35, BASE=32768;
const bin=(x:number)=>Math.floor(x/BIN);
const level=(y:number)=>Math.floor(y/HEIGHT);
const key=(x:number,z:number)=>z*BASE+x;
type PositionKey={h:number,k:number};

/** Building-local broad phase. Only neighbouring bins are checked during each
 * step; seated and talking residents occupy the same space as walkers. */
export class IndoorTraffic {
  // A separate height index skips unoccupied levels before any planar
  // probes and avoids large three-dimensional numeric keys.
  private floors=new Map<number,Map<number,Set<number>>>();
  private bodies=new Map<number,IndoorBody>();
  private keys=new Map<number,PositionKey>();
  private spare:Set<number>[]=[];
  clear():void{this.floors.clear();this.bodies.clear();this.keys.clear();this.spare.length=0;}
  /** Sync actual positions and roster incrementally. Stationary residents
   * never allocate a new bucket each frame, and a moving body only changes
   * bins when crossing a cell boundary. */
  reset(people:ReadonlyMap<number,IndoorBody>):void{
    for(const id of this.bodies.keys())if(!people.has(id)){
      this.remove(id);this.bodies.delete(id);this.keys.delete(id);
    }
    for(const [id,p] of people)this.put(id,p);
  }
  private remove(id:number):void{
    const k=this.keys.get(id);if(k===undefined)return;
    const floor=this.floors.get(k.h),ids=floor?.get(k.k);if(!ids)return;
    ids.delete(id);if(!ids.size){floor!.delete(k.k);if(!floor!.size)this.floors.delete(k.h);if(this.spare.length<128)this.spare.push(ids);}
  }
  private put(id:number,p:IndoorBody):void{
    const h=level(p.y),k=key(bin(p.x),bin(p.z)),old=this.keys.get(id);
    if(this.bodies.get(id)!==p)this.bodies.set(id,p);
    this.index(id,h,k,old);
  }
  private index(id:number,h:number,k:number,old:PositionKey|undefined):void{
    if(old?.h===h&&old.k===k)return;
    if(old!==undefined)this.remove(id);
    let floor=this.floors.get(h);if(!floor)this.floors.set(h,floor=new Map());
    let ids=floor.get(k);if(!ids)floor.set(k,ids=this.spare.pop()??new Set());
    ids.add(id);this.keys.set(id,{h,k});
  }
  /** Register a newly streamed body only after its initial point is valid. */
  register(id:number,p:IndoorBody):void{this.put(id,p);}
  move(id:number,x:number,y:number,z:number):void{
    const p=this.bodies.get(id);if(!p)return;
    p.x=x;p.y=y;p.z=z;
    const h=level(y),k=key(bin(x),bin(z)),old=this.keys.get(id);
    this.index(id,h,k,old);
  }
  /** Bounded count on one actual floor area, using the same updated body
   * index as motion. No scan of the building's entire resident roster. */
  crowded(id:number,x0:number,z0:number,x1:number,z1:number,y:number,limit:number,active:(id:number)=>boolean):boolean {
    let count=0;
    for(let h=level(y-1.2);h<=level(y+1.2);h++){
      const floor=this.floors.get(h);if(!floor)continue;
      for(let a=bin(x0);a<=bin(x1);a++)for(let b=bin(z0);b<=bin(z1);b++){
        const ids=floor.get(key(a,b));if(!ids)continue;
        for(const other of ids){
          if(other===id)continue;
          const p=this.bodies.get(other)!;
          if(Math.abs(p.y-y)<1.2&&p.x>=x0&&p.x<x1&&p.z>=z0&&p.z<z1&&active(other)&&++count>=limit)return true;
        }
      }
    }
    return false;
  }
  /** Swept personal space, not merely the final point. Existing overlaps from
   * an old save may disperse, but new movement cannot deepen an overlap. */
  blocker(id:number,from:IndoorPoint,to:IndoorPoint,gap=.49):number|undefined{
    const [x,y,z]=from,[tx,ty,tz]=to,dx=tx-x,dz=tz-z,l=dx*dx+dz*dz,r2=gap*gap;
    const minx=bin(Math.min(x,tx)-gap),maxx=bin(Math.max(x,tx)+gap);
    const minz=bin(Math.min(z,tz)-gap),maxz=bin(Math.max(z,tz)+gap);
    const minH=level(Math.min(y,ty)-1.2),maxH=level(Math.max(y,ty)+1.2);
    for(let h=minH;h<=maxH;h++){
      const floor=this.floors.get(h);if(!floor)continue;
      for(let a=minx;a<=maxx;a++)for(let b=minz;b<=maxz;b++){
        const ids=floor.get(key(a,b));if(!ids)continue;
        for(const other of ids){
          if(other===id)continue;const p=this.bodies.get(other)!;
          const ox=x-p.x,oz=z-p.z,ex=tx-p.x,ez=tz-p.z;
          // Limit the planar sweep to the part where human heights overlap.
          // A vertical/diagonal stair step can enter that range after t=0.
          const dy=ty-y;let first=0,last=1;
          if(Math.abs(dy)<1e-9){if(Math.abs(p.y-y)>=1.2)continue;}
          else{
            const t0=(p.y-1.2-y)/dy,t1=(p.y+1.2-y)/dy;
            first=Math.max(0,Math.min(t0,t1));last=Math.min(1,Math.max(t0,t1));
            if(first>=last)continue;
          }
          const t=l>1e-9?Math.max(first,Math.min(last,-(ox*dx+oz*dz)/l)):first;
          const dist=(ox+dx*t)**2+(oz+dz*t)**2,initial=ox*ox+oz*oz,end=ex*ex+ez*ez;
          // Only a genuine overlap at the beginning may use the escape
          // exception. At the height boundary a descending/ascending body
          // otherwise creates a NEW overlap while moving slightly sideways.
          const existing=initial<r2&&Math.abs(y-p.y)<1.2;
          const horizontalEscape=end>initial+1e-7&&t<.03;
          // A stalled pair on stairs may share the same horizontal point.
          // Permit separating their heights without allowing either body
          // to move towards the other or reduce planar separation.
          const verticalEscape=(y-p.y)*dy>=0&&Math.abs(ty-p.y)>Math.abs(y-p.y)+1e-7
            &&ox*dx+oz*dz>=0;
          if(dist<r2-1e-6&&!(existing&&(horizontalEscape||verticalEscape)))return other;
        }
      }
    }
    return undefined;
  }
  free(id:number,from:IndoorPoint,to:IndoorPoint,gap=.49):boolean{return this.blocker(id,from,to,gap)===undefined;}
  at(id:number,x:number,y:number,z:number,gap=.49):boolean{return this.free(id,[x,y,z],[x,y,z],gap);}
}
