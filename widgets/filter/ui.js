// UI-komponenter för filterwidgeten: element, popover, egenskapsväljare, dragbar kolumnbredd och datatabell (som Excel).
// Ren DOM, inga beroenden. Logik som går att testa utan webbläsare ligger i logic.js (sortBy).
import { sortBy } from './logic.js';

export const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return e;
};

// Popover vid ett element: under det, eller över om det inte får plats. En i taget; stängs med Escape eller
// klick utanför. Rullar sidan följer den med elementet, och den stängs aldrig medan musen är över den.
// (Webbläsarens <select>/<datalist> ritar listan över hela skärmen.)
let open = null;
export function popover(anchor, content, { width = 300 } = {}) {
  open?.close();
  const el = h('div', { className: 'pop', role: 'dialog' }, content);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = Math.min(width, innerWidth - 16);
    const below = innerHeight - r.bottom - 12, above = r.top - 12;
    const up = below < 240 && above > below;
    Object.assign(el.style, {
      width: `${w}px`, left: `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`, maxHeight: `${Math.max(160, up ? above : below)}px`,
      top: up ? '' : `${r.bottom + 4}px`, bottom: up ? `${innerHeight - r.top + 4}px` : '',
    });
  };
  place();
  const outside = (e) => { if (!el.contains(e.target)) close(); };
  const key = (e) => { if (e.key === 'Escape') { close(); anchor.isConnected && anchor.focus(); } };
  // Sidan rullade (inte listan): följ elementet. Har elementet ritats om finns det inte längre – stå kvar.
  const scroll = (e) => { if (!el.contains(e.target) && !el.matches(':hover') && anchor.isConnected) place(); };
  const close = () => {
    el.remove();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', key, true);
    removeEventListener('scroll', scroll, true);
    if (open === api) open = null;
  };
  const api = { el, close };
  document.body.append(el);
  setTimeout(() => { addEventListener('pointerdown', outside, true); addEventListener('scroll', scroll, true); }); // not the click that opened it
  addEventListener('keydown', key, true);
  open = api;
  return api;
}

// Piltangenter mellan knapparna i en lista; Enter i sökrutan väljer första träffen.
function listKeys(q, list) {
  q.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
    if (e.key === 'Enter') list.querySelector('button')?.click();
  };
  list.onkeydown = (e) => {
    const items = [...list.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[i + 1]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] ?? q).focus(); }
  };
}

// Egenskapsväljare: sökruta och egenskaperna grupperade per egenskapsgrupp (pset). fields: { key, label, sub? }.
// none: text för "inget val" överst (t.ex. 'None'), onPick(null) när den väljs.
export function pickField({ anchor, fields, current = null, none = null, onPick, placeholder = 'Find a property…' }) {
  const q = h('input', { type: 'search', className: 'pop-q', placeholder, ariaLabel: placeholder, autocomplete: 'off' });
  const list = h('div', { className: 'pop-list', role: 'listbox' });
  const item = (text, f) => h('button', {
    className: 'pop-item', role: 'option', textContent: text, title: f?.sub ? `${f.label} (${f.sub})` : text,
    ariaSelected: String((f?.key ?? null) === (current?.key ?? null)), onclick: () => { p.close(); onPick(f); },
  });
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const groups = new Map([['', []]]); // utan grupp (Floor, IFC type …) först
    for (const f of fields) if (!t || `${f.label} ${f.sub ?? ''}`.toLowerCase().includes(t)) {
      const g = f.sub ?? '';
      (groups.get(g) ?? groups.set(g, []).get(g)).push(f);
    }
    const named = [...groups].filter(([g, fs]) => g && fs.length).sort(([a], [b]) => a.localeCompare(b, 'sv'));
    const common = groups.get('');
    list.replaceChildren(...[
      none && !t ? item(none, null) : null,
      common.length ? [h('div', { className: 'pop-h', textContent: 'Common' }), ...common.map((f) => item(f.label, f))] : null,
      ...named.map(([g, fs]) => [h('div', { className: 'pop-h', textContent: g }), ...fs.sort((a, b) => a.label.localeCompare(b.label, 'sv')).map((f) => item(f.label, f))]),
      !common.length && !named.length ? h('div', { className: 'pop-empty', textContent: 'No property matches.' }) : null,
    ].flat().filter(Boolean));
  };
  q.oninput = draw;
  listKeys(q, list);
  draw();
  const p = popover(anchor, [q, list]);
  q.focus();
  return p;
}

// Dra-handtag för en kolumnbredd. getWidth() vid start, onWidth(px) under dragningen, onDone() efteråt.
let resizing = false; // en breddändring ska inte samtidigt flytta kolumnen
export function resizer(getWidth, onWidth, onDone) {
  const el = h('span', { className: 'rz', title: 'Drag to resize' });
  el.onpointerdown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    resizing = true;
    const x0 = e.clientX, w0 = getWidth();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => onWidth(Math.max(48, Math.round(w0 + m.clientX - x0)));
    el.onpointerup = () => { resizing = false; el.onpointermove = el.onpointerup = null; onDone?.(); };
  };
  el.onclick = (e) => e.stopPropagation(); // inte sortera/öppna menyn
  return el;
}

