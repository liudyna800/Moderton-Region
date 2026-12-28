import { createHash } from 'node:crypto';

export function damagedBuilding(style, detail, seed = 731, index = 0) {
  const w = 2, d = index % 2 ? 3 : 2, floors = style === 0 ? 2 : 5, layer = w*d*4, count = layer*floors;
  const modules = new Uint8Array(count), glass = new Uint8Array(count), scars = new Uint8Array(count);
  for (let j=0;j<count;j++) {
    const y=Math.floor(j/layer), c=j%layer;
    modules[j]=(c%7===3 && y>=1) ? 128 : 1 | ((j%4)<<1) | ((j%5===0?15: j%11)<<3);
    glass[j]=j%3===0?170: j%2===0?34:0;
    scars[j]=(j%7===1?255: ((j%4)|((j%6===1?15: j%5)<<2)|((j%3===0?1:0)<<6)));
  }
  return { slot:17+index,handle:17+index,kind:style,style, x:6,z:9,w,d,floors,side:index%4,seed,y:2.4,
    progress:1,integrity:.64,modules,glass,scars,detail,cleared:.15 };
}
export function digest(bake, fixtures) {
  const hash=createHash('sha256');
  let bytes=0;
  for (const [style, detail, seed,index] of fixtures) {
    const b=damagedBuilding(style,detail,seed,index);
    const r=bake({id:1,b,shell:true,rooms:true});
    for(const k of ['near','far','wreck']) { hash.update(r[k]);bytes+=r[k].length; }
  }
  return {sha:hash.digest('hex'), bytes};
}
export const fixtures=[[0,0,42,0],[1,0,43,1],[2,1,44,2],[12,0,45,3],[5,2,46,4],[11,3,47,5]];
