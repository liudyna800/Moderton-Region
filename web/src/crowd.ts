import type { Spot } from './interior';

type Bin=Map<number,Spot>;
type Row=Map<number,Bin>;
type Floor=Map<number,Row>;

/** Reserve personal space instead of exact floating point coordinates.
 * Each lookup checks at most nine small bins, never the whole crowd. */
export class SpotReservations {
  // Numeric coordinates avoid constructing compound string keys in every
  // candidate lookup. One row lookup serves all three neighboring X bins.
  private readonly floors=new Map<number,Floor>();
  private readonly byId=new Map<number,Spot>();
  private bin(x:number):number{return Math.floor(x/.62);}
  clear():void{this.floors.clear();this.byId.clear();}
  release(id:number):void{
    const s=this.byId.get(id);if(!s)return;
    const x=this.bin(s.x),z=this.bin(s.z),floor=this.floors.get(s.floor),row=floor?.get(z),bin=row?.get(x);
    bin?.delete(id);
    if(row&&!bin?.size){row.delete(x);if(!row.size){floor!.delete(z);if(!floor!.size)this.floors.delete(s.floor);}}
    this.byId.delete(id);
  }
  reserve(id:number,s:Spot):void{
    this.release(id);
    const x=this.bin(s.x),z=this.bin(s.z);
    let floor=this.floors.get(s.floor);if(!floor)this.floors.set(s.floor,floor=new Map());
    let row=floor.get(z);if(!row)floor.set(z,row=new Map());
    let bin=row.get(x);if(!bin)row.set(x,bin=new Map());bin.set(id,s);this.byId.set(id,s);
  }
  free(s:Spot,id:number):boolean{
    const floor=this.floors.get(s.floor);if(!floor)return true;
    const x=this.bin(s.x),z=this.bin(s.z);
    for(let dz=-1;dz<=1;dz++){
      const row=floor.get(z+dz);if(!row)continue;
      for(let dx=-1;dx<=1;dx++){
        const bin=row.get(x+dx);if(!bin)continue;
        for(const [other,p] of bin){
          if(other===id)continue;
          const gap=s.seated&&p.seated?.41:.50;
          if((s.x-p.x)**2+(s.z-p.z)**2<gap*gap)return false;
        }
      }
    }
    return true;
  }
}
