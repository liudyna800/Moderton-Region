/** Opt-in UI for measurements returned by the civilian navigation watchdog. */
type Row = [string, string];
interface WatchdogTotals { tracked: number; stalled: number; localSteps: number; reroutes: number }

const count = (n: unknown): n is number => typeof n === 'number'
  && Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff;
const fields = (raw: unknown): Record<string, unknown> | undefined =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
const number = (n: number): string => n.toLocaleString('ru');

function readTotals(raw: unknown): WatchdogTotals | undefined {
  const data = fields(raw);
  if (!data) return;
  const { tracked, stalled, localSteps, reroutes } = data;
  if (count(tracked) && count(stalled) && stalled <= tracked && count(localSteps) && count(reroutes))
    return { tracked, stalled, localSteps, reroutes };
}

export function watchdogRows(raw: unknown): Row[] | undefined {
  const data = readTotals(raw);
  if (!data) return;
  return [
    ['Пешеходов под наблюдением', number(data.tracked)],
    ['Без продвижения ≥ 5 с', number(data.stalled)],
    ['Шагов при восстановлении', number(data.localSteps)],
    ['Изменений маршрута или цели', number(data.reroutes)],
    ['Как считается', 'Ожидание красного сигнала и разговор на тротуаре не прибавляют время застревания.'],
  ];
}

const stages = ['Обычный режим', 'Локальный обход', 'Поиск другого пути', 'Пересмотр цели', 'Длительная блокировка'];
export function citizenWatchdogRows(raw: unknown): Row[] {
  const data = fields(raw);
  if (!data) return [];
  const { stalledTicks, stage, recoveries } = data;
  if (!count(stalledTicks) || !count(stage) || stage >= stages.length || !count(recoveries)) return [];
  return [
    ['Антизастревание', stages[stage] + (stalledTicks ? ` · ${number(stalledTicks / 10)} с без продвижения` : '')],
    ['Вмешательств', number(recoveries)],
  ];
}
