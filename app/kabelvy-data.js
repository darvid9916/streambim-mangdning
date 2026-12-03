// Kabelvyns data: kablar och apparater per system, central och grupp (test: kabelvy-data.test.mjs).
// Allt kommer live ur StreamBIM. Kablarna (Cable carrier segment, "Kabel3D") och apparaterna har egenskaperna
// BIP~Central (eller _EL_Prod~Matas från), BIP~Grupp, BIP~System och BIP~Kabeltyp.

// Systemkoder → namn. ponytail: testprojektet; okända koder visas med koden. Gör konfigurerbart per projekt vid behov.
export const SYSTEMS = { E631: 'Belysning', E632: 'Kraft', E640: 'Tele', E644: 'Utrymningslarm', E646: 'Brandlarm', E647: 'Data' };

const first = (p, keys) => { for (const k of keys) { const v = p[k]; if (v != null && v !== '') return String(v); } return null; };
export const centralOf = (p) => first(p, ['BIP~Central', '_EL_Prod~Matas från']);
export const groupOf = (p) => first(p, ['BIP~Grupp', '_EL_Prod~Grupp']);
export const systemOf = (p) => first(p, ['BIP~System', '_EL_Prod~System']);
export const cableTypeOf = (p) => first(p, ['BIP~Kabeltyp', '_EL_Prod~Kabeltyp']);
export const productOf = (p) => first(p, ['_EL_Prod~Produkt', 'BIP~Typ', 'BIP~Familj']) ?? 'Apparat';
// Kort namn för kabelns ändar: familjen ("Vägguttag Infällt 1-Vägs", "Kopplingsdosa Utanpåliggande").
export const deviceName = (p) => first(p, ['BIP~Familj', 'BIP~Typ']) ?? String(p['Type Name'] ?? '').split(':')[0] ?? productOf(p);
// "ORANGE, 05-01, Area:1034903" → { zone: 'ORANGE', place: '05-01' }
export function placeOf(p) {
  const parts = String(p['Space Global Id'] ?? '').split(',').map((s) => s.trim()).filter((s) => s && !/^Area:/.test(s));
  const zone = parts.find((s) => /^[A-ZÅÄÖ]{3,}$/.test(s)) ?? null;
  return { zone, place: parts.filter((s) => s !== zone).join(', ') || null };
}

// Naturlig sortering: "4" < "13" < "15,16,17", "1-05-1-3-G-1" < "1-05-2-3-G-1".
export const natural = (a, b) => String(a).localeCompare(String(b), 'sv', { numeric: true });

// Hur el-objekten grupperas, och vad som söks på. Ventilation har sina egna i app/discipliner.js.
export const EL_KEYS = { system: (p) => systemOf(p) ?? '?', central: centralOf, group: (p) => groupOf(p) ?? '–', type: cableTypeOf, name: productOf,
  sysText: (code) => `${SYSTEMS[code] ?? ''} ${code}`, groupText: (id) => `grupp ${id}`, topText: (c) => c.id,
  deviceText: (p) => [productOf(p), deviceName(p), p['BIP~Typ'], p['Type Name'], placeOf(p).place].filter(Boolean).join(' ') };

