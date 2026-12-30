import type { Leaf } from './interior';
export type IndoorPoint = [number, number, number];
export interface Journey { phase: number; start: number; end: number; from: number; floor: number }
/** Fraction along a stable door-to-room route. A mid-entry evacuation reverses the same route. */
export function journeyFraction(j: Journey, tick: number): number {
  // The core uses equal start/end timestamps to suspend a departure at
  // its last completed fraction until the building's exit becomes legal.
  // It is not a one-tick transition or a request to restart the route.
  if(j.phase>1&&j.start===j.end)return Math.max(0,Math.min(1,j.from));
  const t = Math.max(0, Math.min(1,(tick-j.start)/Math.max(1,j.end-j.start)));
  return j.from + ((j.phase === 1 ? 1 : 0)-j.from)*t;
}
type DoorLeg = {leaf:Leaf; mode:'before'|'cross'|'after'; heading:number};
const doorLegs=new WeakMap<IndoorPoint[],Map<number,DoorLeg>>();
const leafIndex=new WeakMap<Leaf[],Map<string,Leaf>>();
const key=(x:number,z:number,floor:number)=>Math.round(x*20)+":"+Math.round(z*20)+":"+floor;
const distance=(a:IndoorPoint,b:IndoorPoint):number=>Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]);
/** Insert symmetric wait points on either side of each actual door. Their length
 * is time, not displacement. Reversal uses exactly the same path and pauses. */
export function withDoorStops(points:IndoorPoint[],leaves:Leaf[],base:number):IndoorPoint[] {
  if(points.length<2||!leaves.length)return points;
  const out:IndoorPoint[]=[],marks=new Map<number,DoorLeg>();
  let by=leafIndex.get(leaves);if(!by){by=new Map(leaves.map(l=>[key(l.x,l.z,l.floor),l]));leafIndex.set(leaves,by);}
  const add=(point:IndoorPoint,mark?:DoorLeg)=>{out.push(point);if(mark)marks.set(out.length-1,mark);};
  const toward=(a:IndoorPoint,b:IndoorPoint,dist:number):IndoorPoint=>{
    const t=Math.min(.8,dist/Math.max(.001,distance(a,b)));return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];
  };
  // Route waypoints are cell centres and door midpoints. No search along every
  // frame is necessary; the floor and leaf position identify the door exactly.
  for(let k=0;k<points.length;k++){
    const p=points[k],prev=points[k-1],next=points[k+1];
    const floor=Math.round((p[1]-base)/3);const leaf=prev&&next&&Math.abs(p[1]-base-floor*3)<.14?by.get(key(p[0],p[2],floor)):undefined;
    if(!leaf){add(p);continue;}
    const before=toward(p,prev,.7),after=toward(p,next,.7),heading=Math.atan2(next[0]-prev[0],next[2]-prev[2]);
    add(before);add(before,{leaf,mode:'before',heading});add(p,{leaf,mode:'cross',heading});add(after,{leaf,mode:'cross',heading});add(after,{leaf,mode:'after',heading});
  }
  doorLegs.set(out,marks);return out;
}
/** A new immutable building snapshot may replace leaf objects without
 * changing their geometry. Keep the path and its arc-length timing. */
export function rebindRouteLeaves(points:IndoorPoint[],replacements:ReadonlyMap<Leaf,Leaf>):void {
  for(const mark of doorLegs.get(points)?.values()??[]){
    const leaf=replacements.get(mark.leaf);if(leaf)mark.leaf=leaf;
  }
}
// Routes are immutable while a journey is active. Cache arc lengths, not one array per NPC per frame.
const measures=new WeakMap<IndoorPoint[],{ends:Float64Array,total:number}>();
function measure(points:IndoorPoint[]) {
  let m=measures.get(points);
  if(!m){const ends=new Float64Array(points.length),marks=doorLegs.get(points);for(let k=1;k<points.length;k++){const d=distance(points[k-1],points[k]),hold=marks?.get(k);ends[k]=ends[k-1]+(hold&&hold.mode!=='cross'?1.2:d);}m={ends,total:ends[ends.length-1]||0};measures.set(points,m);}
  return m;
}
export function routeLength(points:IndoorPoint[]):number{return measure(points).total;}
export function sampleRoute(points: IndoorPoint[], fraction: number, reverse=false): { point: IndoorPoint; heading: number; leaf?:Leaf; opening?:number; waiting?:boolean; lateral?:number; doorMode?:'before'|'cross'|'after' } {
  if(points.length<2)return {point:points[0]??[0,0,0],heading:0};
  const m=measure(points), d=Math.max(0,Math.min(1,fraction))*m.total;let lo=1,hi=points.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(m.ends[mid]<d)lo=mid+1;else hi=mid;}
  const a=points[lo-1],b=points[lo],leg=m.ends[lo]-m.ends[lo-1],t=leg?Math.max(0,Math.min(1,(d-m.ends[lo-1])/leg)):0;
  const mark=doorLegs.get(points)?.get(lo),waiting=!!mark&&mark.mode!=='cross';
  const opening=mark?(mark.mode==='cross'||mark.mode===(reverse?'before':'after')?1:reverse?1-t:t):undefined;
  return {point:[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t],heading:(mark?.heading??Math.atan2(b[0]-a[0],b[2]-a[2]))+(reverse?Math.PI:0),leaf:mark?.leaf,doorMode:mark?.mode,opening,waiting,lateral:!mark&&leg>1.1&&Math.abs(a[1]-b[1])<.08?Math.min(1,Math.min(t,1-t)*leg/.75):0};
}
