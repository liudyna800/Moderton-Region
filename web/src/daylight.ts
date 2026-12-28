import {clamp,lerp,norm,type Vec3} from './math';

/** Continuous atmospheric colour and two distinct celestial positions.
 * At civil twilight the direct illuminant fades to zero before the
 * shadow direction changes. City lamps use the same daylight curve. */
const smooth=(a:number,b:number,x:number):number=>{
  const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);
};
const mix=(a:Vec3,b:Vec3,t:number):Vec3=>[lerp(a[0],b[0],t),lerp(a[1],b[1],t),lerp(a[2],b[2],t)];
export interface Daylight {
  dir:Vec3; solar:Vec3; lunar:Vec3; col:Vec3; solarCol:Vec3; sky:Vec3; ground:Vec3; fog:Vec3; night:number;
}
export function daylight(hour:number):Daylight {
  const a=(hour-6)*Math.PI/12,h=Math.sin(a);
  const solar=norm([Math.cos(a)*.92,h,.29]),lunar:Vec3=[-solar[0],-solar[1],-solar[2]];
  const day=smooth(-.23,.42,h),night=1-smooth(-.10,.16,h);
  const warm=Math.exp(-(((h+.012)/.25)**2));
  const solarCol=mix([2.45,2.25,1.95],[2.2,1.12,.49],warm);
  const solarPower=smooth(0,.28,h);
  const moonPower=smooth(0,.31,-h);
  const moonCol:Vec3=[.16*moonPower,.21*moonPower,.34*moonPower];
  const direct:Vec3=[solarCol[0]*solarPower,solarCol[1]*solarPower,solarCol[2]*solarPower];
  const sky=mix([.045,.07,.14],mix([.52,.72,1.05],[.43,.43,.65],warm),day);
  const horizon=mix([.03,.045,.085],mix([.62,.74,.88],[.97,.52,.29],warm*.88),day);
  return {dir:h>=0?solar:lunar,solar,lunar,col:h>=0?direct:moonCol,solarCol,
    sky,ground:mix([.02,.022,.03],[.26,.24,.2],day),fog:horizon,night};
}
