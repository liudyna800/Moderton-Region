import { ModertonEngine, Subject } from './engine';
import { CELL } from './protocol';

type Town = { id:number; name:string; people:number; country:number; x:number; z:number };
type Country = { id:number; name:string; capital:number };

export function atlas(engine: ModertonEngine, look:(x:number,z:number)=>void, town:(id:number)=>void, state:(id:number)=>void) {
  const el = (id:string) => document.getElementById(id)!;
  const panel=el('atlas'), layer=el('layer'), canvas=el('geo') as HTMLCanvasElement, r=engine.renderer;
  let serial=0, controlsBeforeMap: boolean | null = null;
  const search=el('citySearch') as HTMLInputElement;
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
  el('refreshMap').onclick=()=>void refresh();
  // City blocks can grow between founding and capture events.
  window.setInterval(() => {
    if (!document.hidden && enabled() && panel.hidden && engine.speed) void refresh();
  }, 8000);
  const enabled = () => r.politics > 0;
  const close = () => {
    panel.hidden=true;
    if(controlsBeforeMap!==null){
      engine.controls.reset();
      engine.controls.enabled=controlsBeforeMap;
      controlsBeforeMap=null;
    }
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
    const hue=(id:number)=>Math.round((id*222.492+354)%360);
    const places=el('places'), scroll=places.scrollTop;
    places.replaceChildren();
    function row(text:string,fn:()=>void, words:string, color?:string) {
      const b=document.createElement('button');
      b.textContent=text; b.onclick=()=>{if(current()&&!panel.hidden)fn();}; b.dataset.search=words.toLocaleLowerCase('ru');
      if(color) b.style.color=color;
      places.append(b);
    }
    for(const c of countries) {
      const towns=cities.filter(t=>t.country===c.id);
      row('◆  '+c.name,()=>{ close(); void state(c.id); }, [c.name,...towns.map(t=>t.name)].join(' '),'hsl('+hue(c.id)+' 94% 77%)');
      for(const t of towns) row((c.capital===t.id?'★ ':'• ')+t.name+' · '+t.people.toLocaleString('ru'),()=>{
        visit(t.x,t.z); void town(t.id);
      }, c.name+' '+t.name);
    }
    const empty=document.createElement('p'); empty.className='searchEmpty';
    empty.textContent=cities.length?'Ничего не найдено':'Городов пока нет';
    places.append(empty); filterPlaces();
    el('mapStats').textContent='Жителей '+w.population.toLocaleString('ru')+' · Зданий '+w.buildings+' · Компаний '+w.companies;
    places.scrollTop=scroll;
    const scale=Math.max(1,Math.ceil(1152/n));
    canvas.width=canvas.height=n*scale;
    const ctx=canvas.getContext('2d')!;
    ctx.scale(scale,scale);
    const edges=[new Path2D(),new Path2D()], inset=new Path2D();
    for(let i=0;i<grid.length;i++) {
      const x=i%n,z=Math.floor(i/n), c=byId.get(grid[i]), v=r.cells[i];
      ctx.fillStyle=c?'hsl('+hue(c.country)+' 53% '+(44+7*(c.id%3))+'%)':
        (v&255)<=1?'#164460':(v&255)===4?'#285451':'#386862';
      ctx.fillRect(x,z,1,1);
      if(!c) continue;
      if(v&0x5000) {ctx.fillStyle='#ffffff38';ctx.fillRect(x,z,1,1);}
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
      visit(x*CELL,z*CELL);
      const c=byId.get(grid[Math.floor(z)*n+Math.floor(x)]);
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
    panel.hidden=false; toggle(true);
  }, reset:()=>{serial++;search.value='';close();toggle(false);} };
}
