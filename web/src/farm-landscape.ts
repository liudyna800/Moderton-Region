import type { Building } from './buildings';
import type { Interior } from './interior';
import type { MeshWriter } from './mesh';
import { CELL } from './protocol';
import { hash } from './math';

/** Rectangles in the actual world plane. The barn, yard and entrance retain
 * their original physical footprint; fields are visual ground cover only. */
export type FarmRect = { x0:number; z0:number; x1:number; z1:number };
export type Plot = { bounds:FarmRect; crop:number; alongX:boolean };
export interface FarmPlan { lot:FarmRect; entrance:FarmRect; plots:Plot[]; siloYard:FarmRect }
const rect=(x0:number,z0:number,x1:number,z1:number):FarmRect=>({x0,z0,x1,z1});
const area=(p:FarmRect)=>(p.x1-p.x0)*(p.z1-p.z0);
const intersects=(a:FarmRect,b:FarmRect)=>a.x0<b.x1&&a.x1>b.x0&&a.z0<b.z1&&a.z1>b.z0;
/** Subtract a rectangle with disjoint, positive-area remnants. */
function subtract(a:FarmRect,b:FarmRect):FarmRect[]{
  if(!intersects(a,b))return [a];
  const x0=Math.max(a.x0,b.x0),x1=Math.min(a.x1,b.x1),z0=Math.max(a.z0,b.z0),z1=Math.min(a.z1,b.z1);
  return [rect(a.x0,a.z0,x0,a.z1),rect(x1,a.z0,a.x1,a.z1),rect(x0,a.z0,x1,z0),rect(x0,z1,x1,a.z1)].filter(p=>p.x1-p.x0>=1.75&&p.z1-p.z0>=1.75&&area(p)>=5);
}

/** The structural barn is still its six original modules (2 by 3).
 * Keep the entire actual door approach clear, regardless of road side. */
export function farmPlan(b:Building,i:Interior):FarmPlan {
  const lot=rect(b.x*CELL+.18,b.z*CELL+.18,(b.x+b.w)*CELL-.18,(b.z+b.d)*CELL-.18);
  const bx=i.x0+i.sx*2,bz=i.z0+i.sz*3,[fx,fz]=i.front(),margin=1.65;
  const entry=b.side%2===0
    ?rect(fx-margin,Math.min(fz,b.side===0?lot.z0:lot.z1),fx+margin,Math.max(fz,b.side===0?lot.z0:lot.z1))
    :rect(Math.min(fx,b.side===1?lot.x1:lot.x0),fz-margin,Math.max(fx,b.side===1?lot.x1:lot.x0),fz+margin);
  const yard=rect(bx+.25,i.z0+.25,Math.min(lot.x1,bx+7.5),i.z0+4.3);
  const plots:Plot[]=[];
  // Three clearly separated cultivation blocks, with a continuous service
  // lane between them, rather than striping every square metre of the lot.
  const blocks=[
    rect(bx+8.25,lot.z0+1.5,lot.x1-1.35,bz-.9),
    rect(bx+1.4,bz+1.4,lot.x1-1.35,lot.z1-1.35),
    rect(lot.x0+1.35,bz+1.4,bx-.7,lot.z1-1.35),
  ];
  const seed=hash(b.seed);
  blocks.forEach((block,n)=>{
    if(block.x1-block.x0<1.75||block.z1-block.z0<1.75)return;
    for(const bounds of subtract(block,entry))plots.push({bounds,crop:(seed+n)%3,alongX:(n+(seed&1))%2===0});
  });
  return {lot,entrance:entry,plots,siloYard:yard};
}

const rgb=(hex:number)=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
const colors=[
  [0xcaa34c,0xd4b762,0xaf8740,0xcfb15b], // ripening grain
  [0x608d40,0x729a49,0x4f803d,0x83a44b], // leafy vegetables
  [0x8f8151,0xa09055,0x768844,0xad995e], // mixed root crops
].map(p=>p.map(rgb));
const soil=[0x70523b,0x624a35,0x775841].map(rgb);
const GROUND=rgb(0x96945d),TRACK=rgb(0xaaa384),YARD=rgb(0x928e82),WATER=rgb(0x577c80);
const CONCRETE=4,PLAIN=10;

/** Same plan, crop variety and visible footprint at all LODs. The low
 * crop ridges never become obstacles; only the near mesh has sloped sides. */
