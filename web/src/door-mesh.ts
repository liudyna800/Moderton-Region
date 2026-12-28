import type { Interior, Leaf } from './interior';
import { MeshWriter } from './mesh';

interface Source { interior:Interior; leaves:Leaf[] }
interface Entry { interior:Interior; leaf:Leaf; open:number; at:number; length:number }
export interface DoorPicture {
  bytes:Uint8Array;
  /** True on a layout/visible floor change, false for fixed-size hinge updates. */
  full:boolean;
  ranges:{at:number;length:number}[];
}

/** Stable vertex ranges for the current visible interior doors.
 * A door's exact vertices depend on its immutable interior and hinge angle.
 * Ordinary task props use a separate dynamic stream so stationary doors do
 * not have to be rebuilt when a resident animates a utensil nearby. */
export class DoorMesh {
  private entries:Entry[]=[];
  private bytes:Uint8Array<ArrayBufferLike>=new Uint8Array(0);
  private readonly writer=new MeshWriter();

  clear():void {if(this.entries.length){this.entries=[];this.bytes=new Uint8Array(0);}}

  private rebuild(sources:readonly Source[]):DoorPicture {
    this.entries=[];this.writer.reset();
    for(const {interior,leaves} of sources)for(const leaf of leaves){
      const at=this.writer.count*MeshWriter.STRIDE;
      interior.writeLeaves(this.writer,[leaf]);
      this.entries.push({interior,leaf,open:leaf.open,at,length:this.writer.count*MeshWriter.STRIDE-at});
    }
    this.bytes=this.writer.data().slice();
    return {bytes:this.bytes,full:true,ranges:[]};
  }

  update(sources:readonly Source[]):DoorPicture {
    // The floor window, building snapshot or door order may have changed.
    // Identity is intentionally exact; no approximation of hinge angles.
    let k=0;
    for(const {interior,leaves} of sources)for(const leaf of leaves){
      const e=this.entries[k++];
      if(!e||e.interior!==interior||e.leaf!==leaf)return this.rebuild(sources);
    }
    if(k!==this.entries.length)return this.rebuild(sources);
    const ranges:DoorPicture['ranges']=[];
    for(const e of this.entries)if(e.open!==e.leaf.open){
      this.writer.reset();
      e.interior.writeLeaves(this.writer,[e.leaf]);
      const bytes=this.writer.data();
      if(bytes.length!==e.length)return this.rebuild(sources);
      this.bytes.set(bytes,e.at);e.open=e.leaf.open;
      const last=ranges[ranges.length-1];
      if(last&&last.at+last.length===e.at)last.length+=e.length;
      else ranges.push({at:e.at,length:e.length});
    }
    return {bytes:this.bytes,full:false,ranges};
  }
}
