import assert from 'node:assert/strict';
import test from 'node:test';
import {IndoorTraffic} from '../web/src/indoor-traffic.ts';
// Original 0.0.77 reference implementation for exact ordered blocker results.
                                                   

                                                             
const BIN=.72, HEIGHT=1.35, BASE=32768;
const bin=(x       )=>Math.floor(x/BIN);
const level=(y       )=>Math.floor(y/HEIGHT);
const key=(x       ,z       ,y       )=>((y*BASE+z)*BASE+x);
const bucket=(p           )=>key(bin(p.x),bin(p.z),level(p.y));

/** Building-local broad phase. Only neighbouring bins are checked during each
 * step; seated and talking residents occupy the same space as walkers. */
class OldTraffic {
          bins=new Map                    ();
          bodies=new Map                   ();
          keys=new Map               ();
          spare              =[];
  clear()     {this.bins.clear();this.bodies.clear();this.keys.clear();this.spare.length=0;}
  /** Sync actual positions and roster incrementally. Stationary residents
   * never allocate a new bucket each frame, and a moving body only changes
   * bins when crossing a cell boundary. */
  reset(people                               )     {
    for(const id of this.bodies.keys())if(!people.has(id)){
      this.remove(id);this.bodies.delete(id);this.keys.delete(id);
    }
    for(const [id,p] of people)this.put(id,p);
  }
          remove(id       )     {
    const k=this.keys.get(id);if(k===undefined)return;
    const ids=this.bins.get(k);if(!ids)return;
    ids.delete(id);if(!ids.size){this.bins.delete(k);if(this.spare.length<128)this.spare.push(ids);}
  }
          put(id       ,p           )     {
    const k=bucket(p),old=this.keys.get(id);this.bodies.set(id,p);
    if(old===k)return;
    if(old!==undefined)this.remove(id);
    let ids=this.bins.get(k);if(!ids)this.bins.set(k,ids=this.spare.pop()??new Set());
    ids.add(id);this.keys.set(id,k);
  }
  /** Register a newly streamed body only after its initial point is valid. */
  register(id       ,p           )     {this.put(id,p);}
  move(id       ,x       ,y       ,z       )     {
    const p=this.bodies.get(id);if(!p)return;
    p.x=x;p.y=y;p.z=z;this.put(id,p);
  }
  /** Swept personal space, not merely the final point. Existing overlaps from
   * an old save may disperse, but new movement cannot deepen an overlap. */
  blocker(id       ,from            ,to            ,gap=.49)                 {
    const [x,y,z]=from,[tx,ty,tz]=to,dx=tx-x,dz=tz-z,l=dx*dx+dz*dz,r2=gap*gap;
    const minx=bin(Math.min(x,tx)-gap),maxx=bin(Math.max(x,tx)+gap);
    const minz=bin(Math.min(z,tz)-gap),maxz=bin(Math.max(z,tz)+gap);
    for(let h=level(Math.min(y,ty)-1.2);h<=level(Math.max(y,ty)+1.2);h++)for(let a=minx;a<=maxx;a++)for(let b=minz;b<=maxz;b++){
      const ids=this.bins.get(key(a,b,h));if(!ids)continue;
      for(const other of ids){
        if(other===id)continue;const p=this.bodies.get(other) ;
        const ox=x-p.x,oz=z-p.z,ex=tx-p.x,ez=tz-p.z;
        // Limit the planar sweep to the part where human heights overlap.
        // A vertical/diagonal stair step can enter that range after t=0.
        const dy=ty-y;let first=0,last=1;
        if(Math.abs(dy)<1e-9){if(Math.abs(p.y-y)>=1.2)continue;}
        else{
          const t0=(p.y-1.2-y)/dy,t1=(p.y+1.2-y)/dy;
          first=Math.max(0,Math.min(t0,t1));last=Math.min(1,Math.max(t0,t1));
          if(first>=last)continue;
        }
        const t=l>1e-9?Math.max(first,Math.min(last,-(ox*dx+oz*dz)/l)):first;
        const dist=(ox+dx*t)**2+(oz+dz*t)**2,initial=ox*ox+oz*oz,end=ex*ex+ez*ez;
        // Only a genuine overlap at the beginning may use the escape
        // exception. At the height boundary a descending/ascending body
        // otherwise creates a NEW overlap while moving slightly sideways.
        const existing=initial<r2&&Math.abs(y-p.y)<1.2;
        const horizontalEscape=end>initial+1e-7&&t<.03;
        // A stalled pair on stairs may share the same horizontal point.
        // Permit separating their heights without allowing either body
        // to move towards the other or reduce planar separation.
        const verticalEscape=(y-p.y)*dy>=0&&Math.abs(ty-p.y)>Math.abs(y-p.y)+1e-7
          &&ox*dx+oz*dz>=0;
        if(dist<r2-1e-6&&!(existing&&(horizontalEscape||verticalEscape)))return other;
      }
    }
    return undefined;
  }
  free(id       ,from            ,to            ,gap=.49)        {return this.blocker(id,from,to,gap)===undefined;}
  at(id       ,x       ,y       ,z       ,gap=.49)        {return this.free(id,[x,y,z],[x,y,z],gap);}
}

