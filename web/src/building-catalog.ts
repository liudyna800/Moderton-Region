/** UI keys are stable even when legacy saves append custom definitions. */
export const BUILDINGS: readonly string[] = [
  'Частный дом', 'Многоэтажка', 'Башня', 'Магазин', 'Ресторан', 'Офис', 'Завод', 'Ферма', 'Шахта', 'ТЭЦ', 'АЭС', 'Больница', 'Школа', 'Пожарная часть', 'Полиция', 'Мэрия', 'Дом правительства', 'Казарма', 'ПВО', 'База дронов', 'Оружейный завод', 'Парк', 'Стройбаза', 'Свалка', 'Кладбище', 'Похоронное бюро', 'Склад стройматериалов', 'Автозавод', 'Автосалон', 'Парковка',
  'Коттедж · 1 этаж', 'Дуплекс · 2 этажа', 'Таунхаусы · 2 этажа', 'Кирпичный дом · 3 этажа', 'Панелька · 5 этажей', 'Панелька · 9 этажей', 'Панелька · 12 этажей', 'ЖК с двором · 5 этажей', 'Современный ЖК · 7 этажей', 'Башня ЖК · 16 этажей', 'Точечная высотка · 18 этажей', 'ЖК «Панорама» · 14 этажей',
];
export const DEFAULT_MOTOR_KINDS = [27, 28, 29] as const;
export const DEFAULT_HOUSING_KINDS = Array.from({ length: 12 }, (_, i) => 30 + i);
export const BUILDING_GROUPS: readonly { label: string; keys: readonly number[] }[] = [
  { label: 'Частные и малоэтажные дома', keys: [0, 30, 31, 32, 33] },
  { label: 'Многоэтажные и панельные дома', keys: [1, 34, 35, 36, 2, 40] },
  { label: 'Жилые комплексы', keys: [37, 38, 39, 41] },
  { label: 'Коммерция и услуги', keys: [3, 4, 5, 28] },
  { label: 'Производство и коммунальные службы', keys: [6, 7, 8, 9, 10, 22, 23, 26, 27] },
  { label: 'Общественные здания и благоустройство', keys: [11, 12, 13, 14, 15, 16, 21, 24, 25, 29] },
  { label: 'Другие здания', keys: [17, 18, 19, 20] },
];
/** A picker entry may differ from the engine's actual kind in migrated worlds. */
export function resolveBuildingKind(key: number, motor: readonly number[] = DEFAULT_MOTOR_KINDS,
  housing: readonly number[] = DEFAULT_HOUSING_KINDS): number | undefined {
  if (!Number.isInteger(key) || key < 0 || key >= BUILDINGS.length) return undefined;
  const kind = key >= 30 ? housing[key - 30] : key >= 27 ? motor[key - 27] : key;
  return Number.isInteger(kind) && kind >= 0 && kind < 256 ? kind : undefined;
}
export function buildingName(building: { kind?: number; style?: number }, motor: readonly number[] = DEFAULT_MOTOR_KINDS,
  housing: readonly number[] = DEFAULT_HOUSING_KINDS): string | undefined {
  const kind = building.kind, style = building.style;
  const home = housing.indexOf(kind ?? -1);
  if (home >= 0 && home < DEFAULT_HOUSING_KINDS.length) return BUILDINGS[30 + home];
  const vehicle = motor.indexOf(kind ?? -1);
  if (vehicle >= 0 && vehicle < DEFAULT_MOTOR_KINDS.length) return BUILDINGS[27 + vehicle];
  // Older saved worlds may describe a transport building by its style rather than its definition ID.
  if (style !== undefined && style >= 27 && style <= 29) return BUILDINGS[style];
  if (kind !== undefined && kind >= 0 && kind < 27) return BUILDINGS[kind];
  return style !== undefined && style >= 0 && style < 27 ? BUILDINGS[style] : undefined;
}
/** A native optgroup picker is keyboard-, touch- and screen-reader-friendly. */
export function fillBuildingPicker(select: HTMLSelectElement, selected: number, motor: readonly number[] = DEFAULT_MOTOR_KINDS,
  housing: readonly number[] = DEFAULT_HOUSING_KINDS): void {
  select.replaceChildren();
  for (const group of BUILDING_GROUPS) {
    const options = document.createElement('optgroup');
    options.label = group.label;
    for (const key of group.keys) {
      if (resolveBuildingKind(key, motor, housing) === undefined) continue;
      const option = document.createElement('option');
      option.value = String(key);
      option.textContent = BUILDINGS[key];
      option.selected = key === selected;
      options.append(option);
    }
    if (options.childElementCount) select.append(options);
  }
}
