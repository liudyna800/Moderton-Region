import { AGENT_WORDS, HEADER } from './protocol';
export const TAU=Math.PI*2;
export function wrapAngle(a:number):number {
  // Preserve the rounding of the old modulo expression, not just its
  // mathematical value. Most character headings are already within one turn.
  if(a>=0&&a<TAU){const sum=a+TAU;return sum>=2*TAU?0:sum-TAU;}
  if(a<0&&a>-TAU){const sum=a+TAU;return sum>=TAU?0:sum;}
  return ((a%TAU)+TAU)%TAU;
}
export const angleDelta=(from:number,to:number):number=>wrapAngle(to-from+Math.PI)-Math.PI;
export function turnToward(from:number,to:number,dt:number,rate=5.8):number {
  const limit=Math.max(0,Math.min(.25,dt))*rate;
  return wrapAngle(from+Math.max(-limit,Math.min(limit,angleDelta(from,to))));
}
const STRIDE_CHILD_RUN=TAU/1.12,STRIDE_CHILD_WALK=TAU/.83,STRIDE_ADULT_RUN=TAU/1.62,STRIDE_ADULT_WALK=TAU/1.18;
export const strideFactor=(child:boolean,run:boolean):number=>child?(run?STRIDE_CHILD_RUN:STRIDE_CHILD_WALK):(run?STRIDE_ADULT_RUN:STRIDE_ADULT_WALK);
export const packGait=(a:number,b:number):number=>Math.round(Math.max(0,Math.min(1,a))*255)+256*Math.round(Math.max(0,Math.min(1,b))*255);
export const unpackGait=(p:number):[number,number]=>[(p&255)/255,(p>>>8&255)/255];

/** Bounded, slot-indexed history. Update only on 10 Hz snapshots, not each
 * render or each vertex; generation and visibility gaps reset the history. */
