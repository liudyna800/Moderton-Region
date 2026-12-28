export type IndoorPoint = [number, number, number];
export interface Journey { phase: number; start: number; end: number; from: number; floor: number }
/** Fraction along a stable door-to-room route. A mid-entry evacuation reverses the same route. */
export function journeyFraction(j: Journey, tick: number): number {
  const t = Math.max(0, Math.min(1,(tick-j.start)/Math.max(1,j.end-j.start)));
  return j.from + ((j.phase === 1 ? 1 : 0)-j.from)*t;
}
export function sampleRoute(points: IndoorPoint[], fraction: number): { point: IndoorPoint; heading: number } {
  if (!points.length) return {point:[0,0,0],heading:0};
  const legs=points.slice(1).map((p,k)=>Math.hypot(p[0]-points[k][0],p[1]-points[k][1],p[2]-points[k][2]));
  let left=Math.max(0,Math.min(1,fraction))*legs.reduce((a,b)=>a+b,0);
  for(let k=0;k<legs.length;k++) {
    const d=legs[k]; if(left>d && k+1<legs.length){left-=d;continue;}
    const a=points[k],b=points[k+1],t=d?Math.min(1,left/d):0;
    return {point:[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t],heading:Math.atan2(b[0]-a[0],b[2]-a[2])};
  }
  return {point:points[0],heading:0};
}