// ---------- ventilation: aggregat, system och dimension ----------
// SystemCode är "LB0501-T1": aggregatet LB0501 och dess tilluft T1. Koder utan aggregat (F1, O1) och don utan kod samlas.
export const NO_AGGREGATE = 'Utan aggregat', NO_SYSTEM = 'Utan system';
export const systemCodeOf = (p) => first(p, ['BIP~SystemCode']) ?? NO_SYSTEM;
export const aggregateOf = (code) => /^(.+\d)-[^-]+$/.exec(code)?.[1] ?? NO_AGGREGATE;
const AIR = { 'Supply Air': 'Tilluft', 'Return Air': 'Frånluft', 'Exhaust Air': 'Avluft' };
// "Tilluft · Kontor": luftslaget, och namnet ur SystemID utan koden.
export const airOf = (p = {}) => [AIR[p['BIP~SystemType']] ?? p['BIP~SystemType'], /^\S+\s+(.+)$/.exec(p['BIP~SystemID'] ?? '')?.[1]].filter(Boolean).join(' · ');
export const ductSizeOf = (p) => { const v = first(p, ['BIP~ProductSize', '_VVS_Prod~Storlek']); return v && (/^\d+$/.test(v) ? `Ø${v}` : v); };
export const donName = (p) => [first(p, ['_VVS_Prod~Beteckning']), first(p, ['BIP~ProductType', '_VVS_Prod~Produkt'])].filter(Boolean).join(' ') || 'Don';
// Systemets kanaler per dimension, störst först. Samma form som splitCables, så att listan och pennan är gemensamma.
export function splitBySize(cables) {
  const by = new Map(), area = (n) => { const [a, b] = (n.match(/\d+/g) ?? [0]).map(Number); return b ? a * b : (a * a * Math.PI) / 4; };
  for (const s of cables) { const n = ductSizeOf(s.p) ?? 'Utan dimension'; (by.get(n) ?? by.set(n, []).get(n)).push(s); }
  return [...by].map(([name, segs]) => ({ name, segs, len: segs.reduce((t, s) => t + (s.len ?? 0), 0), ends: [], home: false })).sort((a, b) => area(b.name) - area(a.name));
}

// Kanaldelarna (böjar, T-stycken, övergångar) har bara en låda i StreamBIM. De ritas som ben från kanalernas ändar i lådan
// till punkten där kanalernas riktningar möts. Delar som sitter direkt på varandra binds ihop med ett ben mellan sig.
// Skarvar utan kanaldel i modellen (testprojektet: glapp på upp till en halvmeter) överbryggas när en annan kanal ligger
// rakt fram, inom gap meter från änden.
// Svar: [{ line, w, keys }], där keys är kanalerna som benet hör till: det är klart när de är klara.
// ponytail: alla delar prövas mot systemets alla kanaler (hundratals × hundratals); rutnät om det blir segt.
export function jointsOf(ducts, fittings, { pad = 0.08, gap = 0.6 } = {}) {
  const ends = ducts.flatMap((d) => { const [a, b] = endsOf(d); return [{ e: a, d, from: b }, { e: b, d, from: a }]; }), out = [], joined = new Set();
  const nodes = fittings.map((x) => {
    const b = boxOf(x.p), at = ends.filter(({ e }) => inBox(e, b, pad));
    at.forEach((y) => joined.add(y));
    // Minsta kvadrat: punkten närmast alla axlar. En lodrät kanal är en punkt i planen.
    let a = 0, c = 0, d = 0, px = 0, py = 0;
    for (const { e, d: duct } of at) {
      const [p, q] = duct.line, L = Math.hypot(q[0] - p[0], q[1] - p[1]), [ux, uy] = L > 0.02 ? [(q[0] - p[0]) / L, (q[1] - p[1]) / L] : [0, 0];
      const m = [1 - ux * ux, -ux * uy, 1 - uy * uy];
      a += m[0]; c += m[1]; d += m[2]; px += m[0] * e[0] + m[1] * e[1]; py += m[1] * e[0] + m[2] * e[1];
    }
    const det = a * d - c * c, mid = at.length > 1 ? [0, 1].map((i) => at.reduce((t, y) => t + y.e[i], 0) / at.length) : [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2];
    let pt = at.length > 1 && det > 0.02 ? [(d * px - c * py) / det, (a * py - c * px) / det] : mid;
    pt = [Math.max(b[0], Math.min(b[3], pt[0])), Math.max(b[1], Math.min(b[4], pt[1]))];
    for (const { e, d: duct } of at) if (Math.hypot(e[0] - pt[0], e[1] - pt[1]) > 0.01) out.push({ line: [[e[0], e[1]], pt], w: duct.w ?? 0, keys: [duct.key] });
    return { b, pt, at, w: Math.max(0, ...at.map((y) => y.d.w ?? 0)) };
  });
  const touch = (p, q) => [0, 1, 2].every((i) => p[i] <= q[i + 3] + 0.03 && q[i] <= p[i + 3] + 0.03);
  nodes.forEach((n, i) => nodes.slice(i + 1).forEach((m) => {
    if (!touch(n.b, m.b) || Math.hypot(n.pt[0] - m.pt[0], n.pt[1] - m.pt[1]) < 0.01) return;
    const w = Math.min(...[n.w, m.w].filter(Boolean)), keys = [...new Set([...n.at, ...m.at].map((y) => y.d.key))];
    if (keys.length && Number.isFinite(w)) out.push({ line: [n.pt, m.pt], w, keys });
  }));
  for (const end of ends) {
    const { e, d, from } = end, L = Math.hypot(e[0] - from[0], e[1] - from[1]);
    if (joined.has(end) || L < 0.02) continue;
    const u = [(e[0] - from[0]) / L, (e[1] - from[1]) / L];
    let best = null;
    for (const t of ducts) {
      if (t === d || t.p.MinZ - e[2] > 0.3 || e[2] - t.p.MaxZ > 0.3) continue;
      const [a, b] = t.line, vx = b[0] - a[0], vy = b[1] - a[1], T = Math.hypot(vx, vy) || 1e-9;
      const k = Math.max(0, Math.min(1, ((e[0] - a[0]) * vx + (e[1] - a[1]) * vy) / (T * T))), q = [a[0] + k * vx, a[1] + k * vy];
      const dist = Math.hypot(q[0] - e[0], q[1] - e[1]), along = Math.abs((vx * u[0] + vy * u[1]) / T) > 0.9;
      const reach = along ? dist : dist - (t.w ?? 0) / 2; // in i sidan på en stamkanal: bara fram till kanten
      if (dist < 0.02 || reach > gap || (q[0] - e[0]) * u[0] + (q[1] - e[1]) * u[1] < 0.95 * dist) continue;
      if (!best || reach < best) { best = reach; end.to = [e[0] + (u[0] * Math.max(0, reach)), e[1] + (u[1] * Math.max(0, reach))]; }
    }
    if (best > 0.01) out.push({ line: [[e[0], e[1]], end.to], w: d.w ?? 0, keys: [d.key] });
  }
  return out;
}

