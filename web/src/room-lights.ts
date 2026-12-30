import type { Building } from './buildings';
import { Interior } from './interior';
import { LIGHT_WORDS } from './protocol';

const WIDTH=1024, SLOTS=65536, MAX_WORDS=WIDTH*WIDTH;
const floatBits=new Float32Array(1), uintBits=new Uint32Array(floatBits.buffer);
const bits=(n:number):number=>{floatBits[0]=n;return uintBits[0];};
interface AtlasUpdate {
  meta:Uint32Array;words:Uint32Array;metaRows:number;
  /** Sparse mask edits with an unchanged slot/offset table. One GL rectangle. */
  patch?:{x:number;y:number;width:number;height:number;offset:number};
}
interface Entry { b:Building; roster:number[]; words:Uint32Array }
const same=(a:ArrayLike<number>,b:ArrayLike<number>):boolean=>{
  const n=a.length;if(n!==b.length)return false;
  let k=0;
  // Long light packets and atlas rows are exact integer data. Comparing
  // four words per iteration reduces loop overhead without changing order
  // or hiding even a single differing word.
  if(n>=128)for(;k+3<n;k+=4)if(a[k]!==b[k]||a[k+1]!==b[k+1]||a[k+2]!==b[k+2]||a[k+3]!==b[k+3])return false;
  for(;k<n;k++)if(a[k]!==b[k])return false;
  return true;
};

/** One authoritative room-light atlas for every representation of a building.
 * Each bit represents a real module, not a random window. No camera input. */
