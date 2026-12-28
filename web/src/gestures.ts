import {hash} from './math';

/** A deterministic small ambient-behaviour schedule. The core's Phone task
 * overrides it; otherwise only suitable civilian rest/walk states can act. */
export enum Gesture { None, Look, Phone, Wave, Nod, Shrug, Scratch, Stretch, Yawn, Cough, Watch, Spit, Shake }
const DURATIONS=[0,2.8,6.5,2.3,1.7,2.2,2.7,3.4,2.5,1.45,2.6,1.65,1.9];
export function gestureSample(seed:number,time:number,options:{walking:boolean;indoors:boolean;child:boolean;busy:boolean;phone:boolean}):{kind:Gesture;amount:number;progress:number}{
  if(options.phone&&!options.busy&&!options.walking)return {kind:Gesture.Phone,amount:1,progress:0};
  if(options.busy)return {kind:Gesture.None,amount:0,progress:0};
  const period=12+(seed%9)*1.3,t=time+(seed%997)*.061,cycle=Math.floor(t/period),phase=t-cycle*period;
  const roll=hash((seed^Math.imul(cycle,0x9e3779b1))>>>0)%18;
  const kind=(roll<4?2:roll<6?1:3+(roll-6)%10) as Gesture;
  if(options.walking&&![Gesture.Look,Gesture.Nod,Gesture.Shake].includes(kind)||kind===Gesture.Spit&&(options.indoors||options.child))return {kind:Gesture.None,amount:0,progress:0};
  const progress=Math.min(1,Math.max(0,phase/DURATIONS[kind]));
  const smooth=(a:number,b:number,x:number)=>{const u=Math.min(1,Math.max(0,(x-a)/(b-a)));return u*u*(3-2*u);};
  const amount=smooth(0,.18,progress)*(1-smooth(.78,1,progress));
  return {kind:amount>0?kind:Gesture.None,amount,progress};
}
/** Mirror the schedule in the GPU; no per-person JS animation or draw calls. */
export const GESTURES_GLSL=`
uint gestureHash(uint x){
 x=((x^(x>>16u))*0x45d9f3bu);x=((x^(x>>16u))*0x45d9f3bu);return x^(x>>16u);
}
const float GESTURE_DURATION[13]=float[13](${DURATIONS.map(n=>n.toFixed(2)).join(',')});
vec3 chooseGesture(uint seed,float time,bool walking,bool indoors,bool child,bool busy,bool phone){
 if(phone&&!busy&&!walking)return vec3(2.,1.,0.);
 if(busy)return vec3(0.);
 float period=12.+float(seed%9u)*1.3,t=time+float(seed%997u)*.061;
 uint cycle=uint(floor(t/period));float phase=t-float(cycle)*period;
 uint roll=gestureHash(seed^(cycle*0x9e3779b1u))%18u;
 int kind=roll<4u?2:roll<6u?1:3+int((roll-6u)%10u);
 if((walking&&kind!=1&&kind!=4&&kind!=12)||(kind==11&&(indoors||child)))return vec3(0.);
 float progress=clamp(phase/GESTURE_DURATION[kind],0.,1.);
 float amount=smoothstep(0.,.18,progress)*(1.-smoothstep(.78,1.,progress));
 return vec3(amount>0.?float(kind):0.,amount,progress);
}
`;
