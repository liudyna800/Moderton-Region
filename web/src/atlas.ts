import { ModertonEngine, Subject } from './engine';
import { CELL } from './protocol';

type Town = { id:number; name:string; people:number; country:number; x:number; z:number };
type Country = { id:number; name:string; capital:number };
type DistrictBlock = { bx:number; bz:number; x:number; z:number; zone:number; band:number; planned:number; buildings:number; housing:number; jobs:number };
type Plot = { x:number; z:number; w:number; d:number; zone:number; band:number; occupied:boolean };
type DistrictReport = { city:number; blocks:DistrictBlock[]; plots?:Plot[] };
type DistrictCell = DistrictBlock & { city:number };
type PlotCell = Plot & { city:number; focusX:number; focusZ:number; fallback?:boolean };
type DistrictIndex = { cells:Uint32Array; plots:PlotCell[]; bands:Uint32Array; blocks:DistrictCell[] };
const DISTRICT_TYPES = [
  { label:'', color:'' },
  { label:'Центр', color:'#dabb62' },
  { label:'Жилой', color:'#579cdf' },
  { label:'Коммерческий', color:'#31c9bb' },
  { label:'Промышленный', color:'#d78a70' },
  { label:'Фермерский', color:'#78b750' },
  { label:'Пригородный', color:'#ac91d0' },
  { label:'Смешанный', color:'#a0aab9' }
] as const;
const DISTRICT_BANDS = ['','Центр','Внутренний пояс','Окраины'] as const;
const DISTRICT_SUBJECT=Subject.Districts; // Append-only simulation describe protocol.
const BLOCK_CELLS=8;
const vacantColor=DISTRICT_TYPES.map(({color})=>color?(
  '#'+[1,3,5].map(i=>Math.round(parseInt(color.slice(i,i+2),16)*.5+parseInt('163045'.slice(i-1,i+1),16)*.5).toString(16).padStart(2,'0')).join('')
):'');
const validZone=(zone:number)=>Number.isInteger(zone)&&zone>=1&&zone<DISTRICT_TYPES.length;
const validBand=(band:number)=>Number.isInteger(band)&&band>=1&&band<DISTRICT_BANDS.length;

/** Rasterize actual municipal blocks, not distance circles. The generator
 * shares edge streets between neighboring blocks; give each core its own
 * cells first, then assign any remaining outer edge streets for belt
 * boundaries. Plot colors use only separately reported eligible parcels. */
