// Ren logik för filterwidgeten (testas med node widgets/filter/logic.test.mjs).
//
// Ett villkor är { field, op, values }. Värden i samma villkor räcker var för sig (OR), och alla villkor
// måste stämma (AND). StreamBIM:s sökfilter är tvärtom en OR-lista av AND-grupper, { rules: [[…], […]] },
// så villkoren multipliceras ut.

// Fält som inte är egenskaper i grupper. group = grupperingsnyckel i shared/quantities.js (samma kolumn som sökningen ger).
// Våning = StreamBIM:s 'Location~Floor by position': ett värde per objekt, sökbart och färgbart, så att tabell,
// nedborrning och färgning räknar lika. ('Floor Id' kan ge ett objekt flera våningar, Revits nivå är inte sökbar.)
// eqOnly: StreamBIM söker bara "är" på våningen; "har värde" ger 0 och "är inte" svarar som "är" (verifierat i testprojektet).
const FLOOR = { key: 'Location~Floor by position', label: 'Floor', base: { psetName: 'Location', propKey: 'Floor by position' }, group: 'floor', eqOnly: true };
export const FIELDS = {
  '@kind': { key: '@kind', label: 'IFC type', base: { propKey: '@kind' }, group: '@kind' },
  [FLOOR.key]: FLOOR,
  'Floor Id': FLOOR, // äldre sparade vyer
  'Type Name': { key: 'Type Name', label: 'Type name', base: { propKey: 'Type Name' }, group: 'Type Name' },
  'Name': { key: 'Name', label: 'Name', base: { propKey: 'Name' }, group: 'Name' },
};

// 'Grupp~Nyckel' → fält för en egenskap.
export function fieldOf(key) {
  if (FIELDS[key]) return FIELDS[key];
  const i = key.indexOf('~');
  return { key, label: key.slice(i + 1), sub: key.slice(0, i), base: { psetName: key.slice(0, i), propKey: key.slice(i + 1) }, group: key };
}
export const labelOf = (f) => (f.sub ? `${f.label} (${f.sub})` : f.label);

export const OPS = [['=', 'is'], ['!=', 'is not'], ['contains', 'contains'], ['startsWith', 'starts with'],
  ['>', 'greater than'], ['<', 'less than'], ['hasValue', 'has a value']];

// Nytt villkor, eller ett värde till i ett befintligt (samma fält och jämförelse → något av värdena).
export function addCond(conds, field, op, value) {
  const same = conds.find((c) => c.field.key === field.key && c.op === op);
  if (same && op !== 'hasValue') {
    if (!same.values.includes(value)) same.values.push(value);
    return conds;
  }
  return [...conds, { field, op, values: op === 'hasValue' ? [] : [value] }];
}

// universe(c): alla värden fältet har bland de objekt som filtret ändå begränsas till, om de är kända. Då skrivs
// "är A eller B eller … (de flesta)" om till "har värde och är inte X, Y" (en grupp i stället för en per värde),
// så att många ikryssade värden inte ger för många kombinationer.
// BLANK (tom sträng) bland värdena = objekt som saknar värdet ("(Blanks)" i Excel). StreamBIM:s sökning kan inte hitta
// dem: det finns ingen operator för "saknar värde" (verifierat i testprojektet: = '', 'hasNoValue' m.fl. ger 0). Därför:
// "är inte (Blanks)" blir "har värde" (exakt), och "är (Blanks)" utelämnas i sökningen – se approxConds.
export function buildFilter(conds, { buildingId, max = 64, universe }) {
  const rule = (f, op, v) => ({ buildingId, ...f.base, operator: op, ...(op !== 'hasValue' && { propValue: v }) });
  let groups = [[]];
  for (const c0 of conds) {
    let c = c0;
    if (c.values.includes(BLANK)) {
      c = { ...c, values: c.values.filter((v) => v !== BLANK) };
      if (c.op === '!=') groups = groups.map((g) => [...g, rule(c.field, 'hasValue')]); // "!=" kräver redan ett värde
      if (!c.values.length) continue;
    }
    if (c.op === 'hasValue') { groups = groups.map((g) => [...g, rule(c.field, 'hasValue')]); continue; }
    if (!c.values.length) continue;
    const all = c.op === '=' && c.values.length > 1 && !c.field.eqOnly && universe?.(c);
    const rest = all && c.values.every((v) => all.includes(v)) ? all.filter((v) => !c.values.includes(v)) : null;
    if (rest && rest.length < c.values.length) {
      groups = groups.map((g) => [...g, rule(c.field, 'hasValue'), ...rest.map((v) => rule(c.field, '!=', v))]);
      continue;
    }
    // "är inte A eller B" betyder varken A eller B: alla måste gälla.
    if (c.op === '!=') { groups = groups.map((g) => [...g, ...c.values.map((v) => rule(c.field, '!=', v))]); continue; }
    groups = groups.flatMap((g) => c.values.map((v) => [...g, rule(c.field, c.op, v)]));
  }
  groups = groups.filter((g) => g.length);
  if (!groups.length) return null;
  if (groups.length > max) throw new Error(`Too many combinations (${groups.length}). Remove some values.`);
  return { rules: groups };
}

