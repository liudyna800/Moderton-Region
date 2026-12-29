/** Compact summaries of the existing live civilian simulation. No world mutations. */
export interface Metric { label: string; value: string; fraction: number }
const n = (v: number): string => Math.round(v).toLocaleString('ru');
const fraction = (v: number): number => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
const ratio = (a: number, b: number): number => b > 0 ? fraction(a / b) : 1;
const percent = (v: number): string => `${Math.round(fraction(v)*100)}%`;
const meter = (label: string, v: number, value = percent(v)): Metric => ({ label, value, fraction: fraction(v) });
export function citizenMetrics(p: { health: number; energy: number; hunger: number; hygiene?: number; joy: number }): Metric[] {
  return [meter('Здоровье', p.health), meter('Энергия', p.energy), meter('Сытость', 1-p.hunger), meter('Гигиена', p.hygiene ?? 1), meter('Настроение', p.joy)];
}
export function cityMetrics(c: { people: number; adults: number; homeless: number; jobless: number; housing: number; jobs: number; mood: number; supply: number; demand: number }): Metric[] {
  const housed = Math.max(0,c.people-c.homeless), employed = Math.max(0,c.adults-c.jobless);
  return [
    meter('Обеспечены жильём', ratio(housed,c.people), `${n(housed)} / ${n(c.people)}`),
    meter('Трудоустроены', ratio(employed,c.adults), `${n(employed)} / ${n(c.adults)}`),
    meter('Электроснабжение', ratio(c.supply,c.demand), `${n(c.supply)} / ${n(c.demand)} кВт`),
    meter('Настроение', c.mood),
  ];
}
export function buildingMetrics(b: { integrity: number; progress: number; workers: number; onDuty: number }): Metric[] {
  return [meter('Целостность', b.integrity), ...(b.progress < 1 ? [meter('Готовность', b.progress)] : []),
    ...(b.workers > 0 ? [meter('Сотрудники на смене', ratio(b.onDuty,b.workers), `${n(b.onDuty)} / ${n(b.workers)}`)] : [])];
}
export function cityMarket(c: { stock: number[]; price: number[]; market: number; housing: number; jobs: number }): [string,string][] {
  // Civilian goods only; indices mirror catalog.rs.
  const goods = [[0,'Продукты'],[1,'Товары'],[2,'Стройматериалы'],[3,'Топливо'],[5,'Услуги']] as const;
  return [['Средства рынка', n(c.market)], ['Мест в жилье',n(c.housing)], ['Рабочих мест',n(c.jobs)], ...goods.flatMap(([k,label]): [string,string][] =>
    [[label+' · запас',n(c.stock[k] ?? 0)], [label+' · цена', (c.price[k] ?? 0).toLocaleString('ru',{maximumFractionDigits:2})]])];
}

/** Civilian district codes are shared with districts.rs and atlas. */
export const DISTRICT_NAMES: Readonly<Record<number,string>> = {
  1:'Центральные участки', 2:'Жилые участки', 3:'Коммерческие участки',
  4:'Промышленные участки', 5:'Фермерские участки',
  6:'Окраинные жилые участки', 7:'Смешанные участки',
};
export const DISTRICT_BANDS: Readonly<Record<number,string>> = {
  1:'Центр города', 2:'Внутренний пояс', 3:'Окраины',
};
export interface DistrictBlock {
  bx: number; bz: number; x: number; z: number;
  zone: number; band: number; planned: number;
  buildings: number; housing: number; jobs: number;
}
export interface DistrictSummary {
  zone: number; blocks: number; buildings: number; housing: number;
  jobs: number; residents: number;
}
export interface DistrictPlot {
  /** World metres to north-west corner; width and depth in map cells. */
  x:number; z:number; w:number; d:number; zone:number; band:number; occupied:boolean;
}
export interface DistrictReport {
  city: number; blocks: DistrictBlock[]; districts: DistrictSummary[]; plots:DistrictPlot[];
}
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const scalar = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const zoneCode = (v: unknown): v is number => count(v) && v >= 1 && v <= 7;
const bandCode = (v: unknown): v is number => count(v) && v >= 1 && v <= 3;

