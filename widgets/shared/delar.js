// Märkpennans delar: ren logik utan webbläsare, för Platsvy, Mängdlistan och servern (test: register.test.mjs).
//
// En registrering från märkpennan har parts: [[nyckel, längd, läge, [från, till]?], …]: modellsegmenten under draget
// (längd i meter, 1 för punktobjekt; från–till är den täckta delen av segmentet, 0–1). Samma segment i flera
// registreringar räknas en gång, och delvis markerade segment med sin täckta andel.
const merge = (iv) => {
  const out = [];
  for (const [a, b] of [...iv].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
};
// nyckel → { len, iv: [[från, till], …] (sammanslagna), q: markerad mängd }
export function doneParts(regs, typeName) {
  const done = new Map();
  for (const r of regs) {
    if (r.type !== typeName) continue;
    for (const [key, len, , iv] of r.parts ?? []) (done.get(key) ?? done.set(key, { len, iv: [] }).get(key)).iv.push(iv ?? [0, 1]);
  }
  for (const d of done.values()) { d.iv = merge(d.iv); d.q = d.len * d.iv.reduce((s, [a, b]) => s + b - a, 0); }
  return done;
}
// Markerad mängd för en typ: modellsegmenten (en gång var) plus frihandsdrag där modellen saknas.
export function markedOf(regs, typeName) {
  let sum = 0;
  for (const d of doneParts(regs, typeName).values()) sum += d.q;
  for (const r of regs) if (r.type === typeName && !r.parts?.length) sum += r.quantity;
  return sum;
}
// En registrerings egen mängd ur dess delar.
export const partsQuantity = (parts) => markedOf([{ type: '', parts }], '');