function districtIndex(n:number, grid:Uint16Array, terrain:Uint32Array, reports:(DistrictReport|null)[], cities:Town[]):DistrictIndex {
  const cells=new Uint32Array(n*n), bands=new Uint32Array(n*n), blocks:DistrictCell[]=[], plots:PlotCell[]=[];
  const owners=new Set(cities.map(c=>c.id));
  const validAt=(x:number,z:number)=>Number.isFinite(x)&&Number.isFinite(z)&&x>=0&&z>=0&&x<n*CELL&&z<n*CELL;
  for(const report of reports) {
    if(!report || !owners.has(report.city) || !Array.isArray(report.blocks)) continue;
    const owner=report.city, cityBlocks:DistrictCell[]=[];
    for(const block of report.blocks) {
      if(!block || !Number.isInteger(block.bx) || !Number.isInteger(block.bz) ||
         !validAt(block.x,block.z) || !validZone(block.zone) || !validBand(block.band)) continue;
      cityBlocks.push({...block,city:report.city});
    }
    blocks.push(...cityBlocks);
    // Older API responses may have only blocks. Keep a deliberately muted
    // interior-block preview in that case, never infer a plot on a street.
    // An explicit empty plots array means the city really has no plots.
    const legacy=!Array.isArray(report.plots);
    const source=Array.isArray(report.plots)?report.plots:cityBlocks.map(b=>({
      x:b.x-(BLOCK_CELLS/2-1)*CELL,z:b.z-(BLOCK_CELLS/2-1)*CELL,
      w:BLOCK_CELLS-1,d:BLOCK_CELLS-1,zone:b.zone,band:b.band,occupied:false
    }));
    function assignPlot(p:Plot, fallback:boolean) {
      if(!p || !validAt(p.x,p.z) || !validZone(p.zone) || !validBand(p.band) ||
         typeof p.occupied!=='boolean' || !Number.isInteger(p.w) || !Number.isInteger(p.d) ||
         p.w<1 || p.d<1 || p.w>n || p.d>n || !Number.isInteger(p.x/CELL) || !Number.isInteger(p.z/CELL)) return;
      const x0=p.x/CELL,z0=p.z/CELL,mx=x0+p.w/2,mz=z0+p.d/2,id=plots.length+1;
      let best=Infinity, focusX=0, focusZ=0;
      for(let z=z0;z<Math.min(n,z0+p.d);z++) for(let x=x0;x<Math.min(n,x0+p.w);x++) {
        const i=z*n+x,v=terrain[i];
        // Reconcile possibly changed street/territory data in this snapshot;
        // unknown/foreign/water and road tiles must remain unzoned.
        if(cells[i]||grid[i]!==owner+1||(v&255)<=1||(v&0x1000)||fallback&&(v&0x4000)) continue;
        cells[i]=id;
        const distance=(x+.5-mx)**2+(z+.5-mz)**2;
        if(distance<best) {best=distance;focusX=(x+.5)*CELL;focusZ=(z+.5)*CELL;}
      }
      if(best<Infinity) plots.push({...p,city:owner,focusX,focusZ,fallback});
    }
    // Real occupied footprints win if contradictory records ever overlap.
    for(const p of source) if(p?.occupied===true) assignPlot(p,false);
    for(const p of source) if(p?.occupied!==true) assignPlot(p,legacy);
  }
  function assignBand(block:DistrictCell, id:number, boundary:boolean) {
    const x0=Math.floor(block.x/CELL - BLOCK_CELLS/2), z0=Math.floor(block.z/CELL - BLOCK_CELLS/2);
    for(let z=Math.max(0,z0);z<=Math.min(n-1,z0+BLOCK_CELLS);z++)
      for(let x=Math.max(0,x0);x<=Math.min(n-1,x0+BLOCK_CELLS);x++) {
        if(boundary!==(x===x0+BLOCK_CELLS || z===z0+BLOCK_CELLS)) continue;
        const i=z*n+x;
        if(grid[i]===block.city+1 && !bands[i]) bands[i]=id;
      }
  }
  blocks.forEach((b,i)=>assignBand(b,i+1,false));
  blocks.forEach((b,i)=>assignBand(b,i+1,true));
  return {cells,plots,bands,blocks};
}