// Långa kanaler är en enda bit i modellen (testprojektet: över 20 m). De delas där andra kanaler ansluter från sidan, så att
// ett tryck tar sträckan mellan två avstick. Korta kanaler (under short) delas inte.
// Svar: [0, t1, …, 1] längs kanalen.
export function cutsOf(s, ducts, { short = 3, gap = 0.6, min = 0.8 } = {}) {
  const [a, b] = s.line, L = Math.hypot(b[0] - a[0], b[1] - a[1]), ts = [];
  if (L <= short) return [0, 1];
  const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], half = (s.w ?? 0) / 2;
  for (const t of ducts) {
    if (t === s || t.p.MinZ > s.p.MaxZ + 0.3 || t.p.MaxZ < s.p.MinZ - 0.3) continue;
    const [p, q] = t.line, T = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (T > 0.02 && Math.abs(((q[0] - p[0]) * u[0] + (q[1] - p[1]) * u[1]) / T) > 0.9) continue; // parallell
    for (const e of t.line) {
      const x = (e[0] - a[0]) * u[0] + (e[1] - a[1]) * u[1], y = Math.abs((e[1] - a[1]) * u[0] - (e[0] - a[0]) * u[1]);
      if (y <= half + gap && x > min && x < L - min) ts.push(x);
    }
  }
  const out = [0];
  for (const x of ts.sort((p, q) => p - q)) if (x - out.at(-1) >= min) out.push(x);
  return [...out.map((x) => x / L), 1];
}
// Tar bort sträckan [t0, t1] ur markeringens delar [[nyckel, längd, läge, [från, till]?], …].
export const dropInterval = (parts, key, [t0, t1] = [0, 1]) => parts.flatMap((p) => {
  if (p[0] !== key) return [p];
  const [a, b] = p[3] ?? [0, 1];
  return [[a, Math.min(b, t0)], [Math.max(a, t1), b]].filter(([x, y]) => y - x > 0.002).map((iv) => [p[0], p[1], p[2], iv]);
});

