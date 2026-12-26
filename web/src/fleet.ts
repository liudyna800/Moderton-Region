import { ModelWriter } from './models';
import { lerp, type Vec3 } from './math';

export const STRIDE=11;
export function tripKey(f:Float32Array,i:number):string {
  const ids=new Uint32Array(f.buffer,f.byteOffset,f.length);
  return [f[i+3],ids[i+9],ids[i+10]].join('/');
}
export const duties=['Пожарные','Скорая помощь','Вывоз завалов','Доставка материалов','Строители','Ритуальная служба','Полиция','Снос зданий'];
export const phases=['В пути','На месте','Обратный рейс','Разгрузка'];
const colors:Vec3[]=[[.88,.045,.02],[.96,.96,.89],[.13,.56,.27],[.86,.37,.04],[.97,.65,.06],[.08,.09,.12],[.06,.21,.58],[.95,.45,.025]];
const stone:Vec3=[.51,.46,.41],wood:Vec3=[.69,.43,.2],water:Vec3=[.48,.85,1];

function vehicle(k:number):ModelWriter {
  const m=new ModelWriter(), van=k===1||k===4||k===5||k===6, bed=k===2||k===3;
  const box=(s:number,...b:[number,number,number,number,number,number])=>{m.slot=s;m.box(...b);};
  if(k===7){
    for(const x of [-.95,.95]) box(0,x-.32,.04,-2.4,x+.32,.87,2.4);
    box(2,-1.15,.87,-2.05,1.15,1.72,1.9);
    box(1,-1,1.72,-.6,.2,2.85,1.5);
    box(2,-1.05,2.85,-.65,.25,3,1.55);
    return m;
  }
  box(0,-1,.37,-2.95,1,.76,2.9);
  for(const x of [-1,1]) for(const z of [-2,-1.06,1.96]) {
    box(0,x-.17,.02,z-.41,x+.17,.84,z+.41);
    box(9,x-.19,.26,z-.19,x+.19,.6,z+.19);
  }
  box(2,-1.04,.76,.93,1.04,1.64,2.95);
  box(13,-1,1.64,.96,1,2.33,2.85);
  box(2,-1.04,2.33,.92,1.04,2.5,2.94);
  for(const x of [-.77,.77]) box(7,x-.17,1,2.94,x+.17,1.22,3.01);
  if(bed){
    box(9,-1.12,.75,-3,1.12,.91,.82);
    for(const x of [-1.06,1.06]) {
      box(2,x-.07,.9,-3,x+.07,1.57,.82);
      for(let i=0;i<4;i++) box(9,x-.1,.87,-2.8+i,x+.1,1.57,-2.7+i);
    }
    box(2,-1,.91,-3,1,1.57,-2.87);
  } else {
    box(2,-1.06,.76,-3,1.06,van?2.48:2.31,.94);
    box(9,-1,.88,-3.02,1,2.26,-3);
    for(const x of [-1.07,1.07]){
      box(k===1?14:10,x-.02,1,-3,x+.02,1.21,.93);
      if(k===1) {
        box(14,x-.03,1.4,-1.21,x+.03,2.25,-.94);
        box(14,x-.03,1.7,-1.5,x+.03,1.95,-.65);
      }
      if(k===0) for(let i=0;i<3;i++) box(9,x-.02,1.25,-2.86+i*1.22,x+.02,2.2,-1.77+i*1.22);
    }
  }
  if(k===0){
    for(const x of [-.45,.45]) box(10,x-.06,2.51,-3,x+.06,2.65,2.88);
    for(let j=0;j<14;j++) box(10,-.45,2.55,-2.9+j*.41,.45,2.62,-2.83+j*.41);
  }
  if(k!==5) for(const x of [-.75,.75]) box(k===0||k===1||k===6?15:16,x-.21,2.51,1.21,x+.21,2.73,1.5);
  return m;
}
export function serviceModels():Record<string,ModelWriter>{
  const models:Record<string,ModelWriter>={};
  for(let k=0;k<8;k++) models['unit'+k]=vehicle(k);
  const cube=models.crate=new ModelWriter();cube.slot=2;cube.box(-.5,-.5,-.5,.5,.5,.5);
  const m=models.crew=new ModelWriter();
  m.slot=2;m.box(-.23,.75,-.15,.23,1.42,.15);
  m.slot=10;m.box(-.24,1,-.16,.24,1.11,.16);
  m.slot=7;m.box(-.15,1.42,-.14,.15,1.72,.14);
  m.slot=16;m.box(-.19,1.68,-.19,.19,1.83,.21);
  for(const a of [-1,1]){
    m.slot=0;m.limb=a<0?13:14;m.box(a*.12-.09,0,-.1,a*.12+.09,.79,.1);
    m.slot=2;m.limb=0;m.box(a*.27-.065,1.12,-.09,a*.27+.065,1.35,.42);
  }
  return models;
}