export function atlas(engine: ModertonEngine, look:(x:number,z:number)=>void, town:(id:number)=>void, state:(id:number)=>void, onVisibility?: (open:boolean)=>void) {
  const el = (id:string) => document.getElementById(id)!;
  const panel=el('atlas'), layer=el('layer'), canvas=el('geo') as HTMLCanvasElement, r=engine.renderer;
  let serial=0, controlsBeforeMap: boolean | null = null, districts=false;
  const territoryMode=el('territoryMode'), districtMode=el('districtMode'), legend=el('districtLegend');
  function mode(on:boolean, refreshNow=true) {
    const changed=districts!==on;
    districts=on;
    territoryMode.setAttribute('aria-pressed',String(!on));
    districtMode.setAttribute('aria-pressed',String(on));
    legend.hidden=!on;
    el('sheet').dataset.mapMode=on?'districts':'territories';
    search.placeholder=on?'Город или тип участка':'Найти город или страну';
    search.setAttribute('aria-label',on?'Поиск города, страны или типа участка':'Поиск города или страны');
    if(changed && refreshNow && !panel.hidden) void refresh();
  }
  const search=el('citySearch') as HTMLInputElement;
  mode(false,false);
  function filterPlaces() {
    const query=search.value.trim().toLocaleLowerCase('ru');
    let matches=0;
    for(const b of el('places').querySelectorAll<HTMLButtonElement>('button')) {
      b.hidden=!!query && !(b.dataset.search ?? '').includes(query);
      if(!b.hidden) matches++;
    }
    const empty=el('places').querySelector<HTMLElement>('.searchEmpty');
    if(empty) empty.hidden=matches>0;
  }
  search.oninput=filterPlaces;
  territoryMode.onclick=()=>mode(false);
  districtMode.onclick=()=>mode(true);
  el('refreshMap').onclick=()=>void refresh();
  // City blocks can grow between founding and capture events.
  window.setInterval(() => {
    if (!document.hidden && enabled() && panel.hidden && engine.speed) void refresh();
  }, 8000);
  const enabled = () => r.politics > 0;
  const close = () => {
    const wasOpen = !panel.hidden;
    panel.hidden=true;
    if(controlsBeforeMap!==null){
      engine.controls.reset();
      engine.controls.enabled=controlsBeforeMap;
      controlsBeforeMap=null;
    }
    if (wasOpen) onVisibility?.(false);
  };
  const visit = (x:number,z:number) => { close(); look(x,z); };
  function toggle(on:boolean) {
    r.politics=Number(on);
    layer.setAttribute('aria-pressed',String(on));
    el('show').textContent=on?'Скрыть границы в мире':'Показать границы в мире';
    if(on) void refresh();
  }
  async function refresh() {
    const token=++serial, n=r.size;
    if(!engine.active || !n || (panel.hidden && !enabled())) return;
    if(!panel.hidden){
      // Until new data arrives, the previous map is only a visual preview.
      // Its city IDs and positions may no longer describe the live world.
      canvas.onclick=null;
      for(const b of el('places').querySelectorAll<HTMLButtonElement>('button')) b.disabled=true;
      el('mapStats').textContent='Обновляю карту…';
    }
    try {
      await refreshWorld(token,n);
    } catch (e) {
      // Resetting a worker rejects its pending requests. Old requests must
      // not interrupt the next world or leave the atlas stuck on loading.
      if(token!==serial || n!==r.size || panel.hidden) return;
      el('mapStats').textContent='Не удалось обновить карту. Нажми ↻ для повтора.';
      console.error(e);
    }
  }
  async function refreshWorld(token:number,n:number) {
    const districtView=districts;
    const current=()=>token===serial && n===r.size;
    const grid=new Uint16Array(await engine.describe(Subject.Territories));
    if(!current()) return;
    if(grid.length!==n*n) throw new Error('Неполные данные карты');
    r.setTerritories(grid);
    if(panel.hidden) return;
    const w=await engine.describe(Subject.World);
    if(!current() || panel.hidden) return;
    const [cityRows,countryRows]:[(Town|null)[],(Country|null)[]]=await Promise.all([
      Promise.all(w.cities.map((i:number)=>engine.describe(Subject.City,i))),
      Promise.all(w.countries.map((i:number)=>engine.describe(Subject.Country,i)))
    ]);
    if(!current() || panel.hidden) return;
    const cities = cityRows.filter((c): c is Town => c !== null), countries = countryRows.filter((c): c is Country => c !== null);
    const byId=new Map(cities.map(c=>[c.id+1,c]));
    // Only query the additional report when the player requests this layer.
    // The same serial guards the district response across toggles and reset.
    let index:DistrictIndex|null=null;
    if(districtView) {
      const reports=await Promise.all(cities.map(c=>engine.describe(DISTRICT_SUBJECT,c.id) as Promise<DistrictReport|null>));
      if(!current() || panel.hidden) return;
      index=districtIndex(n,grid,r.cells,reports,cities);
    }
    const byCity=new Map<number,Map<number,PlotCell[]>>();
    if(index) for(const block of index.plots) {
      let zones=byCity.get(block.city);
      if(!zones) byCity.set(block.city,zones=new Map());
      let group=zones.get(block.zone);
      if(!group) zones.set(block.zone,group=[]);
      group.push(block);
    }
    const hue=(id:number)=>Math.round((id*222.492+354)%360);
    const places=el('places'), scroll=places.scrollTop;
    places.replaceChildren();
    function row(text:string,fn:()=>void, words:string, color?:string, district=false) {
      const b=document.createElement('button');
      b.textContent=text; b.onclick=()=>{if(current()&&!panel.hidden)fn();}; b.dataset.search=words.toLocaleLowerCase('ru');
      if(color) b.style.color=color;
      if(district) b.className='districtPlace';
      places.append(b);
    }
    for(const c of countries) {
      const towns=cities.filter(t=>t.country===c.id);
      row('◆  '+c.name,()=>{ close(); void state(c.id); }, [c.name,...towns.map(t=>t.name)].join(' '),'hsl('+hue(c.id)+' 94% 77%)');
      for(const t of towns) {
        row((c.capital===t.id?'★ ':'• ')+t.name+' · '+t.people.toLocaleString('ru'),()=>{
          visit(t.x,t.z); void town(t.id);
        }, c.name+' '+t.name);
        const zones=byCity.get(t.id);
        if(!zones) continue;
        for(let zone=1;zone<DISTRICT_TYPES.length;zone++) {
          const blocks=zones.get(zone);
          if(!blocks?.length) continue;
          const info=DISTRICT_TYPES[zone];
          const bands=Array.from(new Set(blocks.map(b=>b.band))).sort().map(b=>DISTRICT_BANDS[b]);
          // Jump to a real representative parcel, never to an empty mean
          // point falling on another zone or outside the municipality.
          const mx=blocks.reduce((sum,b)=>sum+b.focusX,0)/blocks.length,
                mz=blocks.reduce((sum,b)=>sum+b.focusZ,0)/blocks.length;
          const block=blocks.reduce((best,b)=>(b.focusX-mx)**2+(b.focusZ-mz)**2<(best.focusX-mx)**2+(best.focusZ-mz)**2?b:best);
          const fallback=blocks.every(b=>b.fallback), occupied=blocks.filter(b=>b.occupied).length;
          row('▰ '+info.label+' · '+blocks.length+(fallback?' кв.':' уч. · '+(blocks.length-occupied)+' своб.')+' · '+bands.join(' / '),()=>{
            visit(block.focusX,block.focusZ); void town(t.id);
          },[c.name,t.name,info.label,...bands, zone===6?'пригород окраинная жилая застройка':''].join(' '),info.color,true);
        }
      }
    }
    const empty=document.createElement('p'); empty.className='searchEmpty';
    empty.textContent=cities.length?'Ничего не найдено':'Городов пока нет';
    places.append(empty); filterPlaces();
    el('mapStats').textContent='Жителей '+w.population.toLocaleString('ru')+' · Зданий '+w.buildings+' · Компаний '+w.companies+
      (index?' · Участков '+index.plots.filter(p=>!p.fallback).length:'');
    places.scrollTop=scroll;
    const scale=Math.max(1,Math.ceil(1152/n));
    canvas.width=canvas.height=n*scale;
    const ctx=canvas.getContext('2d')!;
    ctx.scale(scale,scale);
    const edges=[new Path2D(),new Path2D()], inset=new Path2D();
    const districtEdges=new Path2D(), bandEdges=new Path2D();
    for(let i=0;i<grid.length;i++) {
      const x=i%n,z=Math.floor(i/n), c=byId.get(grid[i]), v=r.cells[i];
      const plot=index?.plots[(index.cells[i]||0)-1];
      const block=index?.blocks[(index.bands[i]||0)-1];
      const ground=(v&255)<=1?'#164460':(v&255)===4?'#285451':'#386862';
      ctx.fillStyle=c?(index?(plot?(plot.occupied?DISTRICT_TYPES[plot.zone].color:vacantColor[plot.zone]):(v&255)<=1?ground:'#364556'):
        'hsl('+hue(c.country)+' 53% '+(44+7*(c.id%3))+'%)'):ground;
      ctx.fillRect(x,z,1,1);
      if(!c) continue;
      if(index) {
        if(v&0x1000) {ctx.fillStyle='#15293eaa';ctx.fillRect(x,z,1,1);}
        else if(!plot && v&0x4000) {ctx.fillStyle='#ffffff25';ctx.fillRect(x,z,1,1);}
        // Outline each actual parcel even when two adjacent plots have
        // identical use. Separate dashed lines show geographic belts.
        if(plot) {
          const outline=(j:number,a:number,b:number,u:number,v:number,forward:boolean)=>{
            const other=index.cells[j]||0;
            if(other!==index.cells[i] && (!other||forward)) {districtEdges.moveTo(a,b);districtEdges.lineTo(u,v);}
          };
          outline(x?i-1:-1,x,z,x,z+1,false);
          outline(x<n-1?i+1:-1,x+1,z,x+1,z+1,true);
          outline(i-n,x,z,x+1,z,false);
          outline(i+n,x,z+1,x+1,z+1,true);
        }
        if(block) {
          const boundary=(j:number,a:number,b:number,u:number,v:number)=>{
            if(grid[j]!==grid[i]) return;
            const other=index.blocks[(index.bands[j]||0)-1];
            if(other && other.band!==block.band) {bandEdges.moveTo(a,b);bandEdges.lineTo(u,v);}
          };
          if(x<n-1) boundary(i+1,x+1,z,x+1,z+1);
          if(z<n-1) boundary(i+n,x,z+1,x+1,z+1);
        }
      }else if(v&0x5000) {ctx.fillStyle='#ffffff38';ctx.fillRect(x,z,1,1);}
      const edge=(j:number,a:number,b:number,u:number,v:number)=>{
        if(grid[j]===grid[i]) return;
        const same=byId.get(grid[j])?.country===c.country;
        if(same && j<i) return;
        // An isolated city shares its whole perimeter with the country.
        // Offset its municipal line towards the occupied cell.
        if(!same) {
          const dx=a===u?(x+.5-a)*1.25:0, dz=b===v?(z+.5-b)*1.25:0;
          inset.moveTo(a+dx,b+dz);inset.lineTo(u+dx,v+dz);
        }
        const path=edges[Number(!same)];
        path.moveTo(a,b);path.lineTo(u,v);
      };
      edge(x?i-1:-1,x,z,x,z+1);edge(x<n-1?i+1:-1,x+1,z,x+1,z+1);
      edge(i-n,x,z,x+1,z);edge(i+n,x,z+1,x+1,z+1);
    }
    if(index) {
      ctx.lineWidth=.20;ctx.strokeStyle='#0e3049b0';ctx.stroke(districtEdges);
      ctx.lineWidth=.28;ctx.strokeStyle='#ffffffcb';ctx.setLineDash([.9,.8]);ctx.stroke(bandEdges);ctx.setLineDash([]);
    }
    ctx.lineWidth=n*.004;ctx.strokeStyle='#92ffff';ctx.stroke(edges[0]);
    ctx.strokeStyle='#132738';ctx.lineWidth=n*.009;ctx.stroke(edges[1]);
    ctx.strokeStyle='#ffdb85';ctx.lineWidth=n*.004;ctx.stroke(edges[1]);
    ctx.strokeStyle='#92ffff';ctx.lineWidth=n*.003;
    ctx.stroke(inset);
    const font=n*.032;
    ctx.font='bold '+font+'px sans-serif';ctx.textAlign='center';ctx.lineWidth=font*.24;
    ctx.strokeStyle='#0d2036';ctx.fillStyle='white';
    const labels:number[][]=[];
    for(const c of cities.sort((a,b)=>b.people-a.people)) {
      const x=c.x/CELL,z=c.z/CELL;
      ctx.beginPath();ctx.arc(x,z,font*.36,0,Math.PI*2);ctx.stroke();ctx.fill();
      const half=ctx.measureText(c.name).width/2, u=Math.max(half+1,Math.min(n-half-1,x));
      for(const y of [z-font*.7,z+font*1.55]) {
        if(y<font||y>n||labels.some(([a,b,h])=>Math.abs(a-u)<half+h+1 && Math.abs(b-y)<font*1.3)) continue;
        ctx.strokeText(c.name,u,y);ctx.fillText(c.name,u,y);labels.push([u,y,half]);break;
      }
    }
    canvas.onclick=e=>{
      if(!current() || panel.hidden) return;
      const box=canvas.getBoundingClientRect();
      if(!(box.width > 0 && box.height > 0)) return;
      const x=(e.clientX-box.left)*n/box.width,z=(e.clientY-box.top)*n/box.height;
      if(!(x >= 0 && z >= 0 && x < n && z < n)) return;
      const cell=Math.floor(z)*n+Math.floor(x), plot=index?.plots[(index.cells[cell]||0)-1];
      visit(plot?.focusX??x*CELL,plot?.focusZ??z*CELL);
      const c=byId.get(grid[cell]);
      if(c) void town(c.id);
    };
  }
  layer.onclick=()=>toggle(!enabled());
  el('dismiss').onclick=close;
  el('show').onclick=()=>{toggle(!enabled());close();};
  panel.onclick=e=>{if(e.target===panel) close();};
  window.addEventListener('keydown',e=>{if(e.key==='Escape') close();});
  return { refresh, open:()=>{
    // Never make stale city rows clickable during the asynchronous refresh.
    el('places').replaceChildren(); el('mapStats').textContent='Обновляю карту…'; canvas.onclick=null;
    if(controlsBeforeMap===null) controlsBeforeMap=engine.controls.enabled;
    engine.controls.reset();
    engine.controls.enabled=false;
    if(document.pointerLockElement===engine.canvas) document.exitPointerLock();
    const knob=document.getElementById('knob'); if(knob) knob.style.transform='';
    // Reading the atlas must not switch the playfield into political picking
    // mode. Only the explicit border buttons change the world overlay.
    panel.hidden=false; onVisibility?.(true); void refresh();
  }, reset:()=>{serial++;search.value='';close();mode(false,false);toggle(false);} };
}