// shapes: Platsvys modellformer ({ p, key, len, line } för kablar, { p, key, point } för apparater).
// Svar: Map system → Map central → { id, system, groups: Map grupp → { id, central, system, cables, devices, len, types } }.
// K: hur objekten grupperas (EL_KEYS, eller ventilationens i app/discipliner.js).
export function indexCables(cables, devices, K = EL_KEYS) {
  const systems = new Map();
  const groupFor = (s) => {
    const sys = K.system(s.p), c = K.central(s.p), g = K.group(s.p);
    if (!c) return null;
    const centrals = systems.get(sys) ?? systems.set(sys, new Map()).get(sys);
    const central = centrals.get(c) ?? centrals.set(c, { id: c, system: sys, groups: new Map() }).get(c);
    return central.groups.get(g) ?? central.groups.set(g, { id: g, central: c, system: sys, cables: [], devices: [], len: 0, types: new Set() }).get(g);
  };
  for (const s of cables) {
    const g = groupFor(s);
    if (!g) continue;
    g.cables.push(s);
    g.len += s.len ?? 0;
    const t = K.type(s.p);
    if (t) g.types.add(t);
  }
  for (const s of devices) groupFor(s)?.devices.push(s);
  return systems;
}

// ---------- en grupp → kablar i dragordning ----------
// En grupps kabelsegment hänger ihop som en kedja från centralen genom apparaterna. Varje kabel är sträckan mellan två
// anslutningar (centralen eller en apparat): segment som hänger ihop utan att passera en anslutning. Dragordningen följer
// kablarna från centralen och utåt, med hemledningen först. Kaplängd = modellens längd + marginal, uppåt till halvmeter.
// ponytail: en förgrening utan apparat (T i luften) slås ihop till en kabel. Lutande segment får höjden i mitten.
export const KAPA_MARGIN = 2;
export const kapa = (len) => Math.ceil((len + KAPA_MARGIN) * 2) / 2;

const boxOf = (p) => [p.MinX, p.MinY, p.MinZ, p.MaxX, p.MaxY, p.MaxZ];
const inBox = (pt, b, pad) => pt[0] >= b[0] - pad && pt[0] <= b[3] + pad && pt[1] >= b[1] - pad && pt[1] <= b[4] + pad && pt[2] >= b[2] - pad && pt[2] <= b[5] + pad;
// Segmentets två ändar i 3D: lodräta segment (nedstick) står i lådans mitt från botten till toppen.
export function endsOf(s) {
  const [a, b] = s.line, z0 = s.p.MinZ ?? 0, z1 = s.p.MaxZ ?? z0;
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) { const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2; return [[x, y, z0], [x, y, z1]]; }
  const z = (z0 + z1) / 2;
  return [[a[0], a[1], z], [b[0], b[1], z]];
}

