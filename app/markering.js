// Märkpennan mot modellen: vilka modellobjekt ett drag täcker, och hur stor del (test: markering.test.mjs).
// Elektrikern drar över stråket i ritningen. Det som räknas är modellens längd under pennan, inte handens drag,
// och bara det stråk draget ligger närmast (parallella stegar en meter bort följer inte med).
import { distToSegment } from './geometri.js';

// Avstånd från punkten p till draget (en polyline, eller en enda punkt för ett tryck).
export function distToStroke(p, stroke) {
  if (stroke.length === 1) return Math.hypot(p[0] - stroke[0][0], p[1] - stroke[0][1]);
  let d = Infinity;
  for (let i = 1; i < stroke.length; i++) d = Math.min(d, distToSegment(p, stroke[i - 1], stroke[i]));
  return d;
}

// Träffarna grupperade efter höjd: stegar på olika höjd i samma korridor ligger ovanpå varandra i planen, och då får
// elektrikern välja vilken som är klar. zOf(shape) = höjd i meter; ett glapp större än gap börjar en ny grupp.
// Svar: [{ from, to, hits }] i höjdordning (en grupp = inget att fråga om).
export function byHeight(hits, zOf, gap = 0.2) {
  const sorted = [...hits].sort((a, b) => zOf(a.shape) - zOf(b.shape));
  const groups = [];
  for (const h of sorted) {
    const z = zOf(h.shape), g = groups.at(-1);
    if (g && z - g.to <= gap) { g.to = z; g.hits.push(h); } else groups.push({ from: z, to: z, hits: [h] });
  }
  return groups;
}

const SNAP = 0.5;  // meter: slutar draget så här nära segmentets ände räknas änden med
const SHORT = 0.3; // meter: kortare segment (stigare syns som en prick i planen) räknas helt när pennan träffar dem

// shapes: [{ key, line: [[x, y], [x, y]], w? } | { key, point: [x, y] }] (meter). r: pennans halva bredd i meter.
// w: sträckans egen bredd (kanaler). Pennan träffar kanalen när den rör vid den, inte bara nära mittlinjen.
// Svar: [{ shape, from, to }], där from–to (0–1) är den täckta delen av en linje (punkter: 0–1).
// En linje räknas när minst 1 m eller halva den är täckt. Bland träffarna behålls de som ligger ungefär lika nära
// draget som den närmaste, så att draget väljer ett stråk.
export function covered(stroke, shapes, r) {
  if (!stroke.length) return [];
  const xs = stroke.map((p) => p[0]), ys = stroke.map((p) => p[1]);
  const box = [Math.min(...xs) - r, Math.min(...ys) - r, Math.max(...xs) + r, Math.max(...ys) + r];
  const hits = [];
  for (const s of shapes) {
    if (s.point) {
      const [x, y] = s.point;
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      const d = distToStroke(s.point, stroke);
      if (d <= r) hits.push({ shape: s, from: 0, to: 1, dist: d });
      continue;
    }
    const [a, b] = s.line, L = Math.hypot(b[0] - a[0], b[1] - a[1]), half = (s.w ?? 0) / 2;
    if (Math.max(a[0], b[0]) < box[0] - half || Math.min(a[0], b[0]) > box[2] + half || Math.max(a[1], b[1]) < box[1] - half || Math.min(a[1], b[1]) > box[3] + half) continue;
    const n = Math.max(2, Math.min(400, Math.ceil(L / 0.2)));
    let first = -1, last = -1, sum = 0, k = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n, d = distToStroke([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], stroke);
      if (d <= r + half) { if (first < 0) first = t; last = t; sum += d; k++; }
    }
    if (!k) continue;
    if (L < SHORT) { hits.push({ shape: s, from: 0, to: 1, dist: sum / k }); continue; }
    let from = first, to = last;
    if (from * L < SNAP) from = 0;
    if ((1 - to) * L < SNAP) to = 1;
    if ((to - from) * L < Math.min(1, L / 2)) continue;
    hits.push({ shape: s, from, to, dist: sum / k });
  }
  // Parallella linjer intill varandra (stegar bredvid varandra, kablar i samma stråk): där de ligger sida vid sida
  // behålls den som draget följer närmast. Det jämförs nu bara mellan grannar; tidigare jämfördes varje träff med den
  // allra närmaste, och då föll delar av ett långt drag bort där handen gled lite från linjen.
  const margin = Math.max(0.25, 0.3 * r);
  const unit = (s) => { const [a, b] = s.line, L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; };
  const mid = (h) => { const [a, b] = h.shape.line, t = (h.from + h.to) / 2; return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; };
  const beaten = (h) => h.shape.line && hits.some((o) => o !== h && o.shape.line && o.dist + margin < h.dist
    && Math.abs(unit(o.shape)[0] * unit(h.shape)[0] + unit(o.shape)[1] * unit(h.shape)[1]) > 0.95
    && distToSegment(mid(h), o.shape.line[0], o.shape.line[1]) < 2 * r);
  return hits.filter((h) => !beaten(h)).map(({ shape, from, to }) => ({ shape, from, to }));
}

// ---------- lasso: en ring runt flera apparater ----------
// Ett drag som slutar nära där det började (inom gap) är en lasso. Det som ligger inuti bockas av i ett svep.
export const isLoop = (path, gap) => {
  if (path.length < 4) return false;
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return Math.hypot(path[0][0] - path.at(-1)[0], path[0][1] - path.at(-1)[1]) <= Math.max(gap, 0.2 * len) && len > 3 * gap;
};
// Punkt i polygon (strålmetoden). poly stängs automatiskt.
export function inside([x, y], poly) {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inn = !inn;
  }
  return inn;
}

// Det markerades bredd på skärmen, i pixlar. Det följer ritningen: 0,8 m brett, så att utzoomade stråk inte flyter ihop.
// Inzoomat blir det aldrig bredare än pennan, och utzoomat aldrig smalare än min, så att det gröna syns på båda sidor om
// kabellinjen (mpp = meter per pixel).
export const markWidth = (mpp, pen, { meters = 0.8, min = 12 } = {}) => Math.max(min, Math.min(pen, meters / mpp));