export class RoomLights {
  private entries=new Map<number,Entry>();
  private metadata=new Uint32Array(0);
  private data=new Uint32Array(0);
  private metaRows=0;
  /** The exact mask packed for the facade shader, or dark when the slot
   * has no allocated row. Instances reuse this immutable reference. */
  mask(slot:number):Uint32Array|undefined {
    return this.metadata[slot*4+3]?this.entries.get(slot)?.words:undefined;
  }
  private pausedRoster:Uint32Array|undefined;
  private pausedSources:{slots:number[];sources:(Building|undefined)[]}|undefined;
  /** A paused camera sweep may receive identical light snapshots. The frame
   * buffer is transferable/recycled, so check owned bytes and every source. */
  updatePaused(roster:Uint32Array,buildings:ReadonlyMap<number,Building>,flags:Uint8Array):AtlasUpdate|null {
    if(this.pausedRoster&&this.pausedSources&&same(roster,this.pausedRoster)){
      const {slots,sources}=this.pausedSources;
      let valid=true;
      for(let k=0;k<slots.length;k++){
        const slot=slots[k];
        if(((flags[slot]&1)?buildings.get(slot):undefined)!==sources[k]){valid=false;break;}
      }
      if(valid)return null;
    }
    const picture=this.update(roster,buildings,flags);
    // Include dark and missing slots; a building loaded or powered during a
    // pause must invalidate its previous picture even with the same roster.
    const seen=new Set<number>(),slots:number[]=[],sources:(Building|undefined)[]=[];
    for(let k=0;k+LIGHT_WORDS<=roster.length;k+=LIGHT_WORDS){
      const slot=roster[k];if(slot>=SLOTS||seen.has(slot))continue;
      seen.add(slot);slots.push(slot);sources.push((flags[slot]&1)?buildings.get(slot):undefined);
    }
    this.pausedRoster=roster.slice();this.pausedSources={slots,sources};return picture;
  }
  invalidatePaused():void { if(this.pausedRoster){this.pausedRoster=undefined;this.pausedSources=undefined;} }
  update(roster:Uint32Array,buildings:ReadonlyMap<number,Building>, flags:Uint8Array):AtlasUpdate|null {
    const groups=new Map<number,number[]>();
    // Consecutive records for one building can reuse the current group.
    // For scattered packets keep the simple map loop. Inspect a bounded
    // prefix to avoid paying an extra branch for every unrelated record.
    let repeats=0,pairs=0;
    for(let k=LIGHT_WORDS;k+LIGHT_WORDS<=Math.min(roster.length,192);k+=LIGHT_WORDS){
      pairs++;if(roster[k]===roster[k-LIGHT_WORDS])repeats++;
    }
    if(repeats*2>pairs){
      let previous=-1,g:number[]|undefined;
      for(let k=0;k+LIGHT_WORDS<=roster.length;k+=LIGHT_WORDS){
        const slot=roster[k];
        if(slot!==previous){
          previous=slot;g=groups.get(slot);
          if(!g&&slot<SLOTS&&(flags[slot]&1)&&buildings.has(slot))groups.set(slot,g=[]);
        }
        if(g)g.push(roster[k+1],roster[k+2]);
      }
    }else{
      for(let k=0;k+LIGHT_WORDS<=roster.length;k+=LIGHT_WORDS){
        const slot=roster[k];
        let g=groups.get(slot);
        if(!g){
          if(slot>=SLOTS||!(flags[slot]&1)||!buildings.has(slot))continue;
          groups.set(slot,g=[]);
        }
        g.push(roster[k+1],roster[k+2]);
      }
    }
    let changed=false,layoutStable=true;
    let patches:number[]|undefined;
    const next=new Map<number,Entry>();
    for(const [slot,people] of groups){
      const b=buildings.get(slot)!;
      const old=this.entries.get(slot);
      if(old?.b===b&&same(people,old.roster)){next.set(slot,old);continue;}
      const i=Interior.of(b);if(!i)continue;
      const words=new Uint32Array(Math.ceil(i.layer*b.floors/32));
      const damaged=b.hurt??b.scars.some(v=>v>1);
      const on=(c:number,y:number):void=>{
        const at=y*i.layer+c,word=at>>>5,bit=1<<(at&31);
        if((words[word]&bit)||!i.present(c,y)||(damaged&&i.unlit(c,y)))return;
        words[word]|=bit;
      };
      const floors=new Set<number>();
      let transitTop=-1;
      for(let k=0;k<people.length;k+=2){
        const id=people[k],packed=people[k+1],flat=packed&4095,floor=(packed>>>12)&255,act=(packed>>>20)&63,phase=packed>>>26;
        // Stationary sleepers illuminate neither rooms nor circulation.
        // Avoid resolving destinations that cannot contribute a single bit.
        if(act===1&&!phase)continue;
        const room=i.activityRoom(id,act,flat,floor);
        if(!room)continue;
        if(act!==1)for(const c of room.cells)on(c,room.floor);
        if(act!==1||phase)floors.add(room.floor);
        // People entering/leaving can use the entire staircase to their floor.
        if(phase)transitTop=Math.max(transitTop,room.floor);
      }
      // All entrants/leavers use the same contiguous floor range. Union
      // that range once, rather than iterating it separately per resident.
      for(let y=0;y<=transitTop;y++)floors.add(y);
      for(const y of floors)for(const c of i.circulation(y))on(c,y);
      // Resident order and activities may change without changing any lit
      // module. Avoid rebuilding the full atlas unless the packed output
      // can actually differ. Entries still retain the latest roster.
      const unchanged=!!old&&same(words,old.words);
      if(!old||old.words.length!==words.length||b.x!==old.b.x||b.z!==old.b.z||bits(b.y)!==bits(old.b.y)
         ||b.w!==old.b.w||b.d!==old.b.d||b.floors!==old.b.floors){changed=true;layoutStable=false;}
      else if(!unchanged){
        changed=true;
        if(layoutStable){
          (patches??=[]).push(slot);
          if(patches.length>8)layoutStable=false; // wide churn: use the dense packer
        }
      }
      next.set(slot,{b,roster:people,words:unchanged?old.words:words});
    }
    if(next.size!==this.entries.size){layoutStable=false;changed=true;}
    this.entries=next;
    if(!changed)return null;
    // A handful of lamps changed without moving, adding or removing a
    // building. Its existing metadata is the exact offset table for this
    // frame. Keep previous returned snapshots immutable (copy-on-write).
    if(layoutStable && patches){
      let lo=this.data.length,hi=0;
      for(const slot of patches){
        const off=this.metadata[slot*4+3];if(!off)continue; // not allocated (atlas full)
        const words=next.get(slot)!.words;
        for(let j=0;j<words.length;j++)if(words[j]!==this.data[off+j]){
          lo=Math.min(lo,off+j);hi=Math.max(hi,off+j+1);
        }
      }
      if(hi===0)return null;
      const data=this.data.slice();
      for(const slot of patches){const off=this.metadata[slot*4+3];if(off)data.set(next.get(slot)!.words,off);}
      this.data=data;
      const y=Math.floor(lo/WIDTH),height=Math.ceil(hi/WIDTH)-y;
      const x=height===1?lo%WIDTH:0,width=height===1?hi-lo:WIDTH;
      return {meta:this.metadata.subarray(0,this.metaRows*WIDTH*4),words:data,metaRows:this.metaRows,
        patch:{x,y,width,height,offset:y*WIDTH+x}};
    }
    // Pack entries in slot order; offset zero is reserved for unknown/dark buildings.
    const sorted=[...next].sort((a,b)=>a[0]-b[0]);
    const total=1+sorted.reduce((n,[,v])=>n+v.words.length,0);
    const data=new Uint32Array(Math.min(MAX_WORDS,Math.ceil(total/WIDTH)*WIDTH));
    // Only rows that may be uploaded or cleared need CPU backing. The
    // GPU texture keeps its full slot capacity, but a normal city uses
    // very few rows; each changed roster used to allocate 1 MiB here.
    const highestRow=sorted.length?(sorted[sorted.length-1][0]>>>10)+1:0;
    const meta=new Uint32Array(Math.max(this.metaRows,highestRow)*WIDTH*4);
    let at=1,rows=0;
    for(const [slot,{b,words}] of sorted){
      if(at+words.length>data.length)break;
      meta.set([(b.x&65535)|((b.z&65535)<<16),bits(b.y),b.w*2|((b.d*2)<<8)|(b.floors<<16),at],slot*4);
      data.set(words,at);at+=words.length;rows=Math.max(rows,(slot>>>10)+1);
    }
    // Clear previous rows too, including buildings that have become empty.
    const uploadRows=Math.max(rows,this.metaRows);
    const identical=same(meta.subarray(0,uploadRows*WIDTH*4),this.metadata.subarray(0,uploadRows*WIDTH*4))&&same(data,this.data);
    this.metadata=meta;this.data=data;this.metaRows=rows;
    return identical?null:{meta:meta.subarray(0,uploadRows*WIDTH*4),words:data,metaRows:uploadRows};
  }
}
