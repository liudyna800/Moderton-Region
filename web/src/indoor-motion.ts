export type IndoorPoint = [number, number, number];
export interface Journey { phase: number; start: number; end: number; from: number; floor: number }
/** Fraction along a stable door-to-room route. A mid-entry evacuation reverses the same route. */
export function journeyFraction(j: Journey, tick: number): number {
  const t = Math.max(0, Math.min(1,(tick-j.start)/Math.max(1,j.end-j.start)));
  return j.from + ((j.phase === 1 ? 1 : 0)-j.from)*t;
}
// Routes are immutable while a journey is active. Cache arc lengths, not one array per NPC per frame.
const measures=new WeakMap<IndoorPoint[],{ends:Float64Array,total:number}>();
export function sampleRoute(points: IndoorPoint[], fraction: number): { point: IndoorPoint; heading: number } {
  if(points.length<2)return {point:points[0]??[0,0,0],heading:0};
  let m=measures.get(points);
  if(!m){const ends=new Float64Array(points.length);for(let k=1;k<points.length;k++){const a=points[k-1],b=points[k];ends[k]=ends[k-1]+Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]);}m={ends,total:ends[ends.length-1]};measures.set(points,m);}
  const d=Math.max(0,Math.min(1,fraction))*m.total;let lo=1,hi=points.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(m.ends[mid]<d)lo=mid+1;else hi=mid;}
  const a=points[lo-1],b=points[lo],leg=m.ends[lo]-m.ends[lo-1],t=leg?Math.max(0,Math.min(1,(d-m.ends[lo-1])/leg)):0;
  return {point:[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t],heading:Math.atan2(b[0]-a[0],b[2]-a[2])};
}