const ROW_H = 28;
const FUNNEL = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>';

// Datatabell som i Excel: en rad per objekt, fast rubrikrad, dragbara kolumnbredder och sortering.
// Rubriken öppnar onHeader(kolumn, knapp) (sortera, filtrera, diagram – byggs av anroparen). Dras en rubrik till
// en annan anropas onMove(nyckel, målnyckel, after) – före eller efter målet, efter var den släpps.
// Bara synliga rader ritas, så tiotusentals objekt går bra.
// cols: { key, label, title?, num?, get(o), filtered? }. view (behålls mellan ritningar): { sort, widths, selected, top, left }.
export function dataGrid({ rows, cols, view, onHeader, onRow, onMove, fmt = String }) {
  const width = (c) => view.widths[c.key] ?? (c.num ? 100 : c.key === 'Name' ? 200 : 150);
  const total = () => cols.reduce((s, c) => s + width(c), 0);
  const sortCol = cols.find((c) => c.key === view.sort?.key);
  const data = sortCol ? sortBy(rows, sortCol.get, view.sort.dir) : rows;
  const root = h('div', { className: 'grid', role: 'grid', ariaRowCount: String(data.length + 1) });
  const layout = () => { root.style.setProperty('--cols', cols.map((c) => `${width(c)}px`).join(' ')); body.style.width = `${total()}px`; };

  const head = h('div', { className: 'g-row g-head', role: 'row' }, ...cols.map((c) => {
    const sorted = sortCol === c ? view.sort.dir : null;
    const btn = h('button', { className: 'g-h', title: `${c.title ?? c.label} – sort, filter, chart`, onclick: () => onHeader?.(c, btn) },
      h('span', { className: 'g-l', textContent: c.label }),
      sorted && h('span', { className: 'g-i', textContent: sorted === 'asc' ? '↑' : '↓' }));
    if (c.filtered) { const f = h('span', { className: 'g-i g-f', title: 'Filtered' }); f.innerHTML = FUNNEL; btn.append(f); }
    const cell = h('div', { className: `g-hc${c.num ? ' num' : ''}`, role: 'columnheader', draggable: !!onMove, ariaSort: sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : 'none' },
      btn, resizer(() => width(c), (w) => { view.widths[c.key] = w; layout(); }));
    if (onMove) {
      const after = (e) => e.clientX > cell.getBoundingClientRect().left + cell.offsetWidth / 2;
      const mark = (e) => { cell.classList.toggle('drop-before', !after(e)); cell.classList.toggle('drop-after', after(e)); };
      const unmark = () => cell.classList.remove('drop-before', 'drop-after');
      cell.ondragstart = (e) => {
        if (resizing) return e.preventDefault();
        e.dataTransfer.setData('text/x-column', c.key);
        e.dataTransfer.effectAllowed = 'move';
        cell.classList.add('dragging');
      };
      cell.ondragend = () => cell.classList.remove('dragging');
      cell.ondragover = (e) => { if (!e.dataTransfer.types.includes('text/x-column')) return; e.preventDefault(); mark(e); };
      cell.ondragleave = unmark;
      cell.ondrop = (e) => {
        e.preventDefault();
        unmark();
        const from = e.dataTransfer.getData('text/x-column');
        if (from && from !== c.key) onMove(from, c.key, after(e));
      };
    }
    return cell;
  }));
  const body = h('div', { className: 'g-body', style: `height:${data.length * ROW_H}px` });
  const scroller = h('div', { className: 'g-scroll' }, head, body);
  root.append(scroller);
  layout();

  let drawn = '';
  const draw = () => {
    const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_H) - 8);
    const last = Math.min(data.length, first + Math.ceil((scroller.clientHeight || 600) / ROW_H) + 16);
    if (`${first}:${last}` === drawn) return;
    drawn = `${first}:${last}`;
    body.replaceChildren(...data.slice(first, last).map((o, i) => h('div', {
      className: `g-row${o.guid === view.selected ? ' sel' : ''}`, role: 'row', style: `top:${(first + i) * ROW_H}px`,
      onclick: () => { view.selected = o.guid; drawn = ''; draw(); onRow?.(o); },
    }, ...cols.map((c) => {
      const v = c.get(o);
      const t = v == null ? '' : c.num ? fmt(v) : String(v);
      return h('div', { className: `g-c${c.num ? ' num' : ''}`, role: 'gridcell', textContent: t, title: t });
    }))));
  };
  scroller.onscroll = () => { view.top = scroller.scrollTop; view.left = scroller.scrollLeft; requestAnimationFrame(draw); };
  draw();
  // Efter att tabellen satts in: rita för den riktiga höjden och återställ var man var.
  requestAnimationFrame(() => { scroller.scrollTop = view.top ?? 0; scroller.scrollLeft = view.left ?? 0; drawn = ''; draw(); });
  return root;
}
