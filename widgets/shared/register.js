// Registreringar av utfört arbete: Platsvy ritar dem, widgeten "arbete" (Work log) listar och summerar dem.
// Test: register.test.mjs (webbläsarläget) och server/server.test.mjs (backendläget).
//
// Två lägen, valda i config.js:
// - Utan backend (api: null): localStorage per projekt, alltså bara i den här webbläsaren.
// - Med backend: varje ändring läggs först i en kö i localStorage och skickas sedan. Når den inte fram (nätet, inloggningen
//   eller servern) ligger den kvar och skickas igen, så att inget försvinner tyst. Listan visar köade ändringar ovanpå
//   serverns data (pending: true), och serverns senaste svar sparas så att listan går att läsa offline.
//   Ändringar som servern nekar (4xx) flyttas från kön till en egen lista (rejected) och visas, i stället för att blockera kön.
//
// Inget raderas: remove markerar registreringen som borttagen, och update sätter modified.
//
// En registrering: { id, projectId, floorId, floorName, kind: 'line' | 'point', type, unit, points: [[x, y], …] (meter,
// StreamBIM:s x och y), planLength, vertical, quantity, status: 'started' | 'done' | 'checked', user, created, modified?, deleted? }
import config from './config.js';
import { getToken } from './entra.js';
import { markedOf } from './delar.js';

const getJSON = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const setJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v)); // kastar om lagringen är full eller avstängd
const KEYS = {
  local: (p) => `platsvy-reg-${p}`,
  outbox: (p) => `arbete-outbox-${p}`,
  cache: (p) => `arbete-cache-${p}`,
  rejected: (p) => `arbete-rejected-${p}`,
};
const now = () => new Date().toISOString();

// ---------- utan backend ----------
const local = {
  list: (p) => getJSON(KEYS.local(p), []).filter((r) => !r.deleted),
  save: (reg) => { const all = getJSON(KEYS.local(reg.projectId), []); if (!all.some((r) => r.id === reg.id)) setJSON(KEYS.local(reg.projectId), [...all, reg]); },
  update: (p, id, changes) => setJSON(KEYS.local(p), getJSON(KEYS.local(p), []).map((r) => (r.id === id ? { ...r, ...changes, modified: now() } : r))),
};