export function writeFarmLandscape(m:MeshWriter,b:Building,i:Interior,far:boolean):FarmPlan {
  const plan=farmPlan(b,i),y=b.y;
  function plane(p:FarmRect,h:number,c:number,mat=CONCRETE):void{
    if(p.x1<=p.x0||p.z1<=p.z0)return;
    m.quad([p.x0,h,p.z1],[p.x1,h,p.z1],[p.x1,h,p.z0],[p.x0,h,p.z0],[0,1,0],c,mat,[0,0,p.x1-p.x0,p.z1-p.z0]);
  }
  // Terrain is already flattened when the farm is placed. The overlay is
  // millimetres above it, and below the established entrance paving.
  plane(plan.lot,y+.012,GROUND);
  plane(plan.siloYard,y+.027,YARD);
  plane(plan.entrance,y+.036,TRACK);
  for(const {bounds:p,crop,alongX} of plan.plots){
    plane(p,y+.026,soil[crop]);
    // Compact headlands show where workers turn between rows. Same two
    // ground strips in both LODs, entirely inside the reserved plot.
    const head=rgb([0x957454,0x796446,0x8c7552][crop]);
    if(alongX){plane(rect(p.x0,p.z0,p.x0+.20,p.z1),y+.030,head);plane(rect(p.x1-.20,p.z0,p.x1,p.z1),y+.030,head);}
    else{plane(rect(p.x0,p.z0,p.x1,p.z0+.20),y+.030,head);plane(rect(p.x0,p.z1-.20,p.x1,p.z1),y+.030,head);}
    // Narrow wet irrigation furrow along the plot edge, below the crops.
    const edge=alongX?rect(p.x0+.22,p.z0+.17,p.x1-.22,p.z0+.28):rect(p.x0+.17,p.z0+.22,p.x0+.28,p.z1-.22);
    plane(edge,y+.031,WATER,PLAIN);
    const low=(alongX?p.z0:p.x0)+.58,high=(alongX?p.z1:p.x1)-.3;
    const start=(alongX?p.x0:p.z0)+.24,end=(alongX?p.x1:p.z1)-.24;
    const n=Math.max(1,Math.min(12,Math.floor((high-low)/.76)));
    // Distinct crop profiles rather than identical strips recoloured.
    const step=(high-low)/n,half=Math.min(step*[.29,.42,.34][crop],[.28,.36,.30][crop]),ridge=[.18,.095,.12][crop];
    const point=(a:number,d:number,h:number):[number,number,number]=>alongX?[d,h,a]:[a,h,d];
    for(let k=0;k<n;k++){
      const a=low+(k+.5)*step,c=colors[crop][hash(b.seed+k*97+crop*19)%4];
      const h0=y+.038,h1=y+ridge,inner=half*.59;
      if(far){
        plane(alongX?rect(start,a-half,end,a+half):rect(a-half,start,a+half,end),h0,c,PLAIN);
        continue;
      }
      // Raised row, cross section is a bevelled trapezoid. Reverse the
      // winding when the local axes are swapped to keep all normals valid.
      const face=(u:number,v:number,h:number,j:number,k2:number,h2:number):void=>{
        const s=point(u,v,h),t=point(u,k2,h),r=point(j,k2,h2),q=point(j,v,h2);
        const slope=h2-h,len=Math.hypot(j-u,slope)||1;
        const norm:[number,number,number]=alongX?[0,Math.abs(j-u)/len,-slope*Math.sign(j-u)/len]:[-slope*Math.sign(j-u)/len,Math.abs(j-u)/len,0];
        if(alongX)m.quad(t,s,q,r,norm,c,PLAIN,[0,0,end-start,j-u]);
        else m.quad(s,t,r,q,norm,c,PLAIN,[0,0,end-start,j-u]);
      };
      face(a-half,start,h0,a-inner,end,h1);
      face(a-inner,start,h1,a+inner,end,h1);
      face(a+inner,start,h1,a+half,end,h0);
      // Close end faces with outward winding; no holes at the row ends.
      const cap=(d:number,sign:number):void=>{
        const q=[point(a-half,d,h0),point(a-inner,d,h1),point(a+inner,d,h1),point(a+half,d,h0)] as const;
        const n:[number,number,number]=alongX?[sign,0,0]:[0,0,sign];
        if((alongX?sign:-sign)>0)m.quad(q[0],q[1],q[2],q[3],n,c,PLAIN,[0,0,half*2,ridge]);
        else m.quad(q[3],q[2],q[1],q[0],n,c,PLAIN,[0,0,half*2,ridge]);
      };
      cap(start,-1);cap(end,1);
    }
  }
  return plan;
}
