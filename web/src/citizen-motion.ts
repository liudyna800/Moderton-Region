import { AGENT_WORDS, HEADER } from './protocol';
export const TAU=Math.PI*2;
export const angleDelta=(from:number,to:number):number=>((to-from+Math.PI)%TAU+TAU)%TAU-Math.PI;
export const wrapAngle=(a:number):number=>((a%TAU)+TAU)%TAU;
export function turnToward(from:number,to:number,dt:number,rate=5.8):number {
  const limit=Math.max(0,Math.min(.25,dt))*rate;
  return wrapAngle(from+Math.max(-limit,Math.min(limit,angleDelta(from,to))));
}
export const strideFactor=(child:boolean,run:boolean):number=>TAU/(child?(run?1.12:.83):(run?1.62:1.18));
export const packGait=(a:number,b:number):number=>Math.round(Math.max(0,Math.min(1,a))*255)+256*Math.round(Math.max(0,Math.min(1,b))*255);
export const unpackGait=(p:number):[number,number]=>[(p&255)/255,(p>>>8&255)/255];

/** Bounded, slot-indexed history. Update only on 10 Hz snapshots, not each
 * render or each vertex; generation and visibility gaps reset the history. */
export class CitizenMotion {
  private ids=new Uint32Array(4096);
  private seen=new Uint32Array(4096);
  private from=new Float32Array(4096);
  private to=new Float32Array(4096);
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
    this.ids=u(this.ids);this.seen=u(this.seen);this.from=f(this.from);this.to=f(this.to);this.startGait=f(this.startGait);this.endGait=f(this.endGait);this.startPhase=f(this.startPhase);this.endPhase=f(this.endPhase);
  }
  update(words:Uint32Array,alpha:number):Float32Array{
    const serial=++this.serial,n=words[4]+words[5],total=n+words[6]+words[7],a=Math.max(0,Math.min(1,alpha));
    if(this.output.length<total*4)this.output=new Float32Array(Math.max(total*4,this.output.length*2));
    const floats=new Float32Array(words.buffer,words.byteOffset,words.length);
    for(let k=0;k<n;k++){
      const at=HEADER+k*AGENT_WORDS,id=words[at+4],slot=id&0xfffff,info=words[at+5],rawTarget=(info&255)/256*TAU,anim=info>>>8&15;
      this.grow(slot);
      const same=this.ids[slot]===id&&this.seen[slot]===serial-1;
      const old=same?this.from[slot]+(this.to[slot]-this.from[slot])*a:rawTarget;
      const distance=Math.hypot(floats[at+2]-floats[at],floats[at+3]-floats[at+1]);
      // During an ordinary stationary wait the simulation may momentarily
      // report a fresh route heading or a zero-length step. Retain body
      // orientation until actual travel resumes; a conversation still faces its partner.
      const target=same&&distance<.012&&(anim===0||anim===1||anim===2)?this.to[slot]:rawTarget;
      const down=anim===4||anim===5||anim===12;
      const gaitTarget=down?0:Math.min(1,distance/.085);
      const gait0=same?this.startGait[slot]+(this.endGait[slot]-this.startGait[slot])*a:gaitTarget;
      const gait1=gait0+Math.max(-.48,Math.min(.55,gaitTarget-gait0));
      const yaw=wrapAngle(old),end=yaw+Math.max(-.65,Math.min(.65,angleDelta(yaw,target)));
      const phase=same?wrapAngle(this.startPhase[slot]+(this.endPhase[slot]-this.startPhase[slot])*a):((info>>>12)&4095)/4096*TAU;
      const phaseEnd=phase+Math.min(distance,1.4)*strideFactor(!!(info&0x40000000),anim===2);
      this.ids[slot]=id;this.seen[slot]=serial;this.from[slot]=yaw;this.to[slot]=end;
      this.startGait[slot]=gait0;this.endGait[slot]=gait1;this.startPhase[slot]=phase;this.endPhase[slot]=phaseEnd;
      const j=k*4;this.output[j]=yaw;this.output[j+1]=end;this.output[j+2]=packGait(gait0,gait1);this.output[j+3]=phase;
    }
    return this.output.subarray(0,total*4);
  }
}