// ---------- utsnitt: filtrera hämtade objekt direkt, som Power BI ----------
// Villkor på exakta värden (är, är inte, har värde) ger samma svar på hämtade objekt som i StreamBIM, eftersom
// värdena kommer från samma sökning. Övriga jämförelser (innehåller, större än …) gör StreamBIM.
export const LOCAL_OPS = new Set(['=', '!=', 'hasValue']);

// Omfånget är det första villkoret som begränsar och alla jämförelser StreamBIM måste göra: de objekten hämtas.
// Resten filtrerar de hämtade objekten utan ny sökning, och räknar om varandras antal direkt.
export function splitConds(conds) {
  const first = conds.find((c) => c.op === 'hasValue' || c.values.length);
  const scope = conds.filter((c) => c === first || (!LOCAL_OPS.has(c.op) && c.values.length));
  return { scope, local: conds.filter((c) => !scope.includes(c)) };
}

// Ett objekts värden för ett fält (objekt från shared/quantities.js prepareRows, nycklar som i sökningen).
export const valuesOf = (o, field) =>
  [o.p[field.key]].flat().filter((v) => v != null && v !== '').map(String);

// "är inte" kräver ett värde, som i StreamBIM: väggar utom Plan 04 = de med värde (1 934) minus Plan 04 (250) = 1 684 (testprojektet).
// BLANK bland värdena: "är" träffar objekt utan värde, "är inte" kräver ett värde (som utan BLANK).
export const BLANK = '';
export function matches(o, c) {
  const vs = valuesOf(o, c.field);
  if (c.op === 'hasValue') return vs.length > 0;
  if (!c.values.length) return true;
  const hit = vs.some((v) => c.values.includes(v)) || (!vs.length && c.values.includes(BLANK));
  return c.op === '!=' ? vs.length > 0 && !hit : hit;
}
export const filterLocal = (objs, conds) => objs.filter((o) => conds.every((c) => matches(o, c)));
// Villkor som StreamBIM:s sökning bara kan återge ungefär: "är (Blanks)" (3D-vyn visar då inte exakt samma objekt).
export const approxConds = (conds) => conds.filter((c) => c.op === '=' && c.values.includes(BLANK));

// Antal per värde för villkoret c, bland objekten som klarar alla *andra* villkor (Power BI:s korsfiltrering).
// Objekt utan värde räknas under BLANK.
export function crossCounts(objs, conds, c) {
  const others = conds.filter((x) => x !== c);
  const out = {};
  for (const o of objs) if (others.every((x) => matches(o, x))) {
    const vs = valuesOf(o, c.field);
    for (const v of vs.length ? vs : [BLANK]) out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

// Egenskaper värda att filtrera eller dela upp på: text med 2–max olika värden, inte ett per objekt.
export function fieldsIn(objs, max = 200) {
  const distinct = new Map();
  for (const o of objs) for (const [k, v] of Object.entries(o.p)) {
    if (!(k in FIELDS) && !k.includes('~')) continue; // GUID, Link, IFC Type (= @kind) …
    for (const s of [v].flat()) if (typeof s === 'string' && s && !Number.isFinite(Number(s))) {
      const set = distinct.get(k) ?? distinct.set(k, new Set()).get(k);
      if (set.size <= max) set.add(s);
    }
  }
  const fields = [...distinct].filter(([, s]) => s.size >= 2 && s.size <= max && s.size < objs.length).map(([k]) => fieldOf(k));
  return fields.filter((f, i) => fields.findIndex((g) => g.key === f.key) === i); // 'Floor Id' = våningsfältet
}

// Sortering som i Excel: tal som tal, text naturligt ('Plan 2' före 'Plan 10'), tomma sist åt båda hållen.
export function compareValues(a, b, dir = 1) {
  const ea = a == null || a === '', eb = b == null || b === '';
  if (ea || eb) return ea - eb;
  return (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })) * dir;
}
export const sortBy = (rows, get, dir = 'asc') =>
  rows.map((o) => [get(o), o]).sort(([a], [b]) => compareValues(a, b, dir === 'asc' ? 1 : -1)).map(([, o]) => o);