/** Reject malformed/old-engine replies rather than display a fake empty district. */
export function readDistrictReport(raw: unknown, city: number): DistrictReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const report=raw as DistrictReport;
  if (report.city !== city || !Array.isArray(report.blocks) || !Array.isArray(report.districts) || !Array.isArray(report.plots)) return null;
  const seenBlocks=new Set<string>(),seenZones=new Set<number>();
  for (const b of report.blocks) {
    if (!b || !Number.isSafeInteger(b.bx) || !Number.isSafeInteger(b.bz) ||
      !scalar(b.x) || !scalar(b.z) || b.x < 0 || b.z < 0 ||
      !zoneCode(b.zone) || !bandCode(b.band) || !zoneCode(b.planned) ||
      ![b.buildings,b.housing,b.jobs].every(count)) return null;
    const key=b.bx+':'+b.bz;
    if (seenBlocks.has(key)) return null;
    seenBlocks.add(key);
  }
  for (const d of report.districts) {
    if (!d || !zoneCode(d.zone) || ![d.blocks,d.buildings,d.housing,d.jobs,d.residents].every(count) ||
        seenZones.has(d.zone)) return null;
    seenZones.add(d.zone);
  }
  const seenPlots=new Set<string>();
  for (const p of report.plots) {
    if (!p || !scalar(p.x) || !scalar(p.z) || p.x<0 || p.z<0 ||
        !count(p.w) || p.w<1 || !count(p.d) || p.d<1 ||
        !zoneCode(p.zone) || !bandCode(p.band) || typeof p.occupied!=='boolean') return null;
    const key=p.x+':'+p.z;
    if(seenPlots.has(key))return null;
    seenPlots.add(key);
  }
  return report;
}
type DistrictRow=[string,string];
export function districtBandRows(plots: readonly {band:number}[]): DistrictRow[] {
  const countByBand=[0,0,0];
  for (const b of plots) countByBand[b.band-1]++;
  return countByBand.map((v,i)=>[DISTRICT_BANDS[i+1],n(v)]);
}
export function districtOverviewRows(report: DistrictReport): DistrictRow[] {
  const sum=(key:'buildings'|'housing'|'jobs'|'residents')=>report.districts.reduce((v,d)=>v+d[key],0);
  const groups=Array.from({length:8},()=>({total:0,free:0}));
  let vacant=0;
  for (const p of report.plots) {
    groups[p.zone].total++;
    if(!p.occupied){groups[p.zone].free++;vacant++;}
  }
  return [
    ['Участков',n(report.plots.length)],
    ['Застроено',n(report.plots.length-vacant)],['Свободно',n(vacant)],
    ...districtBandRows(report.plots),
    ['Гражданских зданий в кварталах',n(sum('buildings'))],
    ['Жителей с домом в кварталах',n(sum('residents'))],
    ['Мест в жилье',n(sum('housing'))],
    ['Рабочих мест',n(sum('jobs'))],
    ...Object.keys(DISTRICT_NAMES).map((key):DistrictRow=>{
      const g=groups[Number(key)];
      return [DISTRICT_NAMES[Number(key)],n(g.total)+' · своб. '+n(g.free)];
    }),
  ];
}
export function districtDetailsRows(plots: readonly DistrictPlot[]): DistrictRow[] {
  const vacant=plots.filter(p=>!p.occupied).length;
  return [
    ['Участков',n(plots.length)],['Застроено',n(plots.length-vacant)],['Свободно',n(vacant)],
    ...districtBandRows(plots),
  ];
}
export function districtPlotCenter(p: DistrictPlot, cell:number): [number,number] {
  return [p.x+p.w*cell/2,p.z+p.d*cell/2];
}
/** Bounded, deterministic list of genuine individual parcels, not town districts. */
export function districtPage(report: DistrictReport, zone: number, requested: number, pageSize = 8) {
  const plots=report.plots.filter(p=>p.zone===zone)
    .sort((a,b)=>a.band-b.band || a.z-b.z || a.x-b.x);
  const size=Number.isSafeInteger(pageSize)&&pageSize>0?pageSize:8;
  const pages=Math.max(1,Math.ceil(plots.length/size));
  const page=Math.max(0,Math.min(Number.isFinite(requested)?Math.floor(requested):0,pages-1));
  // Choose a genuine parcel near the group centroid, never the empty
  // midpoint between parcels or a place in a neighbouring city.
  const mx=plots.reduce((s,b)=>s+b.x,0)/Math.max(1,plots.length);
  const mz=plots.reduce((s,b)=>s+b.z,0)/Math.max(1,plots.length);
  const representative=plots.reduce<DistrictPlot|undefined>((best,b)=>
    !best || (b.x-mx)**2+(b.z-mz)**2<(best.x-mx)**2+(best.z-mz)**2?b:best,undefined);
  return {plots, visible:plots.slice(page*size,(page+1)*size),page,pages,representative};
}

/** Read-only municipal road queue. Active means next reachable candidate,
 * not a crew already performing the work at that point. */
export interface RoadworkPlot { cell:number; x:number; z:number; active:boolean }
export interface RoadworkReport {
  city:number; pending:number; completed:number; plots:RoadworkPlot[];
}
export function readRoadworkReport(raw:unknown, city:number):RoadworkReport|null {
  if(!raw || typeof raw!=='object') return null;
  const report=raw as RoadworkReport;
  if(report.city!==city || !count(report.pending) || !count(report.completed) ||
    !Array.isArray(report.plots) || report.plots.length>report.pending) return null;
  const seen=new Set<number>(); let active=0;
  for(const p of report.plots) {
    if(!p || !count(p.cell) || seen.has(p.cell) || !scalar(p.x) || !scalar(p.z) ||
       p.x<0 || p.z<0 || typeof p.active!=='boolean') return null;
    seen.add(p.cell); active+=Number(p.active);
    if(active>1) return null;
  }
  return report;
}
export function roadworkTarget(report:RoadworkReport, activeOnly=false):RoadworkPlot|undefined {
  return report.plots.find(p=>p.active) ?? (activeOnly?undefined:report.plots[0]);
}
export function roadworkRows(report:RoadworkReport):[string,string][] {
  const next=roadworkTarget(report,true);
  return [
    ['В очереди',n(report.pending)],
    ['Построено в текущем проекте',n(report.completed)],
    ['Следующий участок',next?'Доступен':report.pending?'Ожидает доступа':'Нет очереди'],
  ];
}
