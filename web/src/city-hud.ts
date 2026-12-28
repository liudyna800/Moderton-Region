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