// cables, devices: Platsvys former för gruppen. centralBox: [minX, minY, minZ, maxX, maxY, maxZ] eller null.
// Svar: [{ segs, len, kapa, ends: [anslutning|null, …], home }] i dragordning, där en anslutning är 'central' eller en apparat.
export function splitCables(cables, devices, centralBox = null, { tol = 0.15, near = 0.1, centralNear = 0.5 } = {}) {
  const pts = cables.flatMap((s) => endsOf(s)); // segment i har ändarna 2i och 2i+1
  // Ändar inom tol klustras till noder (rutnät, så att det går fort för hundratals segment).
  const parent = pts.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const cell = new Map(), key = (p) => p.map((v) => Math.floor(v / tol)).join(',');
  pts.forEach((p, i) => {
    const [gx, gy, gz] = p.map((v) => Math.floor(v / tol));
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const j of cell.get(`${gx + a},${gy + b},${gz + c}`) ?? []) if (Math.hypot(p[0] - pts[j][0], p[1] - pts[j][1], p[2] - pts[j][2]) <= tol) parent[find(i)] = find(j);
    }
    const k = key(p);
    (cell.get(k) ?? cell.set(k, []).get(k)).push(i);
  });
  // Noder vid en apparat eller vid centralen är anslutningar.
  const devBoxes = devices.map((d) => [d, boxOf(d.p)]);
  const terminal = new Map(); // nod → anslutning
  pts.forEach((p, i) => {
    const n = find(i);
    if (terminal.has(n)) return;
    const d = devBoxes.find(([, b]) => inBox(p, b, near));
    if (d) terminal.set(n, d[0]);
    else if (centralBox && inBox(p, centralBox, centralNear)) terminal.set(n, 'central');
  });
  // Segment som delar en nod som inte är en anslutning hör till samma kabel.
  const seg = cables.map((_, i) => i);
  const sfind = (i) => (seg[i] === i ? i : (seg[i] = sfind(seg[i])));
  const byNode = new Map();
  pts.forEach((_, i) => { const n = find(i); if (!terminal.has(n)) (byNode.get(n) ?? byNode.set(n, []).get(n)).push(i >> 1); });
  for (const list of byNode.values()) for (let k = 1; k < list.length; k++) seg[sfind(list[k])] = sfind(list[0]);
  const groups = new Map();
  cables.forEach((s, i) => (groups.get(sfind(i)) ?? groups.set(sfind(i), []).get(sfind(i))).push(i));
  const list = [...groups.values()].map((ix) => {
    const ends = [...new Set(ix.flatMap((i) => [2 * i, 2 * i + 1]).map((e) => terminal.get(find(e))).filter(Boolean))];
    const len = ix.reduce((t, i) => t + (cables[i].len ?? 0), 0);
    return { ix, segs: ix.map((i) => cables[i]), rev: ix.map(() => false), len, kapa: kapa(len), ends, home: false };
  }).filter((c) => !(c.len < 0.5 && c.ends.length <= 1)); // stumpar vid en dosa är inga kablar
  // Dragordning: bredden först från centralen, kortaste vägen till nästa anslutning först. Utan central: från kabeln
  // närmast centralens läge (eller den längsta), och kablar som inte nås läggs sist, längst först.
  const order = [], used = new Set(), seen = new Set();
  const center = centralBox && [(centralBox[0] + centralBox[3]) / 2, (centralBox[1] + centralBox[4]) / 2];
  const distTo = (c) => (center ? Math.min(...c.segs.flatMap((s) => s.line.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1])))) : -c.len);
  let queue = list.some((c) => c.ends.includes('central')) ? ['central'] : [];
  if (!queue.length && list.length) { const start = [...list].sort((a, b) => distTo(a) - distTo(b))[0]; used.add(start); order.push(start); queue = start.ends; }
  while (queue.length) {
    const t = queue.shift();
    if (seen.has(t)) continue;
    seen.add(t);
    for (const c of list.filter((x) => !used.has(x) && x.ends.includes(t)).sort((a, b) => a.len - b.len)) {
      c.ends = [t, ...c.ends.filter((e) => e !== t)]; // från anslutningen man kommer ifrån
      used.add(c); order.push(c); queue.push(...c.ends.filter((e) => !seen.has(e)));
    }
  }
  order.push(...list.filter((c) => !used.has(c)).sort((a, b) => b.len - a.len));
  if (order[0] && (order[0].ends.includes('central') || !list.some((c) => c.ends.includes('central')))) order[0].home = true;
  // Segmenten i ordning längs kabeln, från änden man kommer ifrån (rev: segmentet går baklänges).
  for (const c of order) {
    const at = new Map(); // nod → [segment-index]
    for (const i of c.ix) for (const e of [2 * i, 2 * i + 1]) (at.get(find(e)) ?? at.set(find(e), []).get(find(e))).push(i);
    const nodes = [...at.keys()];
    const start = nodes.find((n) => c.ends[0] && terminal.get(n) === c.ends[0]) ?? nodes.find((n) => at.get(n).length === 1) ?? nodes[0];
    const segs = [], rev = [], done = new Set();
    const walk = (n) => {
      for (const i of at.get(n) ?? []) {
        if (done.has(i)) continue;
        done.add(i);
        const back = find(2 * i + 1) === n && find(2 * i) !== n;
        segs.push(cables[i]); rev.push(back);
        walk(find(back ? 2 * i : 2 * i + 1));
      }
    };
    walk(start);
    for (const i of c.ix) if (!done.has(i)) { segs.push(cables[i]); rev.push(false); }
    Object.assign(c, { segs, rev });
    delete c.ix;
  }
  return order;
}