test('ordinary indoor queries skip empty levels without a large compound key lookup',()=>{
 const traffic=new IndoorTraffic();traffic.register(1,{x:20,y:12,z:20});
 const get=Map.prototype.get;let compound=0;
 Map.prototype.get=function(key){if(typeof key==='number'&&Math.abs(key)>=2**31)compound++;return get.call(this,key)};
 try{
  assert.equal(traffic.blocker(2,[20,12,19],[20,12,21]),1);
  assert.equal(traffic.blocker(2,[20,6,19],[20,6,21]),undefined);
 }finally{Map.prototype.get=get}
 assert.equal(compound,0);
});
test('level index preserves the ordered first blocker across moves, old overlaps, stairs, roster replacement and reset',()=>{
 let seed=781;const rnd=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 const a=new OldTraffic(),b=new IndoorTraffic();
 const oldBodies=new Map(),newBodies=new Map();
 const add=(id,p)=>{oldBodies.set(id,{...p});newBodies.set(id,{...p})};
 const body=()=>({x:rnd()*24-12,y:Math.floor(rnd()*8)*3,z:rnd()*24-12});
 for(let i=0;i<180;i++)add(i,body());
 a.reset(oldBodies);b.reset(newBodies);
 for(let i=0;i<30000;i++){
   const id=i%180;
   if(i%100===0){const p=body();add(id,p);a.reset(oldBodies);b.reset(newBodies);}
   if(i%151===0){oldBodies.delete(id);newBodies.delete(id);a.reset(oldBodies);b.reset(newBodies);}
   if(i%11===0){const p=body();a.move(id,p.x,p.y,p.z);b.move(id,p.x,p.y,p.z);}
   if(i%1000===0){a.clear();b.clear();a.reset(oldBodies);b.reset(newBodies);}
   const from=i%3===0&&oldBodies.has(id)?Object.values(oldBodies.get(id)):[rnd()*28-14,Math.floor(rnd()*8)*3,rnd()*28-14];
   const to=[from[0]+rnd()*.5-.25,from[1]+(i%8===0?(rnd()-.5)*.3:0),from[2]+rnd()*.5-.25];
   assert.equal(b.blocker(id,from,to),a.blocker(id,from,to),'query '+i);
 }
 b.clear();assert.equal(b.floors.size,0);assert.equal(b.keys.size,0);
});

test('unchanged body registration and same-bin moves do not rewrite the body index',()=>{
 const t=new IndoorTraffic(),a={x:2.2,y:3,z:2.2},b={x:2.6,y:3,z:2.6},bodies=new Map([[1,a],[2,b]]);
 t.reset(bodies);
 const set=t.bodies.set.bind(t.bodies);let writes=0;t.bodies.set=(...args)=>{writes++;return set(...args)};
 for(let i=0;i<200;i++){
  t.reset(bodies);t.move(1,2.21+(i%2)*.01,3,2.22);
 }
 assert.equal(writes,0);
 const replacement={...a,x:2.23};bodies.set(1,replacement);t.reset(bodies);
 assert.equal(writes,1);
 assert.equal(t.bodies.get(1),replacement);
 t.move(1,8,3,8);
 assert.equal(t.bodies.get(1).x,8);
 assert.equal(t.blocker(3,[8,3,8],[8,3,8]),1);
 assert.equal(t.blocker(3,[2.21,3,2.22],[2.21,3,2.22],.1),undefined);
});
