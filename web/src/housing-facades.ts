import type { Building } from './buildings';
import type { Interior } from './interior';
import type { MeshWriter } from './mesh';
import { FLOOR } from './interior';

const rgb=(hex:number)=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
const METAL=6, GLOW=11;
interface Finish {
  wall:number; accent:number; trim:number; roof:number; rise:number;
  /** facade-specific rhythm of colored bands and pilasters */
  mode:'cottage'|'duplex'|'row'|'brick'|'panel'|'vertical'|'court'|'modern'|'tower'|'premium';
  band:number;
}
const FINISHES:Record<number,Finish> = {
  30:{wall:0xefe2c7,accent:0x795b3a,trim:0x927f64,roof:0x6d5944,rise:1.65,mode:'cottage',band:.14},
  31:{wall:0xc7d9d8,accent:0x486c78,trim:0x758b88,roof:0x54727b,rise:2.35,mode:'duplex',band:.17},
  32:{wall:0xd8b99c,accent:0x825347,trim:0xbaa18c,roof:0x706a62,rise:2.1,mode:'row',band:.16},
  33:{wall:0xb9755b,accent:0xe3c2a1,trim:0x765b51,roof:0x826d62,rise:2.1,mode:'brick',band:.20},
  34:{wall:0xc7c9c1,accent:0x72837e,trim:0x959d99,roof:0x77807c,rise:2.1,mode:'panel',band:.13},
  35:{wall:0xaebfc9,accent:0x466d8d,trim:0x778e9d,roof:0x5c7482,rise:2.1,mode:'vertical',band:.15},
  36:{wall:0xb8b6b1,accent:0xc17b42,trim:0x797a77,roof:0x626565,rise:2.1,mode:'panel',band:.22},
  37:{wall:0xd6be9d,accent:0x6a8063,trim:0x9b8168,roof:0x78806a,rise:2.1,mode:'court',band:.20},
  38:{wall:0xe8e9e5,accent:0x294d65,trim:0x889ba3,roof:0x5c7080,rise:2.1,mode:'modern',band:.28},
  39:{wall:0xbacdd3,accent:0x3b8e91,trim:0x546e76,roof:0x466d73,rise:2.1,mode:'tower',band:.19},
  40:{wall:0xdad0bb,accent:0x5a5b5b,trim:0x938976,roof:0x605e58,rise:2.1,mode:'vertical',band:.18},
  41:{wall:0x768eab,accent:0xbacde0,trim:0x334a60,roof:0x40576f,rise:2.1,mode:'premium',band:.26},
};
/** Kind-specific appearance; the established style still determines the real plan. */
export function housingFinish(kind:number):Finish|undefined{
  const f=FINISHES[kind];
  return f&&{...f,wall:rgb(f.wall),accent:rgb(f.accent),trim:rgb(f.trim),roof:rgb(f.roof)};
}

// Legacy custom IDs may coincide with new catalogue IDs. Gate skins on the
// actual plan, not just the numeric kind. Damaged upper floors can be lost.
const HOUSING_PLAN = [[0,1,1,1],[0,1,1,2],[0,2,1,2],[1,2,2,3],[1,2,2,5],[1,2,2,9],[2,2,2,12],[1,3,3,5],[1,3,2,7],[2,2,2,16],[2,2,2,18],[2,2,2,14]];
export function housingFinishFor(b:Building):Finish|undefined {
  const p=HOUSING_PLAN[b.kind-30];
  // A display-only trim of upper floors must not change the catalogue
  // identity, and a custom lower-floor building must not acquire a new
  // skin just because the condition statistic falls below a threshold.
  return p&&b.style===p[0]&&b.w===p[1]&&b.d===p[2]&&b.floors<=p[3]&&(b.catalogueFloors??b.floors)===p[3]?housingFinish(b.kind):undefined;
}

interface Bounds{x0:number;z0:number;sx:number;sz:number;nx:number;nz:number;floors:number}
const DIR=[[0,-1],[1,0],[0,1],[-1,0]] as const;

/** Decorative skins, not an additional wall. Every run follows actual present
 * exterior modules; no rectangles span intentional courtyard/setback holes.
 * Window openings retain the original geometry and material in both LODs.
 * Trim lies below the sill or above the head, piers lie in solid jambs.
 * The mounting surface is checked per original exterior bay. An unrelated
 * room's finish, missing window pane or interior disorder is not a reason
 * to erase the still-attached trim across the entire building. */