// Lägg till ett villkor i varje AND-grupp.
export const and = (filter, rule) => ({ rules: filter.rules.map((g) => [...g, rule]) });

// Värdeindex: { keys: { 'Grupp~Nyckel': { values: { värde: antal } } } } → träffar för en söktext.
// Exakt träff först, sedan värden som börjar med texten, sedan övriga. Inom varje nivå flest objekt först.
export function searchValues(index, text, limit = 8) {
  const t = text.trim().toLowerCase();
  if (!t) return [];
  const hits = [];
  for (const [key, entry] of Object.entries(index?.keys ?? {})) {
    for (const [value, n] of Object.entries(entry.values ?? {})) {
      const v = value.toLowerCase();
      const at = v.indexOf(t);
      if (at < 0) continue;
      hits.push({ key, value, n, rank: v === t ? 0 : at === 0 ? 1 : 2 });
    }
  }
  return hits.sort((a, b) => a.rank - b.rank || b.n - a.n || a.value.localeCompare(b.value, 'sv')).slice(0, limit);
}

// Sparade vyer: villkor, uppdelning, mått och visning som ren data (localStorage), och tillbaka.
// thenBy = andra uppdelningen (matris: kolumner). as = 'chart' eller 'table' (datatabellen),
// table = datatabellens { cols, sort, widths } som ren data.
export const toView = (name, conds, groupBy, { measure = 'count', display = 'donut', max = 8, thenBy = null, as = 'chart', table = null } = {}) =>
  ({ name, conds: conds.map((c) => ({ key: c.field.key, op: c.op, values: [...c.values] })), groupBy: groupBy?.key, thenBy: thenBy?.key ?? null,
    measure, display, max, as, table: table && JSON.parse(JSON.stringify(table)) });
export const fromView = (view) => ({
  conds: view.conds.map((c) => ({ field: fieldOf(c.key), op: c.op, values: [...c.values] })),
  groupBy: view.groupBy ? fieldOf(view.groupBy) : null,
  thenBy: view.thenBy ? fieldOf(view.thenBy) : null,
  as: view.as ?? 'chart',
  table: view.table ?? null,
  measure: view.measure ?? 'count',
  display: view.display === 'share' ? 'donut' : view.display ?? 'donut', // 'share' = äldre namn
  max: view.max ?? 8,
});

// Diagram: de n största, resten ihopslagna till "Other". Ordnade grupper (våningar) behåller ordningen.
export function fold(items, n, { ordered = false, other = 'Other' } = {}) {
  const list = ordered ? [...items] : [...items].sort((a, b) => b.v - a.v);
  if (list.length <= n) return list;
  const keep = ordered ? list.filter((g) => [...items].sort((a, b) => b.v - a.v).slice(0, n - 1).includes(g)) : list.slice(0, n - 1);
  const rest = list.filter((g) => !keep.includes(g));
  return [...keep, { label: other, v: rest.reduce((s, g) => s + g.v, 0), other: true }];
}

// Spara en vy i listan. editing = namnet på vyn som redigeras: den ersätts på sin plats (även om namnet ändrats).
// Annars läggs vyn sist, och en vy med samma namn ersätts. asNew: kräver ett namn som inte finns.
export function putView(list, view, { editing = null, asNew = false } = {}) {
  if (asNew && list.some((v) => v.name === view.name)) throw new Error(`There is already a view called "${view.name}".`);
  const at = !asNew && editing != null ? list.findIndex((v) => v.name === editing) : -1;
  if (at < 0) return [...list.filter((v) => v.name !== view.name), view];
  return list.map((v, i) => (i === at ? view : v)).filter((v, i) => i === at || v.name !== view.name);
}

