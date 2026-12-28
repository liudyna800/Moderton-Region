import type { Building } from './buildings';

/** Compare only inputs of the geometry builder, not its transient GPU/queue state.
 *  Deliberately exact: a one-byte change in a damaged room must never be hidden. */
const bytes = (a?: Uint8Array, b?: Uint8Array): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v,k) => v === b[k]));

export function sameBuildingPicture(a: Building, b: Building): boolean {
  return a.slot === b.slot && a.handle === b.handle && a.kind === b.kind && a.style === b.style &&
    a.x === b.x && a.z === b.z && a.w === b.w && a.d === b.d && a.floors === b.floors &&
    (a.catalogueFloors??a.floors)===(b.catalogueFloors??b.floors) &&
    a.side === b.side && a.seed === b.seed && a.y === b.y && a.progress === b.progress &&
    a.integrity === b.integrity && a.level === b.level && a.cleared === b.cleared &&
    a.tidy === b.tidy && a.parkingEntrance === b.parkingEntrance &&
    bytes(a.modules,b.modules) && bytes(a.glass,b.glass) && bytes(a.scars,b.scars) && bytes(a.works,b.works);
}

/** A worker result must never reintroduce modules that disappeared after its order. */
export function sameBuildingTopology(a:Building,b:Building):boolean {
 return a.handle===b.handle && a.kind===b.kind && a.style===b.style &&
  a.x===b.x && a.z===b.z && a.w===b.w && a.d===b.d && a.floors===b.floors &&
  (a.catalogueFloors??a.floors)===(b.catalogueFloors??b.floors) &&
  a.y===b.y && a.side===b.side && a.seed===b.seed &&
  // The parking entrance offset determines the painted stalls and apron.
  (a.style!==29 || (a.parkingEntrance??0)===(b.parkingEntrance??0)) &&
  (a.progress>=1)===(b.progress>=1) &&
  Math.ceil(a.progress*a.floors)===Math.ceil(b.progress*b.floors) &&
  a.modules.length===b.modules.length &&
  // Opening widths and wall/partition/floor shape flags are geometry too.
  // Wear, dirt, and ordinary glass changes may still be coalesced.
  a.modules.every((v,k)=>(v&249)===(b.modules[k]&249)) &&
  a.scars.length===b.scars.length &&
  a.scars.every((v,k)=>(v&252)===(b.scars[k]&252));
}

export interface MeshRange { slot:number; nearCount:number; farCount:number; }
export interface MeshEntry { slot:number; mesh:NonNullable<Building['mesh']>; }
/** Existing packed buffers stay valid only when all vertex ranges retain their offsets. */
export function sameMeshLayout(ranges:readonly MeshRange[], list:readonly MeshEntry[], stride:number):boolean {
  return ranges.length===list.length && ranges.every((r,k)=>{
    const b=list[k];
    return r.slot===b.slot && r.nearCount*stride===b.mesh.near.byteLength && r.farCount*stride===b.mesh.far.byteLength;
  });
}
