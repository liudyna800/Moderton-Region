// The terrain, buildings, and street passes all use the same chunk order.
// Rows keep a live reference to the chunk: caching visibility must NOT cache
// its mesh, dirty flags, contents, or any dynamic occupants.
import { boxVisibility, type Mat4, type Vec3 } from './math';

interface Bounds { x:number; z:number; lo:number; hi:number }
interface Row<T> { c:T; x0:number; z0:number; s:number; dist:number }
function same(a:Mat4,b:Mat4):boolean {
  for(let i=0;i<16;i++) if(a[i]!==b[i])return false;
  return true;
}

export class ChunkView<T extends Bounds> {
  private source?:T[];
  private rows:Row<T>[]=[];
  private seen:Row<T>[]=[];
  private shadow:Row<T>[]=[];
  private eyeVp=new Float32Array(16);
  private lightVp=new Float32Array(16);
  private eye:Vec3=[0,0,0];
  private pixelDist:number|null=null;
  private width=0;
  private eyeDirty=true;
  private shadowDirty=true;
  // Called when a streamed packet actually changes an AABB extremum.
  invalidate():void {this.eyeDirty=this.shadowDirty=true;}

  select(chunks:T[],s:number,vp:Mat4,eye:Vec3,pixelDist:number|null):Row<T>[]{
    if(chunks!==this.source || s!==this.width){
      this.source=chunks; this.width=s;
      this.rows=chunks.map(c=>({c,x0:c.x*s,z0:c.z*s,s,dist:0}));
      this.invalidate();
    }
    if(!this.eyeDirty && this.pixelDist===pixelDist && same(vp,this.eyeVp)
        && (pixelDist!==null || (eye[0]===this.eye[0] && eye[1]===this.eye[1] && eye[2]===this.eye[2])))return this.seen;
    this.eyeDirty=false; this.eyeVp.set(vp); this.pixelDist=pixelDist;
    [this.eye[0],this.eye[1],this.eye[2]]=eye;
    const test=boxVisibility(vp),out=this.seen;out.length=0;
    for(const row of this.rows){
      const {c,x0,z0}=row;
      row.dist=pixelDist??Math.hypot(Math.max(x0-eye[0],0,eye[0]-x0-s),Math.max(z0-eye[2],0,eye[2]-z0-s),Math.max(0,eye[1]-c.hi)*.8);
      if(test(x0,Math.min(c.lo,0),z0,x0+s,c.hi+45,z0+s))out.push(row);
    }
    return out.sort((a,b)=>a.dist-b.dist);
  }
  // Selection depends on the light matrix, not the eye: reuse it independently.
  // Distances in the shared rows always follow the latest main camera.
  casters(vp:Mat4):Row<T>[]{
    if(!this.shadowDirty && same(vp,this.lightVp))return this.shadow;
    this.shadowDirty=false;this.lightVp.set(vp);
    const test=boxVisibility(vp),out=this.shadow;out.length=0;
    for(const row of this.rows){const {c,x0,z0,s}=row;if(test(x0,c.lo,z0,x0+s,c.hi+45,z0+s))out.push(row);}
    return out;
  }
}
