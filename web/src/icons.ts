// All dock glyphs use a 24-unit grid.
const paths: Record<string,string> = {
  dispatch:"M2 5h12v13H9m-6 0H2V5m12 4h5l3 5v4h-2m-6 0h2M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0m11 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0M6 10h4M8 8v4",
  hand:'M5 13V8a2 2 0 0 1 4 0v4-8a2 2 0 0 1 4 0v8-6a2 2 0 0 1 4 0v6-3a2 2 0 0 1 4 0v6q0 7-7 7h-3q-3 0-5-3l-4-6q0-3 3 0Z',
  found:'M3 21V9h8v12M11 21V3h10v18ZM6 13h2m-2 4h2m7-10h2m-2 4h2m-2 4h2',
  land:'M2 20 10 4l5 10 3-5 5 11ZM6 12l4-2 3 2',
  harm:'M14 2 4 14h7l-1 8 10-13h-7Z',
  states:'M2 5l7-3 6 3 7-3v17l-7 3-6-3-7 3ZM9 2v17m6-14v17',
  views:'M2 7h5l2-3h6l2 3h5v13H2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  layer:'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  open:'M4 6h16M4 12h16M4 18h16',
  country:'M5 22V3q4-2 8 0t8 0v10q-4 2-8 0t-8 0',
  build:'M2 11l10-9 10 9M5 9v12h14V9m-9 12v-7h4v7',
  road:'M7 2 2 22M17 2l5 20M12 3v3m0 4v4m0 4v3',
  remove:'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  raise:'M4 13l8-8 8 8M12 5v16',
  lower:'M4 11l8 8 8-8M12 19V3',
  grass:'M2 10q7 3 8 11Q9 7 17 3l-3 15 8-9-5 12H6Z',
  forest:'M12 2 4 13h4l-5 6h18l-5-6h4ZM12 19v3',
  sand:'M2 20q5-16 13-6l7 6ZM19 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  blast:'M12 2l2 6 7-4-4 8 5 5-7-1-3 6-3-6-7 1 5-5-4-8 7 4Z',
  missile:'M6 13Q13 2 22 2q0 9-11 16ZM7 17l-4 4M5 10H2l6-5 4 1m2 13v3l5-6-1-4',
  pilot:'M9 10h6l4-4m-10 4L5 6m4 8-4 4m10-4 4 4M9 10v4h6v-4M2 5h6m8 0h6M2 19h6m8 0h6',
  drone:'M12 2 2 18l10-4 10 4ZM12 14v7',
  fire:'M10 2Q23 12 18 19a8 8 0 0 1-13-9l3 4q5-4 2-12Z',
  dark:'M12 2v10M7 6a9 9 0 1 0 10 0',
  pixel:'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z',
  free:'M2 7l10-5 10 5v10l-10 5-10-5ZM2 7l10 5 10-5M12 12v10',
  person:'M17 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0M3 22q1-8 9-8t9 8Z'
};
paths.pioneers=paths.person;paths.city=paths.found;paths.iso=paths.layer;
export function decorate(b:HTMLButtonElement) {
  const key=b.dataset.group||b.dataset.tool||b.dataset.mode||b.id;
  b.insertAdjacentHTML('afterbegin',`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[key]}"/></svg>`);
}