export class CitizenMotion {
  private ids=new Uint32Array(4096);
  private seen=new Uint32Array(4096);
  private from=new Float32Array(4096);
  private to=new Float32Array(4096);
  private desired=new Float32Array(4096);
  private velocity=new Float32Array(4096);
  private slowBearing=new Float32Array(4096);
  private slowSteps=new Uint8Array(4096);
  private startGait=new Float32Array(4096);
  private endGait=new Float32Array(4096);
  private startPhase=new Float32Array(4096);
  private endPhase=new Float32Array(4096);
  private output=new Float32Array(4096*4);
  private serial=0;
  clear():void{this.ids.fill(0);this.seen.fill(0);this.serial=0;}
  private grow(slot:number):void{
    if(slot<this.ids.length)return;
    const size=Math.min(1<<20,Math.max(slot+1,this.ids.length*2));
    const u=(a:Uint32Array)=>{const n=new Uint32Array(size);n.set(a);return n;};
    const f=(a:Float32Array)=>{const n=new Float32Array(size);n.set(a);return n;};
    this.ids=u(this.ids);this.seen=u(this.seen);this.from=f(this.from);this.to=f(this.to);this.desired=f(this.desired);this.velocity=f(this.velocity);this.slowBearing=f(this.slowBearing);const slow=new Uint8Array(size);slow.set(this.slowSteps);this.slowSteps=slow;this.startGait=f(this.startGait);this.endGait=f(this.endGait);this.startPhase=f(this.startPhase);this.endPhase=f(this.endPhase);
  }
  update(words:Uint32Array,alpha:number):Float32Array{
    const serial=++this.serial,n=words[4]+words[5],total=n+words[6]+words[7],a=Math.max(0,Math.min(1,alpha));
    if(this.output.length<total*4)this.output=new Float32Array(Math.max(total*4,this.output.length*2));
    const floats=new Float32Array(words.buffer,words.byteOffset,words.length);
    for(let k=0;k<n;k++){
      const at=HEADER+k*AGENT_WORDS,id=words[at+4],slot=id&0xfffff,info=words[at+5],rawTarget=(info&255)/256*TAU,anim=info>>>8&15;
      this.grow(slot);
      const same=this.ids[slot]===id&&this.seen[slot]===serial-1;
      const dx=floats[at+2]-floats[at],dz=floats[at+3]-floats[at+1],distance=dx===0&&dz===0?0:Math.hypot(dx,dz);
      const civilian=anim===0||anim===1;
      const moving=civilian&&distance>=.014;
      const bearing=moving?Math.atan2(dx,dz):0;
      // A waiting crowd may receive a sequence of centimetre-scale pushback
      // corrections. Only coherent slow displacement establishes a new
      // facing direction; normal-speed motion still turns immediately.
      const slow=moving&&distance<.035;
      const slowSteps=slow?(same&&this.slowSteps[slot]>0&&Math.abs(angleDelta(this.slowBearing[slot],bearing))<.65?Math.min(3,this.slowSteps[slot]+1):1):0;
      const correcting=same&&slow&&slowSteps<3;
      this.slowBearing[slot]=bearing;this.slowSteps[slot]=slowSteps;
      // When streaming a new or returning actor there is no previous visible
      // turn to preserve. Start aligned to actual motion, not its last step.
      const old=same?this.from[slot]+(this.to[slot]-this.from[slot])*a:moving?bearing:rawTarget;
      const yaw=wrapAngle(old);
      // A heading field is the *last* simulation step. A 100ms snapshot
      // can contain several short avoidance steps, so face their net travel.
      // Very short lateral corrections must not swing the whole body.
      let target=rawTarget;
      if(correcting||same&&distance<.014&&(civilian||anim===2))target=this.to[slot];
      else if(civilian&&distance>=.014){
        const prior=same?this.desired[slot]:bearing;
        const weight=Math.min(.88,.27+distance*5.2);
        target=wrapAngle(prior+angleDelta(prior,bearing)*weight);
      }
      const error=angleDelta(yaw,target);
      let turn=Math.max(-.65,Math.min(.65,error));
      if(same&&civilian&&distance>=.014&&Math.abs(error)>.035){
        // Suppress alternating rapid left/right heading corrections while
        // still permitting a deliberate turn or reversal in a few steps.
        const previous=this.velocity[slot];
        const blended=previous*.30+turn*.70;
        turn=Math.sign(blended)===Math.sign(error)?Math.sign(error)*Math.min(Math.abs(error),Math.abs(blended)):0;
      }
      const end=yaw+turn;
      const down=anim===4||anim===5||anim===12;
      const gaitTarget=down||correcting?0:civilian?Math.min(1,Math.max(0,distance-.009)/.091):Math.min(1,distance/.085);
      const gait0=same?this.startGait[slot]+(this.endGait[slot]-this.startGait[slot])*a:gaitTarget;
      // While making a tight turn, reduce stride reach rather than visibly
      // running sideways. Cadence still advances using actual displacement.
      const gaitGoal=civilian?gaitTarget*(1-.32*Math.min(1,Math.abs(error)/1.6)):gaitTarget;
      const gait1=gait0+Math.max(-.48,Math.min(.55,gaitGoal-gait0));
      // The next snapshot starts at the prior *position endpoint*, not its
      // last rendered alpha. Carry that endpoint's phase too: otherwise
      // dropped or catch-up frames repeatedly lose a fraction of stride.
      const phase=same?wrapAngle(civilian?this.endPhase[slot]:this.startPhase[slot]+(this.endPhase[slot]-this.startPhase[slot])*a):((info>>>12)&4095)/4096*TAU;
      const phaseEnd=phase+Math.min(distance,1.4)*strideFactor(!!(info&0x40000000),anim===2);
      this.ids[slot]=id;this.seen[slot]=serial;this.from[slot]=yaw;this.to[slot]=end;
      this.desired[slot]=target;this.velocity[slot]=turn;
      this.startGait[slot]=gait0;this.endGait[slot]=gait1;this.startPhase[slot]=phase;this.endPhase[slot]=phaseEnd;
      const j=k*4;this.output[j]=yaw;this.output[j+1]=end;this.output[j+2]=packGait(gait0,gait1);this.output[j+3]=phase;
    }
    return this.output.subarray(0,total*4);
  }
}
