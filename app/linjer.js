// Stråk ur StreamBIM:s sökrader (test: linjer.test.mjs).
// API:t ger inte objektens form, men sökningen med fieldUnion har den omslutande lådan (MinX … MaxY), längden och ofta
// bredden. Ett rakt segment (kabelstege, rör, kanal, vägg) går då diagonalt genom lådan. Lådan säger inte åt vilket håll
// diagonalen lutar. Först väljs en regel för hela urvalet (den som får flest segmentändar att mötas), sedan vänds de
// enskilda segment vars ändar möter grannarna bättre åt andra hållet: kablar som inte följer byggnadens axlar.

// Objekttyper som ritas som linjer; övriga blir en prick i lådans mitt.
export const LINEAR = /segment$|^(wall|beam|member|railing|curtain wall)$/i;

// Är även längden känd (len, kanaler) ger lådan vinkeln exakt: dx = L·cos a + w·sin a och dy = L·sin a + w·cos a är två
// ekvationer med två obekanta. Det behövs för kanaler, som ofta är bredare än de är långa. Stämmer inte vinkeln men höjden dz
// är längden går kanalen rakt upp, och då är den en punkt i planen.
function solved({ x0, y0, x1, y1, w, len, dz }) {
  const dx = x1 - x0, dy = y1 - y0, det = len * len - w * w, c = [(x0 + x1) / 2, (y0 + y1) / 2];
  if (Math.abs(det) > 1e-6) {
    const cos = (len * dx - w * dy) / det, sin = (len * dy - w * dx) / det;
    if (cos > -0.03 && sin > -0.03 && Math.abs(cos * cos + sin * sin - 1) < 0.05) return { c, h: [(len / 2) * Math.max(0, cos), (len / 2) * Math.max(0, sin)] };
  }
  return Math.abs(dz - len) < 0.03 ? { c, h: [0, 0] } : null;
}

// Låda { x0, y0, x1, y1, w } (meter, w = objektets bredd eller 0) → mitt c och halva riktningen h = [hx, hy], hx, hy ≥ 0.
// Ett segment med vinkeln a, längden L och bredden w har lådan dx = L·cos a + w·sin a, dy = L·sin a + w·cos a.
export function axisOf(box) {
  const { x0, y0, x1, y1, w = 0 } = box, exact = box.len && solved(box);
  if (exact) return exact;
  const dx = x1 - x0, dy = y1 - y0, c = [(x0 + x1) / 2, (y0 + y1) / 2];
  if (Math.min(dx, dy) <= w * 1.05 + 1e-6) { // längs x eller y: ingen lutning att välja
    return { c, h: dx >= dy ? [dx / 2, 0] : [0, dy / 2] }; // a = 0: dx = L, dy = w
  }
  let a = Math.atan2(dy, dx);
  for (let i = 0; i < 4; i++) a = Math.atan2(Math.max(0, dy - w * Math.cos(a)), Math.max(0, dx - w * Math.sin(a)));
  const L = Math.cos(a) > 0.5 ? (dx - w * Math.sin(a)) / Math.cos(a) : (dy - w * Math.cos(a)) / Math.sin(a);
  return { c, h: [(L / 2) * Math.cos(a), (L / 2) * Math.sin(a)] };
}

const ends = ({ c, h }, up) => {
  const s = up ? 1 : -1;
  return [[c[0] - h[0], c[1] - s * h[1]], [c[0] + h[0], c[1] + s * h[1]]];
};

// Antal segmentändar som har en annan segments ände inom tol meter (rutnät, så att det går fort för tusentals).
function meetings(segs, tol) {
  const cell = new Map(), key = (x, y) => `${Math.floor(x / tol)},${Math.floor(y / tol)}`;
  segs.forEach((s, i) => s.forEach((p) => { const k = key(...p); (cell.get(k) ?? cell.set(k, []).get(k)).push([i, p]); }));
  let n = 0;
  segs.forEach((s, i) => s.forEach(([x, y]) => {
    const gx = Math.floor(x / tol), gy = Math.floor(y / tol);
    outer: for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const [j, q] of cell.get(`${gx + a},${gy + b}`) ?? []) {
        if (j !== i && Math.hypot(q[0] - x, q[1] - y) <= tol) { n++; break outer; }
      }
    }
  }));
  return n;
}

// Lådor → linjer [[x, y], [x, y]]. Regel A: lutar uppåt när segmentet är bredare än högt (byggnaden vriden 0–45°),
// regel B: tvärtom (45–90°). Den regel vars ändar möts oftast vinner. tol: hur långt isär ändarna får ligga
// (rördelar och kopplingar mellan segmenten är inte med i urvalet).
export function linesOf(boxes, tol = 0.6) {
  const axes = boxes.map(axisOf);
  const a = axes.map((x) => ends(x, x.h[0] >= x.h[1]));
  const b = axes.map((x) => ends(x, x.h[0] < x.h[1]));
  return refine(meetings(a, tol) >= meetings(b, tol) ? a : b);
}

// Per segment: vänd diagonalen om fler av dess ändar då möter en annan segments ände (inom near meter). Några varv,
// eftersom en vändning kan hjälpa grannen. I testprojektet, Plan 07: 70 av 5 698 kabelsegment vändes, och andelen ändar som
// möts gick från 97,9 % till 99,5 %. Segment längs x eller y har inget att välja.
function refine(lines, near = 0.2) {
  const key = (x, y) => `${Math.floor(x / near)},${Math.floor(y / near)}`;
  const meets = (cell, i, [x, y]) => {
    const gx = Math.floor(x / near), gy = Math.floor(y / near);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const [j, q] of cell.get(`${gx + a},${gy + b}`) ?? []) if (j !== i && Math.hypot(q[0] - x, q[1] - y) <= near) return 1;
    }
    return 0;
  };
  for (let pass = 0; pass < 5; pass++) {
    const cell = new Map();
    lines.forEach((s, i) => s.forEach((p) => { const k = key(...p); (cell.get(k) ?? cell.set(k, []).get(k)).push([i, p]); }));
    let flipped = 0;
    lines.forEach(([p, q], i) => {
      if (Math.abs(p[0] - q[0]) < 0.05 || Math.abs(p[1] - q[1]) < 0.05) return;
      const alt = [[p[0], q[1]], [q[0], p[1]]];
      if (meets(cell, i, alt[0]) + meets(cell, i, alt[1]) > meets(cell, i, p) + meets(cell, i, q)) { lines[i] = alt; flipped++; }
    });
    if (!flipped) break;
  }
  return lines;
}