// ---------- kabelns väg: på kabelstege, fritt, upp och ner ----------
// En kabel ligger på en stege där den i planen är inom stegens halva bredd (+ lat) och i höjd ligger strax ovanför
// stegens överkant (testprojektet: kabeln 5 cm över stegen). Vägen räknas i steg om 0,2 m längs varje segment.
// trays: Platsvys former för stegar och rännor ({ p, line }), med BIP~Width (m) och BIP~Typ.
// Svar: [{ kind: 'up'|'down'|'tray'|'free', len, tray?: 'Kabelstege 400', from: [x,y,z], to: [x,y,z], seg, used }], där seg är
// kabelsegmentet där benet slutar (för rum och zon) och used stegarna benet ligger på.
// ponytail: alla stegar på våningen prövas för varje punkt (hundratals stegar × hundratals punkter); rutnät om det blir segt.
export const trayName = (p) => `${first(p, ['BIP~Typ', 'BIP~ProductType']) ?? 'Kabelstege'}${p['BIP~Width'] ? ` ${Math.round(widthM(p) * 1000)}` : ''}`;
const widthM = (p) => { const w = Number(p['BIP~Width']) || 0; return w > 5 ? w / 1000 : w; };
const distToLine = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
export function trayAt(pt, trays, { lat = 0.15, below = 0.15, above = 0.3 } = {}) {
  for (const t of trays) {
    const top = t.p.MaxZ ?? 0;
    if (pt[2] < top - below || pt[2] > top + above) continue;
    if (distToLine(pt, t.line[0], t.line[1]) <= widthM(t.p) / 2 + lat) return t;
  }
  return null;
}
export function routeOf(cab, trays, { step = 0.2, minLeg = 0.3, ...near } = {}) {
  const legs = [];
  const push = (kind, len, from, to, seg, tray = null, obj = null) => {
    const last = legs.at(-1);
    const leg = last && last.kind === kind && last.tray === tray ? Object.assign(last, { len: last.len + len, to, seg })
      : legs[legs.push({ kind, len, tray, from, to, seg, used: new Set() }) - 1];
    if (obj) leg.used.add(obj);
  };
  cab.segs.forEach((s, k) => {
    let [a, b] = endsOf(s);
    if (cab.rev?.[k]) [a, b] = [b, a];
    const flat = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (flat < 0.05) return push(b[2] >= a[2] ? 'up' : 'down', Math.abs(b[2] - a[2]), a, b, s);
    const n = Math.max(1, Math.ceil(flat / step));
    const at = (t) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
    for (let i = 0; i < n; i++) {
      const t = trayAt(at((i + 0.5) / n), trays, near);
      push(t ? 'tray' : 'free', flat / n, at(i / n), at((i + 1) / n), s, t && trayName(t.p), t);
    }
  });
  // Korta ben (en stump, en korsning med en annan stege) slås ihop med benet före, och lika grannar med varandra.
  const out = [];
  let carry = null; // korta ben i början läggs på det första riktiga benet
  for (const l of legs) {
    const last = out.at(-1);
    if (last && (l.len < minLeg || (last.kind === l.kind && last.tray === l.tray))) { Object.assign(last, { len: last.len + l.len, to: l.to, seg: l.seg }); for (const x of l.used) last.used.add(x); }
    else if (!last && l.len < minLeg) carry = { len: (carry?.len ?? 0) + l.len, from: carry?.from ?? l.from };
    else { out.push(carry ? { ...l, len: l.len + carry.len, from: carry.from } : { ...l }); carry = null; }
  }
  return out.length ? out : legs;
}

// Summering över grupper: { len, cables, devices, groups }.
export function sumGroups(groups) {
  let len = 0, cables = 0, devices = 0, n = 0;
  for (const g of groups) { len += g.len; cables += g.cables.length; devices += g.devices.length; n++; }
  return { len, cables, devices, groups: n };
}

