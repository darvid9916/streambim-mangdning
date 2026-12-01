// Ren geometri för Platsvy (test: geometri.test.mjs).

// Omräkning värld (x, y i meter) ↔ ritning (u, v 0–1 från vänster/överkant), ur markörens läge i punkten (x, y)
// och `step` meter bort i x (mx) och i y (my). Sambandet är linjärt, så det räcker för båda riktningarna.
export function affine(x, y, m0, mx, my, step = 10) {
  const a = (mx.u - m0.u) / step, b = (my.u - m0.u) / step, c = (mx.v - m0.v) / step, d = (my.v - m0.v) / step;
  const det = a * d - b * c;
  return {
    toPlan: (X, Y) => [m0.u + a * (X - x) + b * (Y - y), m0.v + c * (X - x) + d * (Y - y)],
    toWorld: (u, v) => [x + (d * (u - m0.u) - b * (v - m0.v)) / det, y + (-c * (u - m0.u) + a * (v - m0.v)) / det],
  };
}

// Utjämnar ett frihandsdrag (Ramer–Douglas–Peucker): behåller hörnen och tar bort punkter som ligger närmare
// linjen mellan grannarna än tol. Utan det räknas handens darrningar som extra längd.
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i], pts[a], pts[b]);
      if (d > max) { max = d; at = i; }
    }
    if (max > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
export function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// Längden av en polyline [[x, y], …] i samma enhet som punkterna.
export const lengthOf = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

// ---------- EL-ritningen som underlag: två punktpar → avbildning från ritningens sida till världen ----------
// p: punkter på PDF-sidan (pt, y nedåt), w: samma punkter i världen (meter, y uppåt). Likformig avbildning: skala,
// vridning och förflyttning, med y vänd. Svar { a, b, c, d, e, f, scale }: x = a·px + c·py + e, y = b·px + d·py + f.
// ponytail: två punkter, ingen skjuvning (en utskriven ritning är inte skev); en tredje punkt kan bli en kontroll.
export function similarity([p1, p2], [w1, w2]) {
  const zx = p2[0] - p1[0], zy = -(p2[1] - p1[1]), wx = w2[0] - w1[0], wy = w2[1] - w1[1];
  const n = zx * zx + zy * zy;
  if (n < 1e-9 || Math.hypot(wx, wy) < 1e-6) throw new Error('Punkterna ligger på samma ställe. Välj två punkter långt ifrån varandra.');
  const ar = (wx * zx + wy * zy) / n, ai = (wy * zx - wx * zy) / n; // α = w / z, z = x − i·y
  return { a: ar, b: ai, c: ai, d: -ar, e: w1[0] - (ar * p1[0] + ai * p1[1]), f: w1[1] - (ai * p1[0] - ar * p1[1]), scale: Math.hypot(ar, ai) };
}
export const applyAffine = (m, [x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
