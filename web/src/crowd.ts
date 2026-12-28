import type { Spot } from './interior';

/** Reserve personal space instead of exact floating point coordinates.
 * Each lookup checks at most nine small bins, never the whole crowd. */
export class SpotReservations {
  private readonly cells=new Map<string,Map<number,Spot>>();
  private readonly byId=new Map<number,Spot>();
  private bin(x:number):number{return Math.floor(x/.62);}
  private key(floor:number,x:number,z:number):string{return floor+':'+x+':'+z;}
  clear():void{this.cells.clear();this.byId.clear();}
  release(id:number):void{
    const s=this.byId.get(id);if(!s)return;
    const key=this.key(s.floor,this.bin(s.x),this.bin(s.z)),g=this.cells.get(key);
    g?.delete(id);if(!g?.size)this.cells.delete(key);this.byId.delete(id);
  }
  reserve(id:number,s:Spot):void{
    this.release(id);const key=this.key(s.floor,this.bin(s.x),this.bin(s.z));
    let g=this.cells.get(key);if(!g)this.cells.set(key,g=new Map());g.set(id,s);this.byId.set(id,s);
  }
  free(s:Spot,id:number):boolean{
    const x=this.bin(s.x),z=this.bin(s.z);
    for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++)for(const [other,p] of this.cells.get(this.key(s.floor,x+dx,z+dz))??[]){
      if(other===id)continue;
      const gap=s.seated&&p.seated?.41:.50;
      if((s.x-p.x)**2+(s.z-p.z)**2<gap*gap)return false;
    }
    return true;
  }
}