// ---------- dashboard: ögonblicksbild, förändring och trend ----------
// Ögonblicksbild av en uträknad vy (groups/dims som i shared/quantities.js summarize): totaler per mått, värden per
// grupp, bortfall och enheter. Ren data, sparas med vyn: base (jämförelsepunkt), last (senast uträknad).
// noValue: objekt utan värde för uppdelningen (gruppen '(missing)'/'Unknown floor', eller "No value / other").
const r3 = (v) => Math.round(v * 1000) / 1000;
export function snapshot({ total, groups = [], dims = null, field = null, rest = 0 }, { at = Date.now(), missingLabels = [] } = {}) {
  const ms = ['area', 'length', 'volume'].filter((k) => dims?.[k]);
  return {
    at, field: field?.key ?? null,
    totals: { count: total, ...Object.fromEntries(ms.map((k) => [k, r3(dims[k].total)])) },
    units: Object.fromEntries(ms.map((k) => [k, dims[k].unit])),
    byGroup: Object.fromEntries(groups.map((g) => [g.label, { count: g.n, ...Object.fromEntries(ms.map((k) => [k, r3(dims[k].byGroup[g.label] ?? 0)])) }])),
    missing: Object.fromEntries(ms.map((k) => [k, dims[k].missing.length])),
    noValue: rest + groups.filter((g) => missingLabels.includes(g.label)).reduce((s, g) => s + g.n, 0),
  };
}

// Skillnad nu − då per mått, och per grupp om båda delar upp på samma fält. Grupper som försvunnit räknas som 0 nu.
export function diffSnap(now, base) {
  if (!now || !base) return null;
  const totals = Object.fromEntries(Object.keys(now.totals).filter((k) => k in base.totals).map((k) => [k, r3(now.totals[k] - base.totals[k])]));
  const groups = {};
  if (now.field === base.field) {
    for (const g of new Set([...Object.keys(now.byGroup), ...Object.keys(base.byGroup)])) {
      const a = now.byGroup[g] ?? {}, b = base.byGroup[g] ?? {};
      groups[g] = Object.fromEntries(Object.keys(totals).map((k) => [k, r3((a[k] ?? 0) - (b[k] ?? 0))]));
    }
  }
  return { totals, groups, since: base.at };
}

// Trendpunkter: en ny när värdet ändrats eller den senaste är äldre än 12 h; högst max punkter.
export function addPoint(history = [], at, v, max = 30) {
  const last = history.at(-1);
  if (last && last.v === v && at - last.at < 12 * 3600e3) return history;
  return [...history, { at, v }].slice(-max);
}

// Filtret i klartext för korten: "Floor: Plan 02, Plan 03 +4", "Name contains vägg".
const OP_TEXT = { '=': '', '!=': 'not ', contains: 'contains ', startsWith: 'starts with ', '>': '> ', '<': '< ' };
export const condText = (c, show = (f, v) => v, n = 3) => (c.op === 'hasValue' ? `${labelOf(c.field)}: has a value`
  : `${labelOf(c.field)}: ${OP_TEXT[c.op] ?? ''}${c.values.slice(0, n).map((v) => show(c.field, v)).join(', ')}${c.values.length > n ? ` +${c.values.length - n}` : ''}`);

// Flytta ett element i en lista före eller efter ett annat (korten på dashboarden, kolumner).
export function moveItem(list, from, to, after = false, key = (x) => x) {
  const item = list.find((x) => key(x) === from);
  if (item === undefined || from === to) return list;
  const rest = list.filter((x) => key(x) !== from);
  const i = rest.findIndex((x) => key(x) === to);
  if (i < 0) return list;
  rest.splice(i + (after ? 1 : 0), 0, item);
  return rest;
}

// Förslag på namn: "Dörr, Fönster · Plan 04". show översätter värden (t.ex. IFC-typ till svenska).
export const viewName = (conds, show = (f, v) => v) =>
  conds.map((c) => (c.values.length ? c.values.map((v) => show(c.field, v)).join(', ') : labelOf(c.field))).join(' · ');