// ---------- stegarnas fyllnad ----------
// Vilka kablar ligger på varje stege, och hur full är den? En kabel ligger på stegen där den går längs stegens axel inom
// halva bredden (+ lat) och strax ovanför överkanten (som i trayAt). Fyllnaden räknas där stegen är fullast: summan av
// kabeldiametrarna som ligger sida vid sida, mot stegens bredd (ett lager). ponytail: breddfyllnad i ett lager, inte
// area mot höjd; kablar utan diameter räknas som 10 mm. Alla kablar prövas mot alla stegar (rutnät om det blir segt).
export const DEFAULT_DIAMETER = 0.01;
export const diameterOf = (p) => { const d = Number(first(p, ['BIP~Diameter', '_EL_Prod~Diameter'])) || 0; return d > 1 ? d / 1000 : d || DEFAULT_DIAMETER; };
// Samma stege i två IFC-filer (testprojektet: dokument 1020 och 1128) räknas en gång.
export const trayKey = (t) => `${t.line.map((p) => p.map((v) => v.toFixed(1)).join(',')).sort().join(';')}|${(t.p.MaxZ ?? 0).toFixed(1)}`;
export function uniqTrays(trays) {
  const seen = new Set();
  return trays.filter((t) => { const k = trayKey(t); return !seen.has(k) && seen.add(k); });
}
// Svar per stege: { tray, len, width, on: [{ s, from, to, d }], cables: Map central|grupp → { central, group, system, type, d, len }, maxN, maxD, fill }.
export function trayFill(trays, cables, { lat = 0.15, below = 0.15, above = 0.3, trim = 0.05 } = {}) {
  const flat = cables.flatMap((s) => {
    const [a, b] = endsOf(s);
    return Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05 ? [] : [{ s, a, b, z: (a[2] + b[2]) / 2, d: diameterOf(s.p) }];
  });
  return trays.map((t) => {
    const [a, b] = t.line, L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, width = widthM(t.p), half = width / 2 + lat, top = t.p.MaxZ ?? 0;
    const local = (p) => [(p[0] - a[0]) * ux + (p[1] - a[1]) * uy, -(p[0] - a[0]) * uy + (p[1] - a[1]) * ux];
    const on = [];
    for (const c of flat) {
      if (c.z < top - below || c.z > top + above) continue;
      const pa = local(c.a), pb = local(c.b);
      const lo = Math.max(0, Math.min(pa[0], pb[0])), hi = Math.min(L, Math.max(pa[0], pb[0]));
      if (hi - lo < 0.1) continue; // korsar bara stegen
      const side = (x) => pa[1] + ((x - pa[0]) / ((pb[0] - pa[0]) || 1e-9)) * (pb[1] - pa[1]);
      if (Math.abs(side(lo)) > half || Math.abs(side(hi)) > half) continue;
      // Kortas lite i ändarna, så att en kabels segment som möts inte räknas som två kablar bredvid varandra.
      on.push({ s: c.s, from: lo + (hi - lo > 4 * trim ? trim : 0), to: hi - (hi - lo > 4 * trim ? trim : 0), d: c.d });
    }
    let d = 0, n = 0, maxD = 0, maxN = 0;
    for (const [, dd, dn] of on.flatMap((o) => [[o.from, o.d, 1], [o.to, -o.d, -1]]).sort((x, y) => x[0] - y[0] || x[2] - y[2])) {
      d += dd; n += dn; maxD = Math.max(maxD, d); maxN = Math.max(maxN, n);
    }
    const cables = new Map();
    for (const o of on) {
      const k = `${centralOf(o.s.p)}|${groupOf(o.s.p)}`;
      const x = cables.get(k) ?? cables.set(k, { central: centralOf(o.s.p), group: groupOf(o.s.p), system: systemOf(o.s.p), type: cableTypeOf(o.s.p), d: o.d, len: 0, segs: [] }).get(k);
      x.len += o.to - o.from;
      x.segs.push(o.s);
    }
    return { tray: t, len: L, width, on, cables, maxN, maxD, fill: width ? maxD / width : 0 };
  });
}