// ---------- med backend ----------
async function call(method, path, body) {
  const token = await getToken();
  if (!token) throw Object.assign(new Error('Not signed in'), { status: 401 });
  let res;
  try {
    res = await fetch(config.api + path, {
      method, headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
  } catch { throw Object.assign(new Error('No connection to the server'), { status: 0 }); }
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`), { status: res.status });
  return res.status === 204 ? null : res.json();
}
const regsPath = (p) => `/api/projects/${encodeURIComponent(p)}/registrations`;
const retryLater = (status) => status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;

function applyQueued(regs, ops) {
  let out = regs;
  for (const o of ops) {
    if (o.op === 'save' && !out.some((r) => r.id === o.id)) out = [...out, { ...o.body, pending: true }];
    if (o.op === 'update') out = out.map((r) => (r.id === o.id ? { ...r, ...o.body, pending: true } : r));
    if (o.op === 'remove') out = out.filter((r) => r.id !== o.id);
  }
  return out;
}

async function enqueue(p, op) {
  setJSON(KEYS.outbox(p), [...getJSON(KEYS.outbox(p), []), { ...op, opId: crypto.randomUUID() }]);
  await flush(p);
}

// Skickar kön i ordning. Platsvy och widgeten kan tömma samma kö samtidigt; servern tål dubbletter (samma id, samma status).
const flushing = new Map();
export function flush(p) {
  if (!config.api) return Promise.resolve();
  if (!flushing.has(p)) flushing.set(p, sendQueue(p).finally(() => flushing.delete(p)));
  return flushing.get(p);
}
async function sendQueue(p) {
  for (let o; (o = getJSON(KEYS.outbox(p), [])[0]);) {
    const path = `${regsPath(p)}/${encodeURIComponent(o.id)}`;
    try {
      if (o.op === 'save') await call('PUT', path, o.body);
      if (o.op === 'update') await call('PATCH', path, o.body);
      if (o.op === 'remove') await call('DELETE', path);
    } catch (e) {
      if (retryLater(e.status)) return;
      setJSON(KEYS.rejected(p), [...getJSON(KEYS.rejected(p), []), { ...o, error: e.message, at: now() }]);
    }
    setJSON(KEYS.outbox(p), getJSON(KEYS.outbox(p), []).filter((x) => x.opId !== o.opId));
  }
}

// ---------- gemensamt API ----------
export async function list(p) {
  if (!config.api) return local.list(p);
  await flush(p);
  let regs;
  try {
    regs = await call('GET', regsPath(p));
    if (localStorage.getItem(KEYS.cache(p)) !== JSON.stringify(regs)) setJSON(KEYS.cache(p), regs); // bara vid ändring: annars ping-pong mellan ramarna
  } catch { regs = getJSON(KEYS.cache(p), []); }
  return applyQueued(regs, getJSON(KEYS.outbox(p), []));
}
export async function save(reg) {
  if (!config.api) local.save(reg);
  else await enqueue(reg.projectId, { op: 'save', id: reg.id, body: reg });
  return reg;
}
export async function update(p, id, changes) {
  if (!config.api) local.update(p, id, changes);
  else await enqueue(p, { op: 'update', id, body: changes });
}
export async function remove(p, id) {
  if (!config.api) local.update(p, id, { deleted: true });
  else await enqueue(p, { op: 'remove', id });
}

// Antal ändringar som inte nått servern, och de som servern nekat.
export const pending = (p) => (config.api ? getJSON(KEYS.outbox(p), []).length : 0);
export const rejected = (p) => (config.api ? getJSON(KEYS.rejected(p), []) : []);
export const clearRejected = (p) => localStorage.removeItem(KEYS.rejected(p));

// Anropar fn när projektets registreringar kan ha ändrats: i en annan ram (Platsvy ↔ widgeten), när kön skickats om,
// eller (med backend) en gång i minuten, så att andras registreringar syns.
export function onChange(p, fn) {
  const keys = new Set(Object.values(KEYS).map((k) => k(p)));
  addEventListener('storage', (e) => { if (keys.has(e.key)) fn(); });
  if (!config.api) return;
  addEventListener('online', () => flush(p).then(fn));
  setInterval(() => (pending(p) ? flush(p).then(fn) : fn()), 60e3);
}

// Märkpennans delar (parts) räknas i delar.js: samma segment en gång, delvis markerade med sin andel.
export { doneParts, markedOf, partsQuantity } from './delar.js';

// Summa per installationstyp och våning: [{ type, unit, total, floors: [{ floorId, floorName, quantity }] }],
// typerna i bokstavsordning och våningarna i den ordning floorOrder anger (okända sist). Märkpennans segment räknas en
// gång även om de markerats i flera registreringar (markedOf), så summan blir densamma som i Platsvys panel.
export function totals(regs, floorOrder = []) {
  const byType = new Map();
  for (const r of regs) {
    const k = `${r.type}\u0000${r.unit}`;
    const t = byType.get(k) ?? byType.set(k, { type: r.type, unit: r.unit, floors: new Map() }).get(k);
    const f = t.floors.get(r.floorId) ?? t.floors.set(r.floorId, { floorId: r.floorId, floorName: r.floorName, regs: [] }).get(r.floorId);
    f.regs.push(r);
  }
  const rank = (id) => { const i = floorOrder.indexOf(id); return i < 0 ? Infinity : i; };
  return [...byType.values()]
    .sort((a, b) => a.type.localeCompare(b.type, 'sv'))
    .map((t) => {
      const floors = [...t.floors.values()]
        .map(({ floorId, floorName, regs: list }) => ({ floorId, floorName, quantity: markedOf(list, t.type) }))
        .sort((a, b) => rank(a.floorId) - rank(b.floorId));
      return { type: t.type, unit: t.unit, total: floors.reduce((s, f) => s + f.quantity, 0), floors };
    });
}