export function writeHousingAccents(m:MeshWriter,b:Building,i:Interior,q:Bounds,f:Finish,far:boolean):void{
  if(b.progress<1)return;
  const {x0,z0,sx,sz,nx,nz,floors}=q;
  const layer=nx*nz,y0=b.y,[px,pz]=i.front();
  const at=(x:number,y:number,z:number)=>x>=0&&x<nx&&z>=0&&z<nz&&y>=0&&y<floors?b.modules[y*layer+z*nx+x]:0;
  const onOriginalFace=(x:number,y:number,z:number,side:number)=>{
    const [dx,dz]=DIR[side];
    return !!(at(x,y,z)&129)&&!(at(x+dx,y,z+dz)&129);
  };
  const mountedOnFace=(x:number,y:number,z:number,side:number)=>
    !!(at(x,y,z)&1)&&onOriginalFace(x,y,z,side)&&i.wallDamage(z*nx+x,y,side)==='intact';
  for(let side=0;side<4;side++){
    const [dx,dz]=DIR[side], along=side%2===0;
    const length=along?nx:nz, lines=along?nz:nx, spacing=along?sx:sz;
    for(let y=0;y<floors;y++)for(let line=0;line<lines;line++){
      const x=(k:number)=>along?k:line,z=(k:number)=>along?line:k;
      const exterior=(k:number)=>mountedOnFace(x(k),y,z(k),side);
      const start=along?x0:z0;
      const edge=along?z0+(line+(dz>0?1:0))*sz+dz*.085:x0+(line+(dx>0?1:0))*sx+dx*.085;
      const skin=(a:number,c:number,l:number,h:number,color:number,mat=METAL)=>{
        if(c<=a||h<=l)return;
        if(side===0)m.quad([c,l,edge],[a,l,edge],[a,h,edge],[c,h,edge],[0,0,-1],color,mat,[0,0,c-a,h-l]);
        else if(side===2)m.quad([a,l,edge],[c,l,edge],[c,h,edge],[a,h,edge],[0,0,1],color,mat,[0,0,c-a,h-l]);
        else if(side===1)m.quad([edge,l,c],[edge,l,a],[edge,h,a],[edge,h,c],[1,0,0],color,mat,[0,0,c-a,h-l]);
        else m.quad([edge,l,a],[edge,l,c],[edge,h,c],[edge,h,a],[-1,0,0],color,mat,[0,0,c-a,h-l]);
      };
      const base=y0+y*FLOOR;
      for(let k=0;k<length;){
        if(!exterior(k)){k++;continue;}
        let end=k+1;while(end<length&&exterior(end))end++;
        const a=start+k*spacing+.025,c=start+end*spacing-.025;
        // Cornice or inter-storey spandrel. The window head is below 2.46m.
        const prominent=y===(b.catalogueFloors??floors)-1||f.mode==='brick'||f.mode==='modern'||(f.mode==='tower'&&y%3===2)||f.mode==='premium';
        skin(a,c,base+2.62,base+2.62+f.band,prominent?f.accent:f.trim);
        const lower=f.mode==='panel'||f.mode==='modern'||f.mode==='premium';
        if(y>0&&lower)skin(a,c,base+.33,base+.49,y%3===0?f.accent:f.trim);
        if(y===0){
          const door=side===b.side?i.entry:-1;
          let entry=-1;for(let n=k;n<end;n++)if(z(n)*nx+x(n)===door)entry=n;
          if(entry<0){skin(a,c,base+.06,base+.28,f.trim);if(lower)skin(a,c,base+.33,base+.49,f.accent);}
          else{
            const p=along?px:pz;
            skin(a,p-.8,base+.06,base+.28,f.trim);
            skin(p+.8,c,base+.06,base+.28,f.trim);
            if(lower){skin(a,p-.8,base+.33,base+.49,f.accent);skin(p+.8,c,base+.33,base+.49,f.accent);}
          }
        }
        // Vertical architectural rhythm on the masonry jamb. All widths
        // remain below 18% of the bay (normal windows begin at 24%).
        for(let n=k;n<end;n++){
          if(y===0&&side===b.side&&z(n)*nx+x(n)===i.entry)continue;
          const u=start+n*spacing,v=u+spacing;
          const wide=f.mode==='row'||f.mode==='vertical'||f.mode==='court'||f.mode==='modern'||f.mode==='tower'||f.mode==='premium';
          const seam=f.mode==='panel';
          if(wide||(!far&&seam)||(!far&&(f.mode==='cottage'||f.mode==='duplex'))){
            const w=spacing*(wide?(f.mode==='premium'?.13:.17):.035);
            const color=(f.mode==='row'&&(n&1)!==0)?f.trim:f.accent;
            if(!wide||n%2===0||f.mode==='row'||f.mode==='premium')skin(u+.04,u+.04+w,base+.53,base+2.48,color);
            // A newly missing bay splits the run, not the original design.
            if(wide&&!onOriginalFace(x(n+1),y,z(n+1),side))skin(v-.04-w,v-.04,base+.53,base+2.48,color);
          }
        }
        k=end;
      }
    }
  }
  // Door-relative, attached entry lights and cap. No ground obstruction or
  // second entrance; the existing doors, path and canopy are unchanged.
  if(i.entry<0||!mountedOnFace(i.entry%nx,0,Math.floor(i.entry/nx),b.side))return;
  const [ex,ez]=DIR[b.side],tx=ez,tz=-ex;
  const box=(a:number,c:number,d:number,e:number,l:number,u:number,color:number,mat:number)=>{
    const x=px+tx*a+ex*d,z=pz+tz*a+ez*d,X=px+tx*c+ex*e,Z=pz+tz*c+ez*e;
    m.box(Math.min(x,X),y0+l,Math.min(z,Z),Math.max(x,X),y0+u,Math.max(z,Z),color,mat,true);
  };
  box(-.76,.76,.025,.16,2.20,2.29,f.trim,METAL);
  box(-.38,.38,.16,.22,2.21,2.27,rgb(0xffedcb),GLOW);
}