// One instance batch per model, including cargo, moving crews and hose streams.
export function fleetBatches(data:Float32Array, ground:(x:number,z:number)=>number, tick:number, previous:Map<string,[number,number,number]>,alpha:number,ruins:Float32Array):Map<string,number[]> {
  const batches=new Map<string,number[]>();
  function put(name:string,x:number,y:number,z:number,yaw:number,w:number,h:number,l:number,color:Vec3,pitch=0,walk=0){
    let batch=batches.get(name);
    if(!batch) batches.set(name,batch=[]);
    batch.push(x,y,z,yaw,w,h,l,pitch,...color,walk);
  }
  for(let i=0;i<ruins.length;i+=STRIDE){
    const amount=ruins[i+5], fraction=amount/ruins[i+6];
    for(let j=0;j<Math.min(96,amount*5);j++){
      const r=Math.sqrt((j*.618)%1), angle=j*2.4;
      const x=ruins[i]+Math.cos(angle)*r*ruins[i+7], z=ruins[i+1]+Math.sin(angle)*r*ruins[i+8];
      const size=1+(j%5)*.42;
      put('chunk',x,ground(x,z)+.24+fraction*(1-r)*2,z,angle,size,.6+fraction,size*1.4,j%3?stone:[.33,.32,.31],Math.sin(j)*.65);
    }
  }
  for(let i=0;i<data.length;i+=STRIDE){
    const last=previous.get(tripKey(data,i));
    const blend=last && Math.hypot(last[0]-data[i],last[1]-data[i+1])<16;
    const yaw=blend?last[2]+Math.atan2(Math.sin(data[i+2]-last[2]),Math.cos(data[i+2]-last[2]))*alpha:data[i+2];
    const k=data[i+3], state=data[i+4], load=data[i+5], timer=data[i+6], tx=data[i+7],tz=data[i+8];
    const c=Math.cos(yaw),s=Math.sin(yaw), lane=state===1?2.1:1.28;
    const centerX=blend?lerp(last[0],data[i],alpha):data[i], centerZ=blend?lerp(last[1],data[i+1],alpha):data[i+1];
    const berth=state===1 ? (k===6?-7:k===1?7:k===5?-14:0) : 0;
    const x=centerX+c*lane+s*berth,z=centerZ-s*lane+c*berth,y=ground(x,z)+.07,paint=colors[k];
    const unload=state===3 && k===2?Math.sin(Math.PI*timer/30):0;
    put('unit'+k,x,y,z,yaw,1,1,1,paint);
    if(k===7){
      const dir=state===1?Math.atan2(tx-x,tz-z):yaw;
      const reach=state===1?6:2, lift=state===1?5:1;
      const swing=state===1 && timer>=550?Math.sin(timer*Math.PI/25):0;
      for(let j=0;j<=16;j++){
        const r=j/16;
        put('crate',x+Math.sin(dir)*reach*r,y+1.6+lift*r,z+Math.cos(dir)*reach*r,dir,.48,.54,.57,paint);
        put('crate',x+Math.sin(dir)*(reach+2*swing*r),y+1.6+lift-(lift+.3)*r,z+Math.cos(dir)*(reach+2*swing*r),dir,.12,.38,.12,[.16,.15,.13]);
      }
      put('chunk',x+Math.sin(dir)*(reach+2*swing),y+1.3,z+Math.cos(dir)*(reach+2*swing),dir,1.32,1.45,1.32,[.18,.17,.16],swing);
    }
    if(k===2||k===3) for(let j=0;j<load;j++){
      if(k===2 && state===3 && timer>=j*2) continue;
      const u=j%2-.5,v=Math.floor(j/2)*1.07-2.24-unload*2;
      put(k===2?'chunk':'crate',x+c*u+s*v,y+1.46+unload*.42,z-s*u+c*v,yaw,.92,1.12,1, k===2?stone:wood,-unload*.65);
    }
    if(state===3 && k===2) {
      for(let j=0;j<load;j++){
        if(timer<j*2) continue;
        const dx=(j%2-.5)*1.2, dz=3.4+Math.floor(j/2)*.7;
        const h=Math.min(1,Math.max(0,(timer-j*2)/15));
        put('chunk',x+c*dx-s*dz,y+1.6-1.2*h*h,z-s*dx-c*dz,yaw+j,.84,.74,.9,stone,2*h);
      }
    }
    if(state!==1) continue;
    const dir=Math.atan2(tx-x,tz-z), a=Math.cos(dir),b=Math.sin(dir);
    const dur=k===3?15:40,phase=(timer%dur)/dur;
    for(let j=0;j<2;j++){
      const carrying=k===2||k===3, move=carrying?(j?1-phase:phase):Math.min(1,timer/18);
      const f=carrying ? .5-Math.cos(move*Math.PI)*.5 : k===0 ? .28 : move*.85;
      const u=j?.72:-.72,px=lerp(x+b*1.6,tx,f)+a*u,pz=lerp(z+a*1.6,tz,f)-b*u,py=ground(px,pz)+.08;
      const angle=j && carrying?dir+Math.PI:dir;
      put('crew',px,py,pz,angle,1,1,1,paint,0,carrying||timer<18?2:0);
      if((k===2&&j===1)||(k===3&&!j)) put(k===2?'chunk':'crate',px+Math.sin(angle)*.42,py+1.22,pz+Math.cos(angle)*.42,angle,.48,.36,.41,k===2?stone:wood);
      if(k===0 && !j){
        for(let q=0;q<18;q++){
          const t=(q+(tick%3)/3)/18;
          put('chunk',lerp(px,tx,t),py+1.3+t*2+5*t*(1-t),lerp(pz,tz,t),dir,.13,.13,.48,water);
        }
      }
      if(k===5&&!j) put('crate',px,py+.75,pz,dir,.62,.45,1.82,[.21,.12,.09]);
      if(k===1&&!j) put('crate',px,py+.69,pz,dir,.65,.16,1.86,[.95,.89,.63]);
      if(k===6) put('crate',px+.6,py+.32,pz,dir,.25,.64,.25,[1,.34,.025]);
      if(k===4) put('crate',px+b*.43,py+1.36+Math.sin(timer)*.17,pz+a*.43,angle,.09,.6,.09,stone);
    }
  }
  return batches;
}