// ---------- checklistan i StreamBIM: vilken checklista, och vad som ska ändras ----------
// StreamBIM sparar grupperingen som "pset~egenskap" eller, från sitt eget formulär, "pset~egenskap~typ" (BIP~Grupp~str).
export const groupsByGroup = (groupBy) => /^(BIP|_EL_Prod)~Grupp(~\w+)?$/.test(groupBy ?? '');
// Sökningen gäller centralen (eller våningen): varje alternativ (OR) har ett villkor "är" på värdet. Med bara något
// alternativ skulle checklistans rader blanda flera centraler eller våningar.
export const searchesFor = (rules, keys, value) => Array.isArray(rules) && rules.length > 0 && rules.every((and) =>
  and.some((r) => keys.includes(r.propKey) && String(r.propValue) === String(value) && (!r.operator || r.operator === '=')));
// Pekar sökningen ut ett enda värde alls? Annars är den för bred: "börjar med", eller flera alternativ.
export const exactOn = (rules, keys) => { const v = rules?.[0]?.find?.((r) => keys.includes(r.propKey))?.propValue; return v != null && searchesFor(rules, keys, v); };
// before och now: gruppens läge i steget före och efter en ändring i Kablar (true, false eller null = gäller inte).
// Raden bockas i när steget är klart. Den bockas ur bara när just den här ändringen gjorde steget oklart, så att det
// som någon annan har bockat i (i StreamBIM eller från en annan dator) aldrig rörs.
export const checkChange = (before, now, ticked) => (now === true && !ticked ? 'done' : before === true && now === false && ticked ? 'open' : null);

// ---------- gruppens steg ----------
// Andel klart i ett steg, 0–1, eller null när steget inte gäller (inget att göra på våningen). Meter räknas som klara inom
// 2 %, eftersom pennan sällan träffar exakt till sista centimetern. Gruppens framsteg är snittet av stegen som gäller,
// och gruppen är klar när alla de är klara.
export const partShare = (done, total, slack = 0) => (total > 0 ? (done >= total * (1 - slack) ? 1 : done / total) : null);
export const shareOf = (steps) => { const v = Object.values(steps).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };

// ---------- sök: central, kabeltyp eller apparat ----------
// Alla ord ska finnas i träffen, och minst ett i det som söks (centralens id, kabeltypen eller gruppen, apparaten eller
// dess rum). "uttag 1-05-2" ger alltså uttagen i den centralen, men "1-05-2" ger inte varje apparat i den.
// Svar: { centrals: [{ system, central, groups, shapes }], cables: [{ type, system, central, group, len, shapes }],
//         devices: [{ name, system, central, group, shapes }] }, i naturlig ordning.
export function searchAll(systems, q, K = EL_KEYS) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), out = { centrals: [], cables: [], devices: [] };
  if (!words.length) return out;
  const hit = (own, rest) => { const o = own.toLowerCase(), all = `${o} ${rest.toLowerCase()}`; return words.some((w) => o.includes(w)) && words.every((w) => all.includes(w)); };
  for (const [system, centrals] of systems) {
    const sys = K.sysText(system);
    for (const c of centrals.values()) {
      const groups = [...c.groups.values()];
      if (hit(K.topText(c), sys)) out.centrals.push({ system, central: c.id, groups: groups.length, shapes: groups.flatMap((g) => g.cables) });
      for (const g of groups) {
        const at = { system, central: c.id, group: g.id }, rest = `${g.id} ${c.id} ${sys}`;
        for (const type of g.types) {
          if (!hit(`${type} ${K.groupText(g.id)}`, rest)) continue;
          const shapes = g.cables.filter((s) => K.type(s.p) === type);
          out.cables.push({ ...at, type, len: shapes.reduce((t, s) => t + (s.len ?? 0), 0), shapes });
        }
        const byName = new Map();
        for (const d of g.devices) {
          const name = K.name(d.p), { zone } = placeOf(d.p);
          if (hit(K.deviceText(d.p), `${zone ?? ''} ${K.groupText(g.id)} ${rest}`)) (byName.get(name) ?? byName.set(name, []).get(name)).push(d);
        }
        for (const [name, shapes] of byName) out.devices.push({ ...at, name, shapes });
      }
    }
  }
  const order = (a, b) => natural(a.type ?? a.name ?? '', b.type ?? b.name ?? '') || natural(a.central, b.central) || natural(a.group ?? '', b.group ?? '');
  for (const list of Object.values(out)) list.sort(order);
  return out;
}
