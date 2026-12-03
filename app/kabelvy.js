// Arbetsvyn: montörens lista per central och grupp (el) eller aggregat och system (ventilation), live ur StreamBIM.
// Flöde: våning → system → central → grupp. Ritningen visar centralens grupper i var sin färg, eller den valda gruppens
// sträckor och apparater. Märkpennan grönmarkerar det som är klart längs gruppens väg, och ett tryck på en apparat markerar
// den som monterad. Framstegen sparas som registreringar (en typ per steg) med central och grupp.
// Vad som skiljer disciplinerna (objekt, gruppering, steg, ord, checklista) står i app/discipliner.js: argumentet D.
// I koden heter det central, grupp, kabel och apparat även för ventilation (aggregat, system, dimension och don).
import { indexCables, sumGroups, placeOf, natural, deviceName, splitCables, splitBySize, jointsOf, cutsOf, dropInterval, cableTypeOf, routeOf, trayFill, uniqTrays, trayName, checkChange, partShare, shareOf, searchAll } from './kabelvy-data.js';
import { DISCIPLINES, checkStep } from './discipliner.js';
import { covered, isLoop, inside, distToStroke } from './markering.js';
import { markedOf, doneParts } from '../widgets/shared/delar.js';

// Färger per grupp eller central: väl åtskilda och synliga mot en vit ritning.
const PALETTE = ['#e6194b', '#3a86ff', '#f58231', '#911eb4', '#2a9d8f', '#f032e6', '#9a6324', '#469990', '#c1121f', '#6a4c93', '#bc6c25', '#1d3557'];
const DONE = '#2fe39a'; // samma gröna som märkpennan
const SVG = 'http://www.w3.org/2000/svg';
// Stegar och rännor som kablarna kan ligga på (Type Name innehåller). ponytail: testprojektet; konfigurerbart per projekt vid behov.
const TRAY_TYPES = ['Kabelstege', 'Kabelränna'];

export function createKabelvy(ctx, D) {
  const { h, store, num } = ctx;
  const { W, steps: STEPS, keys: K } = D, key = (name) => `${D.pre}-${name}`;
  const LINE = STEPS.find((x) => x.kind === 'line'), POINTS = STEPS.find((x) => x.kind === 'points'); // första sträcksteget, och punktsteget
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // view: null (central/grupp), 'trays' (stegar och fyllnad), ett stegs id (bocka av steget för hela centralen).
  const st = { open: false, floor: null, system: store.get(key('system')), central: null, group: null, cable: null, q: '', view: null, tray: null, room: null, help: false,
    step: null, find: false, hits: null, house: null, // valt steg (null = nästa), söket öppet, sökta apparater (nycklar), sök i hela huset
    expanded: new Set(), hideDone: store.get(key('dolj-klara')) === '1' }; // utfällda kablar (central|grupp|nr), dölj klara
  const centralBoxes = new Map(); // central → Promise<[minX, minY, minZ, maxX, maxY, maxZ] | null>
  const cache = new Map(); // våning → Promise<{ systems, cables, devices }>
  const trayCache = new Map(); // våning → Promise<stegar och rännor som former>
  const fillCache = new Map(); // våning → Promise<fyllnad per stege, fullast först>
  let fills = null; // fyllnaden på våningen när Stegar är öppen
  let bid = null;   // byggnadens id (för sökningarna i 3D)
  let data = null, error = null, loadSeq = 0, redraw = 0;

  // ---------- data ----------
  const inBuilding = (rules) => rules?.map((and) => and.map((r) => ({ buildingId: bid, ...r }))) ?? null;
  function load(floor) {
    if (!cache.has(floor)) {
      cache.set(floor, (async () => {
        const b = bid = await ctx.buildingId();
        const c = await ctx.searchRows({ rules: inBuilding(D.lines(floor)) }, { max: 40000, page: 10000, fieldUnion: true });
        const d = await ctx.searchRows({ rules: inBuilding(D.points(floor)) }, { max: 20000, page: 10000, fieldUnion: true });
        const cables = ctx.shapesOf(c.rows, c.header, D.lineKind);
        const devices = ctx.shapesOf(d.rows.filter((r) => r['IFC Type'] !== D.lineKind), d.header, 'Device');
        const systems = indexCables(cables, devices, K);
        if (D.fittings) {
          const x = await ctx.searchRows({ rules: inBuilding(D.fittings(floor)) }, { max: 20000, page: 10000, fieldUnion: true });
          for (const s of ctx.shapesOf(x.rows, x.header, 'Duct fitting')) { const g = systems.get(K.system(s.p))?.get(K.central(s.p))?.groups.get(K.group(s.p)); if (g) (g.fittings ??= []).push(s); }
        }
        return { systems, cables: cables.length, devices: devices.length, allCables: cables };
      })().catch((e) => { cache.delete(floor); throw e; }));
    }
    return cache.get(floor);
  }
  // Våningens stegar och rännor, hämtas först när en grupp öppnas (235 st på Plan 05, under 1 s).
  function traysOf(floor) {
    if (!trayCache.has(floor)) {
      trayCache.set(floor, (async () => {
        const b = await ctx.buildingId();
        const kind = { buildingId: b, propKey: '@kind', propValue: 'Cable carrier segment' };
        const onFloor = { buildingId: b, psetName: 'Location', propKey: 'Floor by position', propValue: floor };
        const r = await ctx.searchRows({ rules: TRAY_TYPES.map((v) => [kind, onFloor, { buildingId: b, propKey: 'Type Name', propValue: v, operator: 'contains' }]) }, { max: 20000, page: 5000, fieldUnion: true });
        return ctx.shapesOf(r.rows, r.header, 'Cable carrier segment');
      })().catch(() => { trayCache.delete(floor); return []; }));
    }
    return trayCache.get(floor);
  }
  // Stegarnas fyllnad: alla kablar på våningen (alla system) mot stegarna, dubbletter borttagna.
  function fillOf(floor) {
    if (!fillCache.has(floor)) {
      fillCache.set(floor, (async () => {
        const d = await load(floor), trays = uniqTrays(await traysOf(floor));
        return trayFill(trays, d.allCables).sort((a, b) => b.fill - a.fill || b.len - a.len);
      })().catch((e) => { fillCache.delete(floor); throw e; }));
    }
    return fillCache.get(floor);
  }
  async function refresh(fit = true) {
    const floor = ctx.floorName(), my = ++loadSeq;
    if (st.floor !== floor) { // ny våning: fortsätt där man var om det var här, annars börja om
      const last = lastPlace();
      Object.assign(st, { floor, central: last?.floor === floor ? last.central : null, group: last?.floor === floor ? last.group : null, view: st.view === 'trays' ? 'trays' : null, tray: null, room: null });
      fills = null;
      if (last?.floor === floor && last.system) st.system = last.system;
    }
    data = null; error = null;
    render();
    // StreamBIM avbryter en pågående sökning när en annan startar (code "unknown"): försök en gång till.
    try { data = await load(floor).catch(() => new Promise((ok) => setTimeout(ok, 1500)).then(() => (my === loadSeq ? load(floor) : null))); }
    catch (e) { if (my === loadSeq) error = e.message || e.code || String(e); }
    if (my !== loadSeq) return;
    if (data && (!st.system || !data.systems.has(st.system))) st.system = [...data.systems.keys()].sort()[0] ?? null;
    if (data && st.central && !centrals().has(st.central)) st.central = st.group = null;
    await splitGroup();
    if (st.view === 'trays' && data) fills = await fillOf(floor).catch(() => []);
    if (my !== loadSeq) return;
    render();
    draw(fit);
    showHit();
  }

  const centrals = () => data?.systems.get(st.system) ?? new Map();
  const central = () => centrals().get(st.central);
  const group = () => central()?.groups.get(st.group);
  const groupsOf = (c) => [...c.groups.values()].sort((a, b) => natural(a.id, b.id));
  const colorOfGroup = (c, g) => PALETTE[groupsOf(c).indexOf(g) % PALETTE.length];
  const colorOfCentral = (id) => PALETTE[[...centrals().keys()].sort(natural).indexOf(id) % PALETTE.length];
  const colorOfId = (id) => PALETTE[[...String(id)].reduce((t, ch) => (t * 31 + ch.charCodeAt(0)) >>> 0, 7) % PALETTE.length]; // centraler i andra system
  const fillColor = (f) => (f >= 0.8 ? '#ef4444' : f >= 0.5 ? '#f39200' : '#22c55e');
  const mm = (m) => Math.round(m * 1000);
  const sysName = D.systemName;
  const lastPlace = () => { try { return JSON.parse(store.get(key('senast'))); } catch { return null; } };
  const remember = () => store.set(key('senast'), JSON.stringify({ floor: st.floor, system: st.system, central: st.central, group: st.group }));

  // ---------- framsteg (ur registreringarna på våningen) ----------
  const regsOf = (c, g) => ctx.regs().filter((r) => r.central === c && (g == null || r.group === g));
  // Ett steg i gruppen. Sträckor: meter av stegets kanaler eller kablar. Punkter: antal. En gång per grupp: 0 eller 1.
  const segsOf = (g, x) => (x.item ? g.cables.filter((c) => x.item(c.p)) : g.cables);
  const lenOf = (g, x) => (x.item ? segsOf(g, x).reduce((t, c) => t + (c.len ?? 0), 0) : g.len);
  const markedLen = (g, x) => Math.min(markedOf(regsOf(g.central, g.id), x.type), lenOf(g, x));
  const mountedKeys = (c, g) => doneParts(regsOf(c, g), POINTS.type);
  const mounted = (g) => { const d = mountedKeys(g.central, g.id); return g.devices.filter((x) => d.has(x.key)).length; };
  const applies = (g, x) => (x.when ? x.when(g) : g.len > 0);
  const stepKey = (g, x) => `${g.central}|${g.id}|${x.key}`;
  const stepDone = (g, x) => doneParts(regsOf(g.central, g.id), x.type).has(stepKey(g, x));
  // { done, total, share }: share är 0–1, eller null när steget inte gäller gruppen på våningen.
  function progress(g, x) {
    const [done, total] = x.kind === 'line' ? [markedLen(g, x), lenOf(g, x)] : x.kind === 'points' ? [mounted(g), g.devices.length] : applies(g, x) ? [Number(stepDone(g, x)), 1] : [0, 0];
    const share = partShare(done, total, x.kind === 'line' ? 0.02 : 0);
    return { done: share === 1 ? total : done, total, share }; // klart är 100 %, även när de sista centimetrarna inte är markerade
  }
  const stepsOf = (g) => Object.fromEntries(STEPS.map((x) => [x.id, progress(g, x).share]));
  const groupShare = (g) => shareOf(stepsOf(g));
  const groupDone = (g) => groupShare(g) === 1;
  // Steget som är valt, annars det första som inte är klart. Är det ett sträcksteg är det detta pennan markerar.
  const pick = (shares) => STEPS.find((x) => x.id === st.step) ?? STEPS.find((x) => shares[x.id] != null && shares[x.id] < 1) ?? STEPS.at(-1);
  const penStep = (g) => { const x = g ? pick(stepsOf(g)) : STEPS.find((y) => y.id === st.step); return x?.kind === 'line' ? x : LINE; };
  const shareText = (share, done) => (done ? '✓ Klar' : `${Math.round(share * 100)} %`);
  // Gruppens kablar i dragordning (app/kabelvy-data.js), beräknade en gång när gruppen öppnas.
  const cablesOf = (g) => g.split ?? [];
  // Andelen av kabeln som är klar i ett sträcksteg, eller null om steget inte gäller den (kanaler utan isolering).
  const cableDone = (g, cab, x = LINE) => {
    const d = doneParts(regsOf(g.central, g.id), x.type), segs = x.item ? cab.segs.filter((c) => x.item(c.p)) : cab.segs;
    return partShare(segs.reduce((t, c) => t + Math.min(d.get(c.key)?.q ?? 0, c.len ?? 0), 0), segs.reduce((t, c) => t + (c.len ?? 0), 0), 0.02);
  };
  const endName = (c, e) => (e === 'central' ? `central ${c.id}` : `${deviceName(e.p)}${placeOf(e.p).place ? ` ${placeOf(e.p).place}` : ''}`);
  const typeOfCable = (cab) => {
    if (cab.name) return cab.name;
    const n = new Map();
    for (const s of cab.segs) { const t = cableTypeOf(s.p); if (t) n.set(t, (n.get(t) ?? 0) + (s.len ?? 0)); }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Kabel';
  };
  async function centralBox(id) {
    if (!centralBoxes.has(id)) {
      centralBoxes.set(id, (async () => {
        const b = await ctx.buildingId();
        const { rows } = await ctx.searchRows({ rules: [[{ buildingId: b, propKey: 'Name', propValue: id, operator: 'contains' }]] }, { max: 50, page: 50, fieldUnion: true });
        const boxes = rows.filter((r) => [r.MinX, r.MinY, r.MinZ, r.MaxX, r.MaxY, r.MaxZ].every(Number.isFinite))
          .map((r) => [r.MinX, r.MinY, r.MinZ, r.MaxX, r.MaxY, r.MaxZ]);
        // Centralen är det största objektet med namnet (jordskenan och liknande är mindre).
        const vol = (x) => (x[3] - x[0]) * (x[4] - x[1]) * (x[5] - x[2]);
        return boxes.sort((a, c) => vol(c) - vol(a))[0] ?? null;
      })().catch(() => null));
    }
    return centralBoxes.get(id);
  }
  const centralShare = (groups) => (groups.length ? groups.reduce((t, g) => t + groupShare(g), 0) / groups.length : 0);
  const pct = (a, b) => (b > 0 ? `${Math.round((100 * a) / b)} %` : '–');
  const bar = (share, color = DONE) => h('span', { className: 'kv-bar' }, h('span', { style: `width:${Math.min(1, share || 0) * 100}%;background:${color}` }));

  // ---------- panelen ----------
  function render() {
    const box = ctx.panel;
    if (!st.open) return box.replaceChildren();
    const close = h('span', { className: 'kv-tools' },
      data?.systems.size && h('button', { type: 'button', className: `kv-x${st.find ? ' on' : ''}`, innerHTML: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>', title: D.findHint.box, ariaLabel: 'Sök', ariaPressed: String(st.find), onclick: () => showFind(!st.find) }),
      h('button', { type: 'button', className: `kv-x${st.help ? ' on' : ''}`, textContent: '?', title: `Så här fungerar ${D.title}`, ariaLabel: 'Hjälp', ariaPressed: String(st.help), onclick: () => { st.help = !st.help; render(); } }),
      h('button', { type: 'button', className: 'kv-x', textContent: '✕', ariaLabel: 'Stäng kabelvyn', onclick: () => ctx.close() }));
    const early = (text) => box.replaceChildren(h('header', { className: 'kv-head' }, h('b', { textContent: `${D.title} · ${st.floor}` }), close), disciplines(), h('p', { className: 'kv-muted', textContent: text }));
    if (error) return early(`Kunde inte läsa ${W.lines} och ${W.devs}: ${error}`);
    if (!data) return early(`Läser ${W.lines} och ${W.devs} ur modellen…`);
    if (!data.systems.size) return early(`Inga ${W.lines} eller ${W.devs} på våningen.`);
    const g = group(), c = central();
    const view = searching() ? findView(close) : st.view === 'trays' ? (fills && st.tray != null ? trayView(fills[st.tray], close) : traysView(close))
      : g ? groupView(c, g, close) : c && st.view === POINTS.id ? mountView(c, close) : c && st.view ? stepsView(c, STEPS.find((x) => x.id === st.view), close) : c ? centralView(c, close) : startView(close);
    const out = view.filter(Boolean);
    out.splice(1, 0, crumbs(c, g), st.help && helpBox());
    box.replaceChildren(...out.filter(Boolean));
  }

  // El eller Ventilation: var sin vy med egna val, samma ritning.
  const disciplines = () => h('div', { className: 'kv-disc', role: 'group', ariaLabel: 'Disciplin' }, ...DISCIPLINES.map((d) => h('button', { type: 'button', ariaPressed: String(d === D), textContent: d.name, onclick: () => d !== D && ctx.discipline(d) })));

  // Stigen: var man är (våning › system › central › grupp › kabel), där varje steg går att trycka på för att gå tillbaka.
  function crumbs(c, g) {
    const items = [[st.floor, () => { fills = null; open(null); }]];
    if (searching()) items.push(['Sök']);
    else if (st.view === 'trays') {
      items.push(['Stegar', () => selectTray(null)]);
      if (fills && st.tray != null) items.push([trayName(fills[st.tray].tray.p)]);
    } else {
      if (st.system) items.push([sysName(st.system), () => open(null)]);
      if (c) items.push([D.topName(c.id), () => open(c.id)]);
      if (c && !g && st.view) items.push([STEPS.find((x) => x.id === st.view).title]);
      if (g) items.push([D.gr(g.id), () => open(c.id, g.id)]);
      if (g && st.cable != null) items.push([cabName(g, st.cable)]);
    }
    const last = items.length - 1;
    return h('nav', { className: 'kv-crumbs', ariaLabel: 'Var du är' }, ...items.flatMap(([text, go], i) => [
      i > 0 && h('span', { className: 'kv-sep', ariaHidden: 'true', textContent: '›' }),
      i < last && go ? h('button', { type: 'button', textContent: text, onclick: go }) : h('b', { textContent: text, ariaCurrent: i === last ? 'page' : null }),
    ].filter(Boolean)));
  }
  // Kabeln i ord: "kabel 3" eller "Ø160".
  const cabName = (g, i) => cablesOf(g)[i]?.name ?? `${W.line} ${i + 1}`;
  // Lathunden: kort, i den ordning man arbetar.
  function helpBox() {
    const rows = [
      ...D.help,
      ['3D', `Det du har valt lyser i 3D och resten tonas ned. "Visa i 3D" ställer 3D-kameran där, på samma våning.`],
      ['Ritningen', `Färgerna är ${W.tops} (på startsidan) eller ${W.groups}. Grönt är klart. Två fingrar (eller höger musknapp) flyttar ritningen, nyp eller hjul zoomar.`],
      [`${D.sheet}-ritning`, `Knappen vid ritningen: lägg in våningens ${D.sheet}-ritning (PDF) och kalibrera den med fyra tryck (två punkter i båda ritningarna). Välj sedan vilket underlag som visas.`],
      ['Ångra', 'Tar bort senaste markeringen, eller hela senaste avbockningen om du bockade av flera på en gång.'],
    ];
    return h('div', { className: 'kv-help' },
      h('b', { textContent: `${D.cap(W.theGroup)} är ${W.group === 'grupp' ? 'klar' : 'klart'} när alla ${STEPS.length} stegen är klara` }),
      ...STEPS.map((x) => h('div', { className: 'kv-helpstep' }, h('span', { innerHTML: x.fig }), h('span', {}, h('b', { textContent: `${x.n}. ${x.title}. ` }), x.what))),
      h('dl', {}, ...rows.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })])));
  }

  function startView(close) {
    const last = lastPlace();
    const resume = last?.floor === st.floor && last.central && centrals().has(last.central) && !st.central && h('button', { type: 'button', className: 'kv-resume',
      onclick: () => { st.system = last.system; open(last.central, last.group); } },
      h('small', { textContent: 'Fortsätt där du var' }), h('b', { textContent: last.group ? `${last.central} · ${D.gr(last.group)}` : last.central }));
    const tabs = data.systems.size > 1 && h('div', { className: 'kv-tabs' }, ...[...data.systems.keys()].sort().map((code) => h('button', { type: 'button', ariaPressed: String(code === st.system),
      onclick: () => { st.system = code; store.set(key('system'), code); render(); draw(true); } },
      h('b', { textContent: sysName(code).replace(` ${code}`, '') }), h('small', { textContent: `${code} · ${data.systems.get(code).size}` }))));
    // Mest kabel på våningen först: våningens egna centraler före dem vars kablar bara passerar.
    const list = [...centrals().values()].sort((a, b) => sumGroups(b.groups.values()).len - sumGroups(a.groups.values()).len || natural(a.id, b.id));
    const trays = D.trays && h('button', { type: 'button', className: 'kv-resume', onclick: () => openTrays() },
      h('small', { textContent: 'Stegar och fyllnad' }), h('b', { textContent: 'Vilka kablar ligger på stegarna?' }));
    return [h('header', { className: 'kv-head' }, h('b', { textContent: `${D.title} · ${st.floor}` }), close), disciplines(), searchInput(), resume || '', trays, tabs,
      h('ul', { className: 'kv-list' }, ...list.map((c) => {
        const groups = [...c.groups.values()], s = sumGroups(groups), klar = groups.filter(groupDone).length;
        return h('li', { onclick: () => open(c.id) },
          h('span', { className: 'kv-sw', style: `background:${colorOfCentral(c.id)}` }),
          h('span', { className: 'kv-name', textContent: c.id }),
          h('span', { className: 'kv-txt', textContent: `${count(s.groups, W.group, W.groups)} (${klar} klara) · ${num(s.len)} m · ${s.devices} ${W.short}` }),
          h('span', { className: `kv-pct${klar === groups.length ? ' done' : ''}` }, shareText(centralShare(groups), klar === groups.length)),
          bar(centralShare(groups)));
      })),
      h('p', { className: 'kv-muted', textContent: `Live ur modellen: ${data.cables} segment och ${data.devices} ${W.devs} på ${st.floor}.` })];
  }

  function centralView(c, close) {
    const groups = groupsOf(c), klar = groups.filter(groupDone).length, shares = {}, values = {}, detail = {};
    for (const x of STEPS) {
      const ps = groups.map((g) => progress(g, x)).filter((p) => p.share != null), n = ps.filter((p) => p.share === 1).length;
      const done = ps.reduce((t, p) => t + p.done, 0), total = ps.reduce((t, p) => t + p.total, 0), of = `${n} av ${ps.length} ${W.groups}`;
      shares[x.id] = ps.length ? (n === ps.length ? 1 : done / total) : null;
      values[x.id] = x.kind === 'once' ? `${done}/${total}` : pct(done, total);
      detail[x.id] = x.kind === 'line' ? [`${num(done)} av ${num(total)} m · ${of}`, `Välj ${W.group} nedan och märk ut ${W.theLine}.`]
        : x.kind === 'points' ? [`${done} av ${total} ${W.devs}`, stepButton('Bocka av per rum ›', () => setView(x.id))] : [of, stepButton(`Bocka av ${W.groups} ›`, () => setView(x.id))];
    }
    return [h('header', { className: 'kv-head' }, h('button', { type: 'button', className: 'kv-back', textContent: `‹ Alla ${W.tops}`, onclick: () => open(null) }), close),
      h('div', { className: 'kv-title' }, h('b', { textContent: D.cap(D.topName(c.id)) })),
      h('div', { className: 'kv-muted', textContent: `${klar} av ${groups.length} ${W.groups} helt klara` }),
      stepper(shares, values, detail),
      checklistBox(c),
      h('div', { className: 'kv-sub', textContent: D.cap(W.groups) }),
      h('ul', { className: 'kv-list' }, ...groups.map((g) => {
        const done = groupDone(g);
        const parts = [D.groupInfo(g), g.len > 0 ? `${num(progress(g, LINE).done)} av ${num(g.len)} m` : `inga ${W.lines} på våningen`, g.devices.length ? `${mounted(g)}/${g.devices.length} ${W.short}` : `inga ${W.devs}`, checklistText(g)].filter(Boolean);
        return h('li', { className: done ? 'done' : '', onclick: () => open(c.id, g.id) },
          h('span', { className: 'kv-sw', style: `background:${colorOfGroup(c, g)}` }),
          h('span', { className: 'kv-name', textContent: D.gr(g.id) }),
          h('span', { className: `kv-pct${done ? ' done' : ''}` }, shareText(groupShare(g), done)),
          h('span', { className: 'kv-txt', textContent: parts.join(' · ') }),
          segBar(stepsOf(g)));
      }))];
  }

  // ---------- stegen: en rad med läget, och en ruta som säger vad det valda steget betyder ----------
  // steps: andel per steg (null = gäller inte). values: kort läge per steg. detail: [läget i ord, hur man gör eller en knapp].
  // Knapparnas roller: orange fylld (kv-do) = det som står ovanför. Bara kant (kv-all) = allt på en gång.
  const allButton = (text, onclick) => h('button', { type: 'button', className: 'kv-mini kv-all', textContent: text, onclick });
  const stepButton = (text, onclick, more) => h('button', { type: 'button', className: 'kv-mini kv-do', textContent: text, onclick, ...more });
  function stepper(steps, values, detail) {
    const sel = pick(steps);
    const cls = (v) => (v == null ? 'na' : v >= 1 ? 'on' : v > 0 ? 'half' : '');
    const [state, ...how] = detail[sel.id], v = steps[sel.id];
    return h('div', { className: 'kv-stepper' },
      h('div', { className: 'kv-stepbar', style: `--n:${STEPS.length}` }, ...STEPS.map((x) => h('button', { type: 'button', className: cls(steps[x.id]), ariaPressed: String(x === sel), title: `${x.title}: ${x.what}`, onclick: () => { st.step = x.id; st.cable = null; render(); draw(); } },
        h('span', { className: 'kv-n', textContent: steps[x.id] >= 1 ? '✓' : x.n }), h('b', { textContent: x.short }), h('small', { textContent: steps[x.id] == null ? 'gäller ej' : values[x.id] })))),
      h('div', { className: `kv-stepbox ${cls(v)}` },
        h('span', { innerHTML: sel.fig }),
        h('span', {}, h('b', { textContent: `${sel.n}. ${sel.title}. ` }), sel.what),
        v == null ? h('span', { className: 'kv-muted', textContent: sel.none ?? (sel.kind === 'points' ? `Gäller inte: inga ${W.devs} här på våningen.` : `Gäller inte: ${W.lines === 'kablar' ? 'kablarna' : 'kanalerna'} finns inte på ${st.floor}.`) })
          : h('span', { className: 'kv-how' }, h('b', { textContent: state }), ...how.map((x) => (typeof x === 'string' ? h('span', { className: 'kv-muted', textContent: x }) : x)))));
  }
  // Samma steg i en rad i listan: fylls från vänster, grönt när steget är klart.
  const segBar = (steps) => h('span', { className: 'kv-seg', style: `--n:${STEPS.length}` }, ...STEPS.map((x) => {
    const v = steps[x.id];
    return h('span', { className: v == null ? 'na' : v >= 1 ? 'on' : '', style: `--p:${(v ?? 0) * 100}%`, title: `${x.title}: ${v == null ? 'gäller inte' : v >= 1 ? 'klart' : `${Math.round(v * 100)} %`}`, textContent: x.short });
  }));

  // ---------- sök ----------
  const FIND_MAX = 40, MIN_Q = 2;
  const query = () => (st.q.trim().length >= MIN_Q ? st.q.trim() : '');
  const searching = () => st.find || (!!query() && !st.central && st.view !== 'trays');
  let found = null; // senaste träffarna, så att panelen och ritningen inte söker var för sig
  const findings = () => (found?.q === query() && found.data === data ? found : (found = { q: query(), data, ...searchAll(data.systems, query(), K) }));
  let findTimer = 0;
  function searchInput() {
    const box = h('input', { type: 'search', className: 'kv-search', placeholder: D.findHint.box, ariaLabel: 'Sök', value: st.q,
      oninput: () => { st.q = box.value; clearTimeout(findTimer); findTimer = setTimeout(() => { const pos = box.selectionStart; render(); draw(!!query()); focusFind(pos); }, 250); } });
    return box;
  }
  function focusFind(pos) { const e = ctx.panel.querySelector('.kv-search'); if (!e) return; e.focus(); if (pos != null) e.setSelectionRange(pos, pos); }
  function showFind(on) { st.find = on; if (!on) st.q = ''; render(); draw(true); if (on) focusFind(); }
  const colorIn = (x) => (x.system === st.system ? colorOfCentral(x.central) : colorOfId(x.central));
  function hitLists(r, go) {
    const rooms = (shapes) => [...new Set(shapes.map((d) => placeOf(d.p).place).filter(Boolean))].sort(natural);
    const row = (x, name, right, txt) => h('li', { onclick: () => go(x) },
      h('span', { className: 'kv-sw', style: `background:${colorIn(x)}` }), h('span', { className: 'kv-name', textContent: name }),
      h('span', { className: 'kv-pct', textContent: right }), h('span', { className: 'kv-txt', textContent: txt }));
    const rest = (n) => n > 0 && h('p', { className: 'kv-muted', textContent: `… och ${n} till. Skriv fler ord för att smalna av.` });
    // Kablar och apparater samlas per typ: "EQLQ 5G2,5 · 340 m · 12 grupper", med grupperna under.
    const byType = (title, items, name, sum, txt) => {
      const types = new Map();
      for (const x of items) (types.get(name(x)) ?? types.set(name(x), []).get(name(x))).push(x);
      return items.length > 0 && [h('div', { className: 'kv-sub', textContent: title }), ...[...types].map(([type, list]) => h('details', { className: 'kv-floor', open: items.length <= 8 },
        h('summary', {}, type, h('small', { textContent: ` · ${sum(list)} · ${count(list.length, W.group, W.groups)}` })),
        h('ul', { className: 'kv-list' }, ...list.slice(0, FIND_MAX).map((x) => row(x, D.id === 'el' ? `${x.central} · ${D.gr(x.group)}` : x.group, sum([x]), txt(x)))), rest(list.length - FIND_MAX)))];
    };
    const meters = (list) => `${num(list.reduce((t, x) => t + x.len, 0))} m`, pieces = (list) => `${list.reduce((t, x) => t + x.shapes.length, 0)} st`;
    return [
      r.centrals.length > 0 && [h('div', { className: 'kv-sub', textContent: D.cap(W.tops) }), h('ul', { className: 'kv-list' }, ...r.centrals.slice(0, FIND_MAX).map((x) => row(x, x.central, D.id === 'el' ? sysName(x.system) : '', count(x.groups, W.group, W.groups)))), rest(r.centrals.length - FIND_MAX)],
      byType(D.cap(W.lines), r.cables, (x) => x.type, meters, D.where),
      byType(D.cap(W.devs), r.devices, (x) => x.name, pieces, (x) => { const rs = rooms(x.shapes); return [D.where(x), rs.length && `${rs.slice(0, 3).join(', ')}${rs.length > 3 ? ' …' : ''}`].filter(Boolean).join(' · '); }),
    ].flat().filter(Boolean);
  }
  function findView(close) {
    const q = query(), r = q ? findings() : null, house = st.house?.q === q ? st.house : null;
    const none = r && !r.centrals.length && !r.cables.length && !r.devices.length;
    const out = [h('header', { className: 'kv-head' }, h('b', { textContent: `Sök · ${st.floor}` }), close), searchInput()];
    if (!q) return [...out, h('p', { className: 'kv-muted', textContent: D.findHint.ex })];
    out.push(...(none ? [h('p', { className: 'kv-note', textContent: `Inget på ${st.floor} heter så.` })] : hitLists(r, goHit)));
    if (!house) return [...out, h('button', { type: 'button', className: 'kv-mini', textContent: 'Sök i hela huset', onclick: () => findHouse(q) })];
    if (house.busy) return [...out, h('p', { className: 'kv-muted', textContent: 'Söker på alla våningar…' })];
    if (house.error) return [...out, h('p', { className: 'kv-note', textContent: `Sökningen i hela huset gick inte: ${house.error}` }), h('button', { type: 'button', className: 'kv-mini', textContent: 'Försök igen', onclick: () => findHouse(q) })];
    if (!house.floors.length) return [...out, h('p', { className: 'kv-muted', textContent: 'Inget på de andra våningarna.' })];
    return [...out, house.cut && h('p', { className: 'kv-note', textContent: 'Många träffar: alla är inte med. Skriv fler ord för att smalna av.' }),
      ...house.floors.map(({ floor, r: x }) => h('details', { className: 'kv-floor', open: house.floors.length === 1 },
        h('summary', { textContent: `${floor} · ${[x.centrals.length && count(x.centrals.length, W.top, W.tops), x.cables.length && `${num(x.cables.reduce((t, d) => t + d.len, 0))} m`, x.devices.length && count(x.devices.reduce((t, d) => t + d.shapes.length, 0), W.dev, W.devs)].filter(Boolean).join(' · ')}` }),
        ...hitLists(x, (hit) => goHit(hit, floor))))];
  }
  // Till träffen: gruppen öppnas, och sökta apparater lyfts fram i ritningen och listan. På en annan våning byter
  // StreamBIM våning, och då fortsätter refresh på den plats som sparas här.
  function goHit(x, floor = null) {
    st.q = ''; st.find = false; st.system = x.system; store.set(key('system'), x.system);
    const hits = x.name ? new Set(x.shapes.map((d) => d.key)) : null;
    if (!floor) return open(x.central, x.group ?? null, hits);
    store.set(key('senast'), JSON.stringify({ floor, system: x.system, central: x.central, group: x.group ?? null }));
    if (!ctx.gotoFloor(floor)) return ctx.say(`${floor} finns inte som våning i StreamBIM.`);
    st.hits = hits;
  }
  // Hela huset: StreamBIM söker på det längsta ordet, och searchAll kräver sedan resten, precis som på våningen.
  async function findHouse(q) {
    const mine = st.house = { q, busy: true };
    render();
    try {
      bid = await ctx.buildingId();
      const word = q.split(/\s+/).sort((x, y) => y.length - x.length)[0];
      const { rows, header, total } = await ctx.searchRows({ rules: inBuilding(D.house(word)) }, { max: 20000, page: 10000, fieldUnion: true });
      const byFloor = new Map();
      for (const r of rows) { const f = r['Location~Floor by position']; if (f && f !== st.floor) (byFloor.get(f) ?? byFloor.set(f, []).get(f)).push(r); }
      const floors = [...byFloor].sort((x, y) => natural(x[0], y[0])).map(([floor, list]) => {
        const isCable = (r) => r['IFC Type'] === D.lineKind;
        return { floor, r: searchAll(indexCables(ctx.shapesOf(list.filter(isCable), header, D.lineKind), ctx.shapesOf(list.filter((r) => !isCable(r)), header, 'Device'), K), q, K) };
      }).filter(({ r }) => r.centrals.length || r.cables.length || r.devices.length);
      Object.assign(mine, { busy: false, floors, cut: total > rows.length });
    } catch (e) { Object.assign(mine, { busy: false, error: e.message || e.code || String(e) }); }
    if (st.house === mine) render();
  }

  // ---------- bocka av i bulk: montera för hela centralen, per rum ----------
  // Rum = plats och zon ur Space Global Id. I testprojektet är platsen ibland hela våningsytan ("05-01"), så zonen skiljer åt.
  const roomOf = (p) => { const { place, zone } = placeOf(p); return [place, zone && `zon ${zone}`].filter(Boolean).join(' · ') || 'Utan rum'; };
  const backTo = (c) => h('button', { type: 'button', className: 'kv-back', textContent: `‹ ${D.cap(D.topName(c.id))}`, onclick: () => setView(null) });
  function mountView(c, close) {
    const done = mountedKeys(c.id), devs = groupsOf(c).flatMap((g) => g.devices.map((d) => ({ g, d })));
    const rooms = new Map();
    for (const x of devs) { const k = roomOf(x.d.p); (rooms.get(k) ?? rooms.set(k, { place: k, list: [] }).get(k)).list.push(x); }
    const n = devs.filter((x) => done.has(x.d.key)).length;
    return [h('header', { className: 'kv-head' }, backTo(c), close),
      h('div', { className: 'kv-title' }, h('b', { textContent: `${POINTS.title} · ${D.topName(c.id)}` })),
      h('div', { className: 'kv-focus' }, h('b', { textContent: 'Monterade' }), h('span', { className: 'kv-big', textContent: `${n} av ${devs.length} ${W.devs}` }), h('span', { className: 'kv-pct big', textContent: pct(n, devs.length) }), bar(devs.length ? n / devs.length : 0)),
      h('p', { className: 'kv-hint', textContent: `Ring in ${W.devs} med fingret, eller dra över dem, så bockas alla av på en gång, oavsett ${W.group}. Ett tryck tar en i taget. Ångra tar tillbaka hela senaste avbockningen.` }),
      h('div', { className: 'kv-actions' }, h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('div', { className: 'kv-sub', textContent: `Per rum (${rooms.size})` }),
      h('ul', { className: 'kv-list' }, ...[...rooms.values()].sort((a, b) => natural(a.place, b.place)).map((r) => {
        const m = r.list.filter((x) => done.has(x.d.key)).length, all = m === r.list.length;
        const groups = [...new Set(r.list.map((x) => x.g.id))].sort(natural);
        return h('li', { className: `${all ? 'done' : ''}${st.room === r.place ? ' sel' : ''}`, title: 'Visa rummet i ritningen', onclick: () => { st.room = st.room === r.place ? null : r.place; render(); draw(true); } },
          h('span', { className: `kv-dot${all ? ' on' : m ? ' half' : ''}` }),
          h('span', { className: 'kv-name', textContent: r.place }),
          all ? h('span', { className: 'kv-pct done', textContent: '✓' })
            : h('button', { type: 'button', className: 'kv-mini kv-pct', textContent: 'Markera alla', title: 'Markera alla i rummet som monterade', onclick: (e) => { e.stopPropagation(); mountMany(r.list); } }),
          h('span', { className: 'kv-txt', textContent: `${m} av ${r.list.length} monterade · ${D.gr(groups.slice(0, 6).join(' · '))}${groups.length > 6 ? ` och ${groups.length - 6} till` : ''}` }));
      }))];
  }
  // Koppla in eller Kontrollera för centralens grupper: en i taget, eller alla som är redo.
  function stepsView(c, x, close) {
    const list = groupsOf(c).filter((g) => applies(g, x)), before = STEPS.find((y) => y.id === x.ready);
    const ready = (g) => progress(g, before).share === 1;
    const todo = list.filter((g) => !stepDone(g, x) && ready(g)), n = list.filter((g) => stepDone(g, x)).length;
    return [h('header', { className: 'kv-head' }, backTo(c), close),
      h('div', { className: 'kv-title' }, h('b', { textContent: `${x.title} · ${D.topName(c.id)}` })),
      h('div', { className: 'kv-focus' }, h('b', { textContent: D.cap(x.done) }), h('span', { className: 'kv-big', textContent: `${n} av ${list.length} ${W.groups}` }), h('span', { className: 'kv-pct big', textContent: pct(n, list.length) }), bar(list.length ? n / list.length : 0)),
      h('div', { className: 'kv-actions' },
        h('button', { type: 'button', className: 'kv-all', textContent: `${x.bulk} (${todo.length})`, disabled: !todo.length, onclick: () => stepMany(todo, x) }),
        h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('p', { className: 'kv-hint', textContent: `Tryck på en rad för att bocka av eller ångra. Knappen tar bara dem som är ${x.readyWord}.` }),
      h('ul', { className: 'kv-list' }, ...list.map((g) => {
        const on = stepDone(g, x), p = progress(g, before);
        return h('li', { className: on ? 'done' : '', onclick: () => toggleStep(g, x) },
          h('span', { className: `kv-dot${on ? ' on' : ''}` }),
          h('span', { className: 'kv-name', textContent: D.gr(g.id) }),
          h('span', { className: `kv-pct${on ? ' done' : ''}`, textContent: on ? `✓ ${D.cap(x.done)}` : ready(g) ? 'Redo' : '' }),
          h('span', { className: 'kv-txt', textContent: [D.groupInfo(g), before.kind === 'once' ? (p.share === 1 ? before.done : `ej ${before.done}`) : `${before.title}: ${pct(p.done, p.total)}`].filter(Boolean).join(' · ') }));
      }))];
  }

  // ---------- stegar och fyllnad ----------
  const trayDone = (x) => {
    const d = doneParts(regsOf(x.central, x.group), 'Kabeldragning');
    const L = x.segs.reduce((t, s) => t + (s.len ?? 0), 0);
    return L ? x.segs.reduce((t, s) => t + Math.min(d.get(s.key)?.q ?? 0, s.len ?? 0), 0) / L : 0;
  };
  function traysView(close) {
    const label = st.group ? `‹ ${D.groupName(st.group)}` : st.central ? `‹ ${D.cap(D.topName(st.central))}` : `‹ ${D.title}`;
    const back = h('button', { type: 'button', className: 'kv-back', textContent: label, onclick: () => setView(null) });
    if (!fills) return [h('header', { className: 'kv-head' }, back, close), h('p', { className: 'kv-muted', textContent: 'Räknar stegarnas fyllnad…' })];
    const used = fills.filter((f) => f.cables.size), empty = fills.length - used.length;
    return [h('header', { className: 'kv-head' }, back, close),
      h('div', { className: 'kv-title' }, h('b', { textContent: 'Stegar och fyllnad' }), h('small', { textContent: 'alla system på våningen' })),
      h('p', { className: 'kv-hint', textContent: `${used.length} stegar med kabel${empty ? ` · ${empty} utan` : ''}. Fyllnad = kablarnas diameter sida vid sida där stegen är fullast, mot stegens bredd. Grön under 50 %, orange under 80 %, röd däröver. Tryck på en stege här eller i ritningen.` }),
      h('ul', { className: 'kv-list' }, ...used.map((f) => {
        const list = [...f.cables.values()], ok = list.filter((x) => trayDone(x) >= 0.98).length;
        return h('li', { onclick: () => selectTray(fills.indexOf(f)) },
          h('span', { className: 'kv-sw', style: `background:${fillColor(f.fill)}` }),
          h('span', { className: 'kv-name', textContent: trayName(f.tray.p) }),
          h('span', { className: 'kv-pct', textContent: `${Math.round(f.fill * 100)} %` }),
          h('span', { className: 'kv-txt', textContent: `${num(f.len)} m · max ${f.maxN} kablar · ${mm(f.maxD)} av ${mm(f.width)} mm · ${ok} av ${list.length} dragna` }),
          bar(f.fill, fillColor(f.fill)));
      }))];
  }
  function trayView(f, close) {
    const back = h('button', { type: 'button', className: 'kv-back', textContent: '‹ Alla stegar', onclick: () => selectTray(null) });
    const list = [...f.cables.values()].sort((a, b) => natural(a.central, b.central) || natural(a.group, b.group));
    const ok = list.filter((x) => trayDone(x) >= 0.98).length;
    return [h('header', { className: 'kv-head' }, back, close),
      h('div', { className: 'kv-title' }, h('b', { textContent: trayName(f.tray.p) })),
      h('div', { className: 'kv-focus' }, h('b', { textContent: 'Fyllnad' }), h('span', { className: 'kv-big', textContent: `${mm(f.maxD)} av ${mm(f.width)} mm` }),
        h('span', { className: 'kv-pct big', textContent: `${Math.round(f.fill * 100)} %` }), bar(f.fill, fillColor(f.fill))),
      h('div', { className: 'kv-muted', textContent: `${num(f.len)} m · max ${f.maxN} kablar sida vid sida · ${list.length} grupper på stegen · ${ok} av ${list.length} dragna här` }),
      h('div', { className: 'kv-actions' }, h('button', { type: 'button', textContent: 'Visa i 3D', title: 'Ställ 3D-kameran vid stegen', onclick: () => goto3d([f.tray]) })),
      h('div', { className: 'kv-sub', textContent: 'Kablar på stegen' }),
      h('ul', { className: 'kv-list' }, ...list.map((x) => {
        const d = trayDone(x);
        return h('li', { title: 'Öppna gruppen', onclick: () => { fills = null; st.system = x.system; open(x.central, x.group); } },
          h('span', { className: `kv-dot${d >= 0.98 ? ' on' : d > 0 ? ' half' : ''}` }),
          h('span', { className: 'kv-name', textContent: `${x.central} · gr ${x.group}` }),
          h('span', { className: 'kv-pct', textContent: `${num(x.len)} m` }),
          h('span', { className: 'kv-txt', textContent: [sysName(x.system), x.type ?? 'kabeltyp saknas', `Ø ${mm(x.d)} mm`, d >= 0.98 ? 'dragen' : d > 0 ? `påbörjad ${Math.round(d * 100)} %` : 'ej dragen'].join(' · ') }));
      }))];
  }

  function groupView(c, g, close) {
    const dev = mounted(g), done = mountedKeys(c.id, g.id), pen = penStep(g), shares = stepsOf(g), now = pick(shares);
    const back = h('button', { type: 'button', className: 'kv-back', textContent: `‹ ${D.cap(D.topName(c.id))}`, onclick: () => open(c.id) });
    const devices = [...g.devices].sort((a, b) => natural(placeOf(a.p).place ?? '', placeOf(b.p).place ?? ''));
    const cabs = cablesOf(g), sel = cabs[st.cable];
    const status = (f) => (f == null ? `ska inte isoleras` : f === 1 ? D.cap(pen.done) : f > 0 ? `Påbörjad ${Math.round(f * 100)} %` : `Ej ${pen.done}`);
    // Listan: varje kabel i dragordning, med apparaterna den ansluter till direkt under (i ordning längs kabeln).
    // Apparater som ingen kabel når på våningen kommer sist.
    const rows = [], listed = new Set(), devsOf = new Map();
    cabs.forEach((cab, i) => {
      rows.push({ cab, i });
      const along = (d) => { const k = cab.segs.findIndex((s) => s.line.some((p) => Math.hypot(p[0] - d.point[0], p[1] - d.point[1]) < 0.6)); return k < 0 ? Infinity : k; };
      const own = cab.ends.filter((e) => e !== 'central' && !listed.has(e)).sort((a, b) => along(a) - along(b));
      own.forEach((d) => listed.add(d));
      devsOf.set(i, own);
      rows.push(...own.map((d) => ({ dev: d, under: true, i })));
    });
    // Ihopfällt (standard): bara kablarna. Klar = kabeln dragen och dess apparater monterade; kan döljas helt.
    const ekey = (i) => `${g.central}|${g.id}|${i}`;
    const finished = (i) => (cableDone(g, cabs[i], pen) ?? 1) === 1 && devsOf.get(i).every((d) => done.has(d.key));
    const anyOpen = cabs.some((_, i) => st.expanded.has(ekey(i)));
    const visible = (r) => (r.list ? !(st.hideDone && r.list.every((d) => done.has(d.key))) : r.cab ? !(st.hideDone && finished(r.i)) : r.under && !r.free ? st.expanded.has(ekey(r.i)) && !(st.hideDone && finished(r.i)) : !(r.dev && st.hideDone && done.has(r.dev.key)));
    const toggleAll = () => { if (anyOpen) cabs.forEach((_, i) => st.expanded.delete(ekey(i))); else cabs.forEach((_, i) => devsOf.get(i).length && st.expanded.add(ekey(i))); render(); };
    const toggleDone = () => { st.hideDone = !st.hideDone; store.set(key('dolj-klara'), st.hideDone ? '1' : '0'); render(); };
    const rest = devices.filter((d) => !listed.has(d));
    const nDone = cabs.filter((_, i) => finished(i)).length + rest.filter((d) => done.has(d.key)).length;
    if (rest.length && cabs.length) rows.push({ head: true });
    // Många apparater utan kabel (don): en rad per typ, som fälls ut och lyser upp apparaterna i ritningen.
    const bundles = new Map();
    for (const d of rest) (bundles.get(K.name(d.p)) ?? bundles.set(K.name(d.p), []).get(K.name(d.p))).push(d);
    if (rest.length > 8 && bundles.size < rest.length) for (const [name, list] of bundles) rows.push({ name, list }, ...(st.expanded.has(ekey(name)) ? list.map((d) => ({ dev: d, under: true, i: name, free: true })) : []));
    else rows.push(...rest.map((d) => ({ dev: d, under: false })));
    const cabRow = (x, i) => {
      const f = cableDone(g, x, pen);
      return h('li', { className: `kv-cabrow${i === st.cable ? ' sel' : ''}${f == null ? ' na' : ''}`, onclick: () => { st.cable = i === st.cable ? null : i; if (now.kind !== 'line') st.step = LINE.id; render(); draw(true); } },
        h('span', { className: `kv-dot cab${f === 1 ? ' on' : f > 0 ? ' half' : ''}` }),
        h('span', { className: 'kv-name', textContent: x.name ?? `${i + 1}. ${typeOfCable(x)}` }),
        h('span', { className: 'kv-pct', textContent: x.kapa ? `${num(x.kapa)} m kapa` : `${num(x.len)} m` }),
        h('span', { className: 'kv-txt', textContent: [status(f), x.home && 'hemledning'].filter(Boolean).join(' · ') }),
        devsOf.get(i).length ? (() => {
          const open = st.expanded.has(ekey(i)), list = devsOf.get(i), m = list.filter((d) => done.has(d.key)).length;
          return h('button', { type: 'button', className: `kv-chev${open ? ' open' : ''}`, ariaExpanded: String(open), title: open ? 'Fäll ihop apparaterna' : 'Visa apparaterna',
            onclick: (e) => { e.stopPropagation(); if (open) st.expanded.delete(ekey(i)); else st.expanded.add(ekey(i)); render(); } },
            `${m}/${list.length} ${W.short} ${open ? '▾' : '▸'}`);
        })() : null);
    };
    const bundleRow = ({ name, list }) => {
      const open = st.expanded.has(ekey(name)), m = list.filter((d) => done.has(d.key)).length;
      return h('li', { className: `kv-cabrow${open ? ' sel' : ''}`, title: 'Visa dem i ritningen', onclick: () => { if (open) st.expanded.delete(ekey(name)); else st.expanded.add(ekey(name)); st.hits = open ? null : new Set(list.map((d) => d.key)); render(); draw(); } },
        h('span', { className: `kv-dot${m === list.length ? ' on' : m ? ' half' : ''}` }), h('span', { className: 'kv-name', textContent: name }),
        h('span', { className: 'kv-pct', textContent: `${m}/${list.length} ${open ? '▾' : '▸'}` }));
    };
    const devRow = (x, under) => {
      if (!x) return h('li', { className: 'kv-listhead', textContent: `${listed.size ? `Övriga ${W.devs}` : D.cap(W.devs)} (${rest.length})` });
      const on = done.has(x.key), { place } = placeOf(x.p);
      return h('li', { className: `kv-devrow${under ? ' under' : ''}${on ? ' on' : ''}${st.hits?.has(x.key) ? ' hit' : ''}`, title: on ? 'Monterad. Tryck för att ångra.' : 'Tryck när den är monterad.', onclick: () => toggleMount(g, x) },
        h('span', { className: `kv-dot${on ? ' on' : ''}` }), h('span', { className: 'kv-name', textContent: K.name(x.p) }),
        h('span', { className: 'kv-pct kv-place', textContent: place ?? '' }));
    };
    // I rutan för ett sträcksteg: den valda kabeln (eller nästa som inte är klar) med sin knapp, och sist allt på en gång.
    // En grupp med en enda kabel har bara kabelns knapp: båda skulle göra samma sak.
    const left = cabs.filter((x) => (cableDone(g, x, pen) ?? 1) < 1), focusCab = sel ?? left[0];
    const cabCard = (x) => {
      const f = cableDone(g, focusCab, x), i = cabs.indexOf(focusCab), [a, b] = focusCab.ends, name = cabName(g, i);
      return h('div', { className: 'kv-cab' },
        h('small', { textContent: sel ? D.cap(`vald ${W.line}`) : `Nästa ${W.line}` }),
        h('div', { className: 'kv-cab-head' }, h('b', { textContent: focusCab.name ?? `${i + 1}. ${typeOfCable(focusCab)}${focusCab.home ? ' · hemledning' : ''}` }),
          h('span', { textContent: focusCab.kapa ? `kapa ${num(focusCab.kapa)} m · ${num(focusCab.len)} m i modellen` : `${num(focusCab.len)} m` })),
        a && h('div', { className: 'kv-muted', textContent: `Från ${endName(c, a)}${b ? ` till ${endName(c, b)}` : ''}` }),
        f != null && bar(f),
        f == null ? h('div', { className: 'kv-muted', textContent: 'Ska inte isoleras enligt modellen.' })
          : stepButton(f === 1 ? `✓ ${D.cap(name)} är ${x.done}` : `Markera ${name} som ${x.done}`, () => cableDrawn(g, focusCab, i, x), { disabled: f === 1 }),
        sel && h('button', { type: 'button', className: 'kv-link', textContent: `Visa alla ${W.lines} igen`, onclick: () => { st.cable = null; render(); draw(true); } }));
    };
    const detail = {}, values = {};
    for (const x of STEPS) {
      const p = progress(g, x);
      values[x.id] = x.kind === 'line' ? pct(p.done, p.total) : x.kind === 'points' ? `${p.done}/${p.total}` : p.done ? 'klart' : 'nej';
      detail[x.id] = x.kind === 'line' ? [`${num(p.done)} av ${num(p.total)} m`, focusCab && x === now && cabCard(x), x === now && left.length > 0 && x.how, x === now && left.length > 1 && allButton(`Markera alla ${left.length} ${W.lines} på en gång`, () => allDrawn(g, x))]
        : x.kind === 'points' ? [`${p.done} av ${p.total} ${W.devs}`, 'Tryck i ritningen eller listan, eller ring in flera med fingret.', p.total - p.done > 1 && allButton(`Markera alla ${p.total - p.done} ${W.devs} på en gång`, () => mountMany(g.devices.map((d) => ({ g, d }))))]
          : p.done ? [`✓ ${D.cap(x.done)}`, stepButton('Ångra', () => toggleStep(g, x), { className: 'kv-mini' })] : [`Inte ${x.done}`, stepButton(`Markera ${W.theGroup} som ${x.done}`, () => toggleStep(g, x))];
      detail[x.id] = detail[x.id].filter(Boolean);
    }
    const what = g.split ? count(cabs.length, W.line, W.lines) : `räknar ${W.lines}…`;
    return [h('header', { className: 'kv-head' }, back, close),
      h('div', { className: 'kv-title' },
        h('b', {}, h('span', { className: 'kv-sw', style: `background:${colorOfGroup(c, g)}` }), D.groupName(g.id), groupDone(g) && h('span', { className: 'kv-badge', textContent: '✓ Klar' }))),
      h('div', { className: 'kv-muted', textContent: `${D.groupInfo(g) || W.noType} · ${what} · ${num(g.len)} m i modellen` }),
      g.len <= 0 && h('p', { className: 'kv-note', textContent: `Inga ${W.lines} här på ${st.floor}. Här följs bara ${W.devs} upp.` }),
      stepper(shares, values, detail),
      checklistBox(c, g),
      h('div', { className: 'kv-actions' },
        h('button', { type: 'button', textContent: 'Visa i 3D', title: 'Ställ 3D-kameran vid det som är valt', onclick: () => goto3d(cabs[st.cable]?.segs ?? (g.cables.length ? g.cables : g.devices)) }),
        h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('div', { className: 'kv-subrow' }, h('span', { className: 'kv-sub', textContent: g.len > 0 ? D.cap(`${W.lines} och ${W.devs}`) : `${D.cap(W.devs)} (${g.devices.length})` }),
        h('span', { className: 'kv-legend' }, g.len > 0 && h('span', { className: 'kv-dot cab on' }), g.len > 0 && pen.done, h('span', { className: 'kv-dot on' }), 'monterad')),
      cabs.length > 0 && h('div', { className: 'kv-listtools' },
        listed.size > 0 && h('button', { type: 'button', className: 'kv-mini', textContent: anyOpen ? 'Fäll ihop alla' : `Visa alla ${W.devs}`, onclick: toggleAll }),
        h('button', { type: 'button', className: 'kv-mini', ariaPressed: String(st.hideDone), textContent: st.hideDone ? `Visa klara (${nDone})` : `Dölj klara (${nDone})`, disabled: !nDone && !st.hideDone, onclick: toggleDone })),
      h('ul', { className: 'kv-list kv-cabs' }, ...rows.filter(visible).map((r) => (r.list ? bundleRow(r) : r.cab ? cabRow(r.cab, r.i) : devRow(r.head ? null : r.dev, r.under))))];
  }

  // ---------- ritningen ----------
  // Centralens grupper i var sin färg, eller den valda gruppens kablar (gruppens färg) och apparater (ringar).
  // Utan vald central: alla centraler i systemet, en färg per central. Det dragna ritar Platsvys märkpenna i grönt.
  function draw(fit = false) {
    const svg = ctx.svg;
    if (!st.open || !data || !ctx.planReady()) return svg.replaceChildren();
    if (st.view === 'trays' && !searching()) return drawTrays(fit);
    const { w, hgt } = ctx.planSize();
    svg.setAttribute('width', w);
    svg.setAttribute('height', hgt);
    const els = [], shown = [];
    const g = searching() ? null : group(), c = searching() ? null : central(), pen = penStep(g);
    // Det som är klart: apparater fylls med grönt, och kanaler likaså. Kablarnas gröna är märkpennans streck (shownMarks).
    const okDev = doneParts(ctx.regs(), POINTS.type), okDuct = D.whole ? doneParts(ctx.regs(), pen.type) : null;
    const [p0, p1] = [[0, 0], [1, 0]].map(ctx.toPx), pxPerM = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    // Kanaler ritas som på en ventilationsritning: en kontur i verklig bredd med fyllning. Alla konturer ligger under alla
    // fyllningar, så att kanaler och böjar smälter ihop. min: minsta bredd på skärmen (i --mw).
    const layers = { dim: [[], []], on: [[], []], ok: [[], []] };
    const pipe = (pts, w, color, state, min, round) => {
      const W1 = `max(calc(var(--mw, 3) * ${min}px), ${(w * pxPerM).toFixed(1)}px)`, [a, b] = pts.map(ctx.toPx);
      const at = { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, cls = `kv-pipe${round ? ' kv-round' : ''}${state === 'ok' ? ' kv-ok' : ''}`;
      const fill = el('line', { ...at, class: `${cls} kv-fill` }, { strokeWidth: `calc(${W1} - var(--mw, 3) * 0.9px)`, ...(state !== 'ok' && { stroke: `color-mix(in srgb, ${color} 28%, #fff)` }) });
      layers[state][0].push(el('line', { ...at, class: cls }, { strokeWidth: W1, ...(state !== 'ok' && { stroke: color }) }));
      layers[state][1].push(fill);
    };
    const isOk = (k) => { const d = okDuct.get(k); return !!d && d.q >= d.len * 0.98; };
    const atT = (s, t) => [0, 1].map((i) => s.line[0][i] + t * (s.line[1][i] - s.line[0][i]));
    const endOk = (s, [p, q]) => { const iv = okDuct.get(s.key)?.iv; if (!iv) return false; const d = (e) => Math.min(Math.hypot(e[0] - p[0], e[1] - p[1]), Math.hypot(e[0] - q[0], e[1] - q[1])), t = d(s.line[0]) <= d(s.line[1]) ? 0 : 1; return iv.some(([x, y]) => x <= t + 0.005 && y >= t - 0.005); };
    // Systemets kanaler med böjarna emellan. dim(s): nedtonade (andra dimensioner, eller kanaler som inte ska isoleras).
    const network = (x, color, min, dim = () => false) => {
      const byKey = new Map(x.cables.map((s) => [s.key, s]));
      for (const j of (x.joints ??= jointsOf(x.cables, x.fittings ?? []))) pipe(j.line, j.w, color, j.keys.every((k) => dim(byKey.get(k))) ? 'dim' : j.keys.every((k) => endOk(byKey.get(k), j.line)) ? 'ok' : 'on', min, true);
      for (const s of x.cables) {
        const off = dim(s), ok = !off && isOk(s.key);
        pipe(s.line, s.w, color, off ? 'dim' : ok ? 'ok' : 'on', min);
        // Delvis klara kanaler: bara den delen är grön.
        if (!off && !ok) for (const [t0, t1] of okDuct.get(s.key)?.iv ?? []) pipe([atT(s, t0), atT(s, t1)], s.w, color, 'ok', min);
        shown.push(s);
      }
    };
    // I översikterna blir alla kablar i samma färg en form: tusentals linjer för sig gjorde zoomen seg.
    const strands = new Map();
    const line = (s, color, cls) => {
      const [a, b] = s.line.map(ctx.toPx);
      if (cls === 'kv-cable') strands.set(color, `${strands.get(color) ?? ''}M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`);
      else els.push(el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: cls }, { stroke: color }));
      shown.push(s);
    };
    const route = (s, color, cls) => (s.w != null ? (pipe(s.line, s.w, color, 'on', 1.4), shown.push(s)) : line(s, color, cls));
    const ring = (s, color, cls) => { const [cx, cy] = ctx.toPx(s.point); els.push(el('circle', { cx, cy, class: okDev.has(s.key) ? `${cls} kv-ok` : cls }, { stroke: color })); shown.push(s); };
    // I översikterna är apparaterna små prickar som växer när man zoomar in: 15 cm på ritningen, mellan 2 och 7 pixlar.
    // En form per färg (streck utan längd med runda ändar): tusentals cirklar för sig gjorde zoomen seg.
    const spots = new Map(), spot = (s, color) => { const k = okDev.has(s.key) ? '#16a34a' : color, [x, y] = ctx.toPx(s.point); spots.set(k, `${spots.get(k) ?? ''}M${x.toFixed(1)} ${y.toFixed(1)}h0`); };
    const spotLayer = () => [...spots].flatMap(([color, d]) => [['#fff', 0.7], [color, 0]].map(([stroke, more]) => el('path', { d, class: 'kv-spot' }, { stroke, strokeWidth: `calc(min(calc(var(--mw, 3) * 5.6px), max(calc(var(--mw, 3) * 1.8px), ${(0.3 * pxPerM).toFixed(1)}px)) + var(--mw, 3) * ${more}px)` })));
    const label = (segs, text, color, cls = 'kv-label') => {
      const longest = segs.reduce((a, b) => ((b.len ?? 0) > (a?.len ?? 0) ? b : a), null);
      if (!longest) return;
      const [a, b] = longest.line.map(ctx.toPx);
      els.push(el('text', { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, class: cls }, { fill: color }, text));
    };
    let fitTo = shown;
    if (searching()) {
      // Sökträffarna, i centralens färg. Utan sökord: tomt, så att ritningen inte visar något som inte är en träff.
      const r = query() ? findings() : null;
      for (const x of r ? [...r.centrals, ...r.cables] : []) for (const s of x.shapes) route(s, colorIn(x), 'kv-cable');
      for (const x of r?.devices ?? []) for (const s of x.shapes) ring(s, colorIn(x), 'kv-dev');
    } else if (g) {
      // Gruppens kablar med nummer i dragordning; en vald kabel ritas tjockare och de andra tonas ned.
      const color = colorOfGroup(c, g), cabs = cablesOf(g), sel = cabs[st.cable], inSel = new Set(sel?.segs ?? []);
      // Den valda kabelns stegar som ett grått band under kabeln, och en punkt där kabeln lämnar en stege.
      const used = new Set((sel?.route ?? []).flatMap((l) => [...l.used]));
      for (const t of used) line(t, '#5d6570', 'kv-tray');
      const now = pick(stepsOf(g)), dim = (s) => (sel && !inSel.has(s)) || (!!pen.item && !pen.item(s.p));
      if (D.whole) network(g, color, 2, now.kind === 'points' ? () => true : dim);
      else for (const s of g.cables) line(s, color, dim(s) ? 'kv-route kv-dim' : sel ? 'kv-route kv-sel' : 'kv-route');
      (sel?.route ?? []).forEach((l, k, r) => { if (l.kind === 'tray' && r[k + 1] && r[k + 1].kind !== 'tray') { const [cx, cy] = ctx.toPx(l.to); els.push(el('circle', { cx, cy, class: 'kv-exit' }, { stroke: color })); } });
      // Ventilation: donen är ringar när steget Don är valt, annars prickar så att de inte skymmer kanalerna.
      for (const s of g.devices) if (D.whole && now.kind !== 'points' && !st.hits?.has(s.key)) spot(s, color); else ring(s, color, st.hits?.has(s.key) ? 'kv-dev kv-hit' : 'kv-dev');
      els.push(...spotLayer());
      if (D.id === 'el') label(g.cables, `${D.gr(g.id)} · ${D.groupInfo(g)}`, color);
      // Korta dimensioner får ingen etikett, annars ligger de på varandra.
      cabs.forEach((cab, i) => (!cab.name || (now.kind !== 'points' && (cab.len >= 3 || cab === sel))) && label(cab.segs, cab.name ?? String(i + 1), color, cab.name ? 'kv-label' : i === st.cable ? 'kv-num kv-num-sel' : 'kv-num'));
      const hits = st.hits ? g.devices.filter((d) => st.hits.has(d.key)) : [];
      if (sel) fitTo = sel.segs; else if (hits.length) fitTo = hits;
    } else if (c && st.view === POINTS.id) {
      // Alla centralens apparater, i gruppens färg; ett rum som valts i listan zoomas till.
      const devs = [];
      for (const x of groupsOf(c)) { const color = colorOfGroup(c, x); if (D.whole) network(x, color, 1.4, () => true); else for (const s of x.cables) line(s, color, 'kv-cable kv-dim'); for (const d of x.devices) { ring(d, color, 'kv-dev'); devs.push(d); } }
      fitTo = st.room ? devs.filter((d) => roomOf(d.p) === st.room) : devs;
    } else if (c) {
      // Prickarna ovanpå alla linjer, och etiketterna överst.
      const gs = groupsOf(c).map((x) => [x, colorOfGroup(c, x)]);
      for (const [x, color] of gs) if (D.whole) network(x, color, 1.4); else for (const s of x.cables) line(s, color, 'kv-cable');
      for (const [x, color] of gs) for (const s of x.devices) spot(s, color);
      els.push(...spotLayer());
      for (const [x, color] of gs) label(x.cables, D.gr(x.id), color);
    } else {
      const gs = [...centrals().values()].flatMap((x) => [...x.groups.values()].map((y) => [y, colorOfCentral(x.id)]));
      for (const [x, color] of gs) if (D.whole) network(x, color, 1.4); else for (const s of x.cables) line(s, color, 'kv-cable');
      for (const [x, color] of gs) for (const s of x.devices) spot(s, color);
      els.push(...spotLayer());
    }
    const layer = (cls, ...kids) => { const e = el('g', { class: cls }, {}); e.append(...kids); return e; };
    svg.replaceChildren(layer('kv-pipes kv-off', ...layers.dim.flat()), layer('kv-pipes', ...layers.on[0], ...layers.ok[0], ...layers.on[1], ...layers.ok[1]), layer('kv-pipes kv-under'),
      ...[...strands].map(([stroke, d]) => el('path', { d, class: 'kv-cable' }, { stroke })), ...els);
    if (fit && fitTo.length) ctx.fitToShapes(fitTo);
    ctx.setPen({ color: DONE, min: g ? 12 : 8, filter: shownMarks(), onStroke: g ? onStroke : c && st.view === POINTS.id ? onMountStroke : null, onMove: g && D.whole ? onMove : null });
    sync3d();
  }
  // 3D-kameran till mitten av det längsta segmentet (eller första apparaten).
  function goto3d(shapes) {
    const lines = shapes.filter((s) => s.line), s = lines.sort((a, b) => (b.len ?? 0) - (a.len ?? 0))[0];
    const p = s ? [(s.line[0][0] + s.line[1][0]) / 2, (s.line[0][1] + s.line[1][1]) / 2] : shapes.find((x) => x.point)?.point;
    if (p) ctx.goto3d(p);
  }
  // ---------- 3D: det valda lyser, resten tonas ned (applyObjectSearch + FADED) ----------
  const GUIDS_MAX = 300;
  const guidRules = (shapes) => [...new Set(shapes.map((s) => String(s.key).split('@')[0]))].slice(0, GUIDS_MAX).map((guid) => [{ buildingId: bid, propKey: 'GUID', propValue: guid }]);
  function sync3d() {
    if (!st.open || !data || !bid) return ctx.show3d(null);
    const c = central(), g = group();
    if (searching()) {
      const r = query() ? findings() : null, shapes = r ? [...r.centrals, ...r.cables, ...r.devices].flatMap((x) => x.shapes) : [];
      return ctx.show3d(shapes.length && shapes.length <= GUIDS_MAX ? { rules: guidRules(shapes) } : null); // fler än så blir en för lång fråga
    }
    if (st.view === 'trays') {
      const sel = fills?.[st.tray];
      if (sel) return ctx.show3d({ rules: guidRules([sel.tray, ...[...sel.cables.values()].flatMap((x) => x.segs)]) });
      const kind = { buildingId: bid, propKey: '@kind', propValue: 'Cable carrier segment' };
      const onFloor = { buildingId: bid, psetName: 'Location', propKey: 'Floor by position', propValue: st.floor };
      return ctx.show3d({ rules: TRAY_TYPES.map((v) => [kind, onFloor, { buildingId: bid, propKey: 'Type Name', propValue: v, operator: 'contains' }]) });
    }
    const sel = g && cablesOf(g)[st.cable];
    if (sel) return ctx.show3d({ rules: guidRules([...sel.segs, ...sel.ends.filter((e) => e !== 'central')]) });
    const rules = inBuilding(g ? D.find3d.group(g, st.floor) : c ? D.find3d.top(c.id, st.floor) : st.system && D.find3d.system(st.system, st.floor));
    if (rules) return ctx.show3d({ rules });
    const shapes = g ? [...g.cables, ...g.devices] : c ? groupsOf(c).flatMap((x) => [...x.cables, ...x.devices]) : []; // ingen egenskap att söka på
    ctx.show3d(shapes.length && shapes.length <= GUIDS_MAX ? { rules: guidRules(shapes) } : null);
  }
  // Stegarna färgade efter fyllnad (grön under 50 %, orange under 80 %, röd däröver); vald stege med sina kablar.
  function drawTrays(fit) {
    const svg = ctx.svg, els = [];
    if (!fills) { svg.replaceChildren(); return ctx.setPen({ color: DONE, filter: shownMarks(), onStroke: null }); }
    const { w, hgt } = ctx.planSize();
    svg.setAttribute('width', w);
    svg.setAttribute('height', hgt);
    const line = (s, color, cls) => { const [a, b] = s.line.map(ctx.toPx); els.push(el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: cls }, { stroke: color })); };
    const sel = fills[st.tray];
    for (const f of fills) if (f.cables.size && f !== sel) line(f.tray, fillColor(f.fill), sel ? 'kv-tray kv-dim' : 'kv-tray kv-tray-fill');
    if (sel) {
      line(sel.tray, fillColor(sel.fill), 'kv-tray kv-tray-sel');
      for (const x of sel.cables.values()) for (const s of x.segs) line(s, colorOfId(x.central), 'kv-cable');
    }
    svg.replaceChildren(...els);
    const fitTo = sel ? [sel.tray] : fills.filter((f) => f.cables.size).map((f) => f.tray);
    if (fit && fitTo.length) ctx.fitToShapes(fitTo);
    ctx.setPen({ color: DONE, filter: shownMarks(), onStroke: null, onTap: tapTray });
    sync3d();
  }
  // Ett tryck i ritningen väljer stegen närmast (inom stegens bredd + 15 skärmpixlar).
  function tapTray(p, mpp) {
    if (!fills) return false;
    let best = null;
    for (const [i, f] of fills.entries()) {
      if (!f.cables.size) continue;
      const d = distToStroke(p, f.tray.line) - f.width / 2;
      if (d <= 15 * mpp && (!best || d < best.d)) best = { i, d };
    }
    if (!best) return false;
    selectTray(best.i);
    return true;
  }
  function el(tag, attrs, style, text) {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    Object.assign(e.style, style);
    if (text) e.textContent = text;
    return e;
  }

  // Det gröna (dragen kabel, monterade apparater) följer det som visas: gruppen, centralen, systemet, eller
  // grupperna på den valda stegen. Annars hängde andra gruppers markeringar kvar i varje vy.
  function shownMarks() {
    const c = central(), g = group(), pen = penStep(searching() ? null : g);
    const isMark = (r) => !D.whole && !!r.central && r.type === pen.type;
    if (searching()) {
      const r = query() ? findings() : null, keys = new Set(r ? [...r.cables, ...r.devices].map((x) => `${x.central}|${x.group}`) : []), whole = new Set(r?.centrals.map((x) => x.central));
      return (x) => isMark(x) && (whole.has(x.central) || keys.has(`${x.central}|${x.group}`));
    }
    if (st.view === 'trays') {
      const sel = fills?.[st.tray], keys = new Set(sel ? [...sel.cables.values()].map((x) => `${x.central}|${x.group}`) : []);
      return (r) => r.type === 'Kabeldragning' && keys.has(`${r.central}|${r.group}`);
    }
    if (g) return (r) => isMark(r) && r.central === c.id && r.group === g.id;
    if (c) return (r) => isMark(r) && r.central === c.id;
    return (r) => isMark(r) && r.system === st.system;
  }

  // ---------- markera ----------
  function onStroke({ path, tap, mpp }) {
    const g = group();
    if (!g) return;
    if (D.whole) return markWhole(g, path, tap, mpp);
    const x = penStep(g), r = (ctx.PEN_PX / 2 + 2) * mpp;
    if (tap) {
      const hit = covered([path[0]], g.devices, Math.max(r, 14 * mpp))[0];
      return hit ? toggleMount(g, hit.shape) : ctx.say(`Tryck på en ring för att markera ${W.dev === 'don' ? 'donet' : 'apparaten'} som monterad, eller dra längs ${W.theLine}.`);
    }
    // En ring runt apparater bockar av alla inuti (lasso); annars markerar draget kabeln.
    if (isLoop(path, 30 * mpp)) {
      const inn = g.devices.filter((d) => inside(d.point, path));
      if (inn.length) return mountMany(inn.map((d) => ({ g, d })));
    }
    // Är en kabel vald markeras bara den, så att ett drag längs ett stråk med flera av gruppens kablar inte tar alla.
    const sel = cablesOf(g)[st.cable];
    const hits = covered(path, (sel ? sel.segs : g.cables).filter((c) => !x.item || x.item(c.p)), r);
    if (!hits.length) return ctx.say(`${x.title}: inget i ${D.gr(g.id)} under pennan. Dra längs den färgade linjen.`);
    commitCables(g, x, path, hits.map(({ shape: s, from, to }) => [s.key, r3(s.len ?? 0), [...s.line[0], ...s.line[1]], [r3(from), r3(to)]]));
  }
  // ---------- kanaler och don (ventilation) ----------
  // Steget avgör vad pennan tar: kanaler (Kanal, Isolera) eller don. Pennan tar den del av kanalen den följer, och korta
  // kanaler hela. En ring tar det som ligger inuti. Ett tryck växlar sträckan mellan två avstick (cutsOf).
  const R = (mpp) => (ctx.PEN_PX / 2 + 2) * mpp, SHORT_DUCT = 3;
  const lenXY = (s) => Math.hypot(s.line[1][0] - s.line[0][0], s.line[1][1] - s.line[0][1]);
  const at = (s, t) => [0, 1].map((i) => s.line[0][i] + t * (s.line[1][i] - s.line[0][i]));
  const cuts = (g, s) => (s.cuts ??= cutsOf(s, g.cables));
  const ductsFor = (g, x) => segsOf(g, x).filter((s) => st.cable == null || cablesOf(g)[st.cable].segs.includes(s));
  // Kanalerna under draget eller i ringen: [{ shape, from, to }]. Ändarna fäster i närmaste avstick inom 0,7 m.
  function under(g, x, path, mpp) {
    const list = ductsFor(g, x), snap = (s, t) => { const n = cuts(g, s).reduce((p, q) => (Math.abs(q - t) < Math.abs(p - t) ? q : p)); return Math.abs(n - t) * lenXY(s) < 0.7 ? n : t; };
    let hits = [];
    if (isLoop(path, 30 * mpp)) {
      for (const s of list) {
        const n = Math.max(2, Math.ceil(lenXY(s) / 0.25)), ts = Array.from({ length: n + 1 }, (_, i) => i / n).filter((t) => inside(at(s, t), path));
        if (ts.length > n / 2 || (ts.at(-1) - ts[0]) * lenXY(s) > 1) hits.push({ shape: s, from: ts[0], to: ts.at(-1) });
      }
    }
    if (!hits.length) hits = covered(path, list, R(mpp) / 2); // kanalens egen bredd räknas redan
    return hits.map(({ shape: s, from, to }) => (lenXY(s) <= SHORT_DUCT ? { shape: s, from: 0, to: 1 } : { shape: s, from: snap(s, from), to: snap(s, to) })).filter((y) => y.to > y.from);
  }
  // Medan man drar: det som är under pennan blir grönt direkt, så att man ser vad man får med.
  function onMove(path, mpp) {
    const box = ctx.svg.querySelector('.kv-under'), g = group(), x = g && pick(stepsOf(g));
    if (!box) return;
    const [p, q] = [[0, 0], [1, 0]].map(ctx.toPx), k = Math.hypot(q[0] - p[0], q[1] - p[1]);
    box.replaceChildren(...(x?.kind === 'line' && path.length > 1 ? under(g, x, path, mpp) : []).map(({ shape: s, from, to }) => {
      const [a, b] = [at(s, from), at(s, to)].map(ctx.toPx);
      return el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'kv-pipe kv-live' }, { strokeWidth: `max(calc(var(--mw, 3) * 2px), ${((s.w ?? 0) * k).toFixed(1)}px)` });
    }));
  }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const partOf = (s, from, to) => [s.key, r3(s.len ?? 0), [...s.line[0], ...s.line[1]], [r3(from), r3(to)]];
  function markWhole(g, path, tap, mpp) {
    const x = pick(stepsOf(g));
    if (x.kind === 'once') return ctx.say('Välj steget Kanal, Isolera eller Don för att markera i ritningen.');
    if (tap) {
      const duct = x.kind === 'line' && nearest(path[0], ductsFor(g, x), 14 * mpp);
      if (duct) return toggleDuct(g, x, duct, path[0]);
      const don = covered([path[0]], g.devices, 14 * mpp)[0]?.shape;
      return don ? toggleMount(g, don) : ctx.say(x.kind === 'points' ? 'Tryck på ett don, dra över flera eller ring in dem.' : `${x.title}: tryck på en kanal, dra längs flera eller ring in dem.`);
    }
    if (x.kind === 'points') {
      const inn = isLoop(path, 30 * mpp) ? g.devices.filter((d) => inside(d.point, path)) : [], list = inn.length ? inn : covered(path, g.devices, R(mpp)).map((y) => y.shape);
      return list.length ? mountMany(list.map((d) => ({ g, d }))) : ctx.say(`Inga don i ${D.gr(g.id)} under pennan.`);
    }
    const hits = under(g, x, path, mpp);
    return hits.length ? commitCables(g, x, path, hits.map((y) => partOf(y.shape, y.from, y.to))) : ctx.say(`${x.title}: inget i ${D.gr(g.id)} under pennan.`);
  }
  // Kanalen under fingret: den vars kant ligger närmast, och den smalaste av flera (en stickkanal över en stamkanal).
  function nearest(p, list, slack) {
    return list.map((s) => ({ s, d: Math.max(0, distToStroke(p, s.line) - (s.w ?? 0) / 2) })).filter((x) => x.d <= slack).sort((a, b) => a.d - b.d || (a.s.w ?? 0) - (b.s.w ?? 0))[0]?.s;
  }
  async function toggleDuct(g, x, s, p) {
    const L = lenXY(s) || 1, t = Math.max(0, Math.min(1, ((p[0] - s.line[0][0]) * (s.line[1][0] - s.line[0][0]) + (p[1] - s.line[0][1]) * (s.line[1][1] - s.line[0][1])) / (L * L)));
    const c = cuts(g, s), i = Math.min(c.length - 2, c.findLastIndex((y) => y <= t)), [t0, t1] = [c[i], c[i + 1]];
    const iv = doneParts(regsOf(g.central, g.id), x.type).get(s.key)?.iv ?? [];
    if (!iv.some(([a, b]) => t >= a - 0.002 && t <= b + 0.002)) return commitCables(g, x, [at(s, (t0 + t1) / 2)], [partOf(s, t0, t1)]);
    const before = states([g]);
    await dropPart(g, x.type, s.key, [t0, t1]);
    after(`Ångrat: ${x.undo}, ${K.type(s.p) ?? ''} ${num((s.len ?? 0) * (t1 - t0))} m (${D.gr(g.id)})`, [g], before);
  }
  // Tar bort en del ur registreringarna. En markering av flera har flera delar: den tas bort och resten sparas igen.
  async function dropPart(g, type, k, iv) {
    for (const r of regsOf(g.central, g.id).filter((y) => y.type === type && y.parts?.some((p) => p[0] === k))) {
      await ctx.remove(r.id);
      const rest = dropInterval(r.parts, k, iv);
      if (rest.length) await ctx.save({ kind: r.kind, type, unit: r.unit, points: r.kind === 'point' ? rest.map((p) => p[2]) : r.points, parts: rest, central: r.central, group: r.group, system: r.system, batch: r.batch });
    }
  }
  async function commitCables(g, x, points, parts) {
    const before = markedOf(regsOf(g.central, g.id), x.type);
    const added = markedOf([...regsOf(g.central, g.id), { type: x.type, parts }], x.type) - before;
    if (added < 0.005) return ctx.say(`Redan markerat som ${x.done} i ${D.gr(g.id)}.`);
    await ctx.save({ kind: 'line', type: x.type, unit: 'm', points, parts, central: g.central, group: g.id, system: g.system });
    if (progress(g, x).share === 1) st.step = st.cable = null; // steget klart: rutan går vidare till nästa
    after(`${x.title}, ${D.gr(g.id)}: +${num(added)} m (${num(progress(g, x).done)} av ${num(lenOf(g, x))} m)`, [g]);
  }
  const wholeParts = (segs, x) => segs.filter((s) => !x.item || x.item(s.p)).map((s) => [s.key, Math.round((s.len ?? 0) * 1000) / 1000, [...s.line[0], ...s.line[1]], [0, 1]]);
  async function allDrawn(g, x) { st.step = x.id; await commitCables(g, x, [g.cables[0]?.line[0] ?? [0, 0]], wholeParts(g.cables, x)); draw(); }
  // En hel kabel klar (från kortet): alla dess segment. Var den vald går valet vidare till nästa i ordningen.
  async function cableDrawn(g, cab, i, x) {
    const chosen = st.cable != null;
    st.step = x.id; // stanna i steget tills det är klart
    // Sista kabeln: ta även stumparna (under 0,5 m) som splitCables inte räknar som kablar, så att alla meter kommer med.
    const last = cablesOf(g).every((y) => y === cab || (cableDone(g, y, x) ?? 1) === 1), inCable = new Set(cablesOf(g).flatMap((y) => y.segs)), stumps = g.cables.filter((y) => !inCable.has(y));
    await commitCables(g, x, [cab.segs[0]?.line[0] ?? [0, 0]], wholeParts(last ? [...cab.segs, ...stumps] : cab.segs, x));
    const next = cablesOf(g).findIndex((y, k) => k > i && (cableDone(g, y, x) ?? 1) < 1);
    st.cable = chosen && next >= 0 ? next : null;
    render();
    draw(chosen);
  }
  // Koppla in eller Kontrollera för gruppen: ett tryck markerar, ett till ångrar.
  async function toggleStep(g, x) {
    const k = stepKey(g, x), before = states([g]);
    const list = regsOf(g.central, g.id).filter((r) => r.type === x.type && r.parts?.some((p) => p[0] === k));
    if (list.length) for (const r of list) await ctx.remove(r.id);
    else {
      const at = g.cables[0]?.line[0] ?? g.devices[0]?.point ?? [0, 0];
      await ctx.save({ kind: 'point', type: x.type, unit: 'st', points: [at], parts: [[k, 1, at]], central: g.central, group: g.id, system: g.system });
    }
    after(`${list.length ? `Ångrat: ${x.undo}` : D.cap(x.done)} (${D.gr(g.id)})`, [g], before);
  }
  // Montera för hela centralen: ett tryck växlar en apparat, en ring eller ett drag över flera bockar av alla.
  function onMountStroke({ path, tap, mpp }) {
    const c = central();
    if (!c) return;
    const all = groupsOf(c).flatMap((g) => g.devices.map((d) => ({ g, d }))), byDev = new Map(all.map((x) => [x.d, x]));
    const r = (ctx.PEN_PX / 2 + 2) * mpp;
    if (tap) {
      const hit = covered([path[0]], all.map((x) => x.d), Math.max(r, 14 * mpp))[0];
      if (!hit) return ctx.say('Tryck på en ring, eller ring in flera.');
      const x = byDev.get(hit.shape);
      return toggleMount(x.g, x.d);
    }
    const inn = isLoop(path, 30 * mpp) ? all.filter((x) => inside(x.d.point, path)) : [];
    const under = covered(path, all.map((x) => x.d), r).map((hit) => byDev.get(hit.shape));
    const list = [...new Set([...inn, ...under])];
    if (!list.length) return ctx.say(`Inga ${W.devs} inuti eller under draget.`);
    mountMany(list);
  }
  // Flera apparater monterade på en gång: en registrering per grupp, med samma batch (Ångra tar alla).
  async function mountMany(list) {
    const todo = list.filter((x) => !mountedKeys(x.g.central, x.g.id).has(x.d.key));
    if (!todo.length) return ctx.say('Redan monterade.');
    if (todo.length > 20 && !confirm(`Bocka av ${todo.length} ${W.devs} som monterade?`)) return;
    const batch = crypto.randomUUID(), byGroup = new Map();
    for (const x of todo) (byGroup.get(x.g) ?? byGroup.set(x.g, []).get(x.g)).push(x.d);
    for (const [g, devs] of byGroup) {
      await ctx.save({ kind: 'point', type: POINTS.type, unit: 'st', points: devs.map((d) => d.point), parts: devs.map((d) => [d.key, 1, d.point]), central: g.central, group: g.id, system: g.system, batch });
    }
    after(`Monterade: ${count(todo.length, W.dev, W.devs)} i ${byGroup.size > 1 ? `${byGroup.size} ${W.groups}` : D.gr(todo[0].g.id)}`, [...byGroup.keys()]);
  }
  // Koppla in eller Kontrollera för flera grupper på en gång.
  async function stepMany(groups, x) {
    const batch = crypto.randomUUID();
    for (const g of groups) {
      const at = g.cables[0]?.line[0] ?? g.devices[0]?.point ?? [0, 0];
      await ctx.save({ kind: 'point', type: x.type, unit: 'st', points: [at], parts: [[stepKey(g, x), 1, at]], central: g.central, group: g.id, system: g.system, batch });
    }
    after(`${D.cap(x.done)}: ${count(groups.length, W.group, W.groups)}`, groups);
  }
  async function toggleMount(g, dev) {
    const before = states([g]);
    if (mountedKeys(g.central, g.id).has(dev.key)) {
      await dropPart(g, POINTS.type, dev.key);
      return after(`Ej monterad: ${K.name(dev.p)} (${D.gr(g.id)})`, [g], before);
    }
    await ctx.save({ kind: 'point', type: POINTS.type, unit: 'st', points: [dev.point], parts: [[dev.key, 1, dev.point]], central: g.central, group: g.id, system: g.system });
    after(`Monterad: ${K.name(dev.p)} (${D.gr(g.id)}, ${mounted(g)} av ${g.devices.length})`, [g]);
  }
  // Efter varje ändring: meddelande, ny panel, och checklistan i StreamBIM för de grupper som ändrats.
  // before: gruppernas läge före en ändring som tar bort något (states). Utan den bockas inget ur.
  function after(message, groups = [], before = null) { ctx.say(message); render(); draw(); if (groups.length) syncChecklist(groups, before); }
  const states = (groups) => new Map(groups.map((g) => [g, stepState(g)]));
  // Ångra kan gälla en annan grupp än den som visas: jämför alla grupper med markeringar på våningen, och skicka bara
  // dem som faktiskt ändrades.
  async function undo() {
    const marked = new Set(ctx.regs().map((r) => `${r.central}|${r.group}`));
    const before = states([...(data?.systems.values() ?? [])].flatMap((m) => [...m.values()]).flatMap((c) => [...c.groups.values()]).filter((g) => marked.has(`${g.central}|${g.id}`)));
    await ctx.undo(Object.fromEntries(STEPS.map((x) => [x.type, x.undo])), D.gr); // bara den här disciplinens markeringar
    draw();
    const changed = [...before].filter(([g, b]) => { const n = stepState(g); return Object.keys(b).some((s) => b[s] !== n[s]); }).map(([g]) => g);
    if (changed.length) syncChecklist(changed, before);
  }

  // ---------- checklistan i StreamBIM ----------
  // Vyn bockar i StreamBIM:s egen checklista, om en sådan finns (D.checklist). El: en per central (sökning på BIP Central),
  // grupperad efter BIP Grupp. Ventilation: en per våning, grupperad efter BIP SystemCode. Radens värde är gruppens id.
  // Punkterna kopplas efter titel (checkStep). Vad som bockas i och ur avgörs av checkChange.
  // Skrivningen kräver exakt de fält som StreamBIM:s egen app skickar, annars ignoreras statusen (provat 2026-12-01).
  // ponytail: en sida instanser (1 000); bläddra när en central har fler än 250 grupper.
  const DONE_ID = '3000', OPEN_ID = '2000', CL_FRESH = 15000; // ms: läses om när en central eller grupp öppnas efter det
  const clCache = new Map(); // central eller våning (scope) → { at, promise, loaded, value, error }; value: null (ingen checklista) | { wrong, by | search } (fel gruppering eller för bred sökning) | { id, name, items, rows }
  const ticked = (inst) => inst?.relationships.status.data?.id === DONE_ID;
  const scopeOf = (centralId) => D.checklist.scope(centralId, st.floor);
  async function readChecklist(scope) {
    const list = ((await ctx.api('checklists?page[limit]=200')).data ?? []).filter((x) => !x.attributes['is-draft']), right = (x) => D.checklist.groupBy(x.attributes['group-by']);
    const fits = async (c) => {
      const qid = c.relationships['ifc-query']?.data?.id;
      return !!qid && D.checklist.matches((await ctx.api(`ifc-queries/${qid}`)).data.attributes.rules, scope);
    };
    for (const c of list.filter(right)) {
      if (!await fits(c)) continue;
      const items = await Promise.all((c.relationships['checklist-items']?.data ?? []).map(async (r) => (await ctx.api(`checklist-items/${r.id}`)).data));
      const rows = new Map();
      for (const x of (await ctx.api(`checklist-item-instances?filter[checklist]=${c.id}&page[limit]=1000`)).data ?? []) {
        const gid = String(x.attributes.value), row = rows.get(gid) ?? rows.set(gid, new Map()).get(gid);
        row.set(x.relationships['checklist-item'].data.id, x);
      }
      return { id: c.id, name: c.attributes.name, rows,
        items: items.sort((a, b) => a.attributes.order - b.attributes.order).map((i) => ({ id: i.id, title: i.attributes.title, step: checkStep(D, i.attributes.title) })) };
    }
    // Rätt sökning men fel gruppering är det vanligaste felet: säg det, i stället för att checklistan saknas.
    // ponytail: prövar de 20 första, en fråga var.
    for (const c of list.filter((x) => !right(x)).slice(0, 20)) if (await fits(c)) return { wrong: c.attributes.name, by: String(c.attributes['group-by'] ?? 'typ').split('~').slice(0, 2).join(' ') };
    // Rätt gruppering men en sökning som inte pekar ut en enda central (eller våning), till exempel "börjar med" eller "eller".
    for (const c of list.filter(right)) {
      const qid = c.relationships['ifc-query']?.data?.id, rules = qid && (await ctx.api(`ifc-queries/${qid}`)).data.attributes.rules;
      if (!D.checklist.single(rules)) return { wrong: c.attributes.name, search: true };
    }
    return null;
  }
  // Läser checklistan. Under omläsning visas det förra. Ett fel visas i panelen och läses om först på begäran.
  function loadChecklist(centralId) {
    const scope = scopeOf(centralId), e = clCache.get(scope) ?? { value: null, loaded: false };
    clCache.set(scope, e);
    e.at = Date.now();
    const mine = e.promise = readChecklist(scope)
      .then((v) => { if (e.promise === mine) Object.assign(e, { value: v, loaded: true, error: null }); },
        (err) => { if (e.promise === mine) e.error = err.message || String(err); })
      .then(() => { if (st.open && st.central === centralId) render(); });
    return e;
  }
  const checklistFor = (centralId) => clCache.get(scopeOf(centralId)) ?? loadChecklist(centralId);
  // Gruppens läge per steg: true/false, eller null när steget inte gäller på våningen.
  const stepState = (g) => Object.fromEntries(Object.entries(stepsOf(g)).map(([k, v]) => [k, v == null ? null : v === 1]));
  // Samma fält som StreamBIM:s app skickar (ember serialize); statusen är det enda som ändras.
  async function setStatus(inst, statusId) {
    const R = (key) => ({ data: inst.relationships[key]?.data ?? null });
    await ctx.api(`checklist-item-instances/${inst.id}`, { method: 'PATCH', body: { data: { id: inst.id, type: 'checklist-item-instances',
      attributes: { options: inst.attributes.options ?? '', 'option-number': null, 'option-date': null, description: '', title: inst.attributes.title, 'due-date': null, starred: false, 'is-draft': true },
      relationships: { 'checklist-item': R('checklist-item'), checklist: R('checklist'), 'checklist-snapshot': { data: null }, 'signed-by-user': { data: null },
        'checklist-item-copies-meta': { data: null }, object: R('object'), building: R('building'), 'assigned-to-user': { data: null }, 'assigned-to-group': { data: null },
        status: { data: { type: 'statuses', id: statusId } } } } } });
    inst.relationships.status = { data: { type: 'statuses', id: statusId } };
  }
  // Raderna som ska ändras för gruppen: [[instans, 'done' | 'open', titel]].
  function checkChanges(cl, g, before) {
    const row = cl?.rows?.get(String(g.id)), now = stepState(g);
    return row ? cl.items.filter((it) => it.step && row.has(it.id)).map((it) => [row.get(it.id), checkChange(before?.get(g)?.[it.step] ?? null, now[it.step], ticked(row.get(it.id))), it.title]).filter(([, change]) => change) : [];
  }
  // En synkning i taget, så att två snabba tryck inte skriver om varandra.
  let clQueue = Promise.resolve();
  const syncChecklist = (groups, before = null) => (clQueue = clQueue.then(() => runSync(groups, before)));
  async function runSync(groups, before, retry = true) {
    const changed = [];
    try {
      for (const g of groups) {
        const e = checklistFor(g.central);
        await e.promise;
        if (e.error) throw new Error(e.error);
        for (const [inst, change, title] of checkChanges(e.value, g, before)) {
          await setStatus(inst, change === 'done' ? DONE_ID : OPEN_ID);
          changed.push(`${change === 'done' ? '✓' : '○'} ${title} ${D.gr(g.id)}`);
        }
      }
    } catch (err) {
      // StreamBIM skapar om raderna (nya id) när checklistan ändras: läs in den igen och försök en gång till.
      if (retry) { await Promise.all([...new Set(groups.map((g) => g.central))].map((c) => loadChecklist(c).promise)); return runSync(groups, before, false); }
      for (const g of groups) checklistFor(g.central).error = err.message || String(err);
      render();
      return ctx.say(`Checklistan i StreamBIM uppdaterades inte: ${err.message || err}`);
    }
    if (changed.length) { ctx.say(`Checklistan i StreamBIM: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` och ${changed.length - 3} till` : ''}`); render(); }
  }
  // Rutan om checklistan i central- och gruppvyn. Den syns alltid, så att det går att se om kopplingen finns.
  function checklistBox(c, g = null) {
    const e = checklistFor(c.id), cl = e.value?.rows && e.value;
    const box = (title, ...kids) => h('div', { className: 'kv-cl' }, h('small', { textContent: title }), ...kids.filter(Boolean));
    const button = (text, onclick) => h('button', { type: 'button', className: 'kv-mini', textContent: text, onclick });
    if (e.error) return box('Checklista i StreamBIM', h('span', { className: 'kv-cl-warn', textContent: `Fungerade inte: ${e.error}` }), button('Försök igen', () => { const p = loadChecklist(c.id).promise; render(); p.then(() => { if (!e.error) syncChecklist(g ? [g] : groupsOf(c)); }); }));
    if (!e.loaded) return box('Checklista i StreamBIM', h('span', { textContent: 'Läser…' }));
    if (e.value?.wrong) return box('Checklista i StreamBIM', h('span', { className: 'kv-cl-warn', textContent: e.value.search ? `"${e.value.wrong}" är rätt grupperad, men sökningen är för bred. Den ska ha ett enda villkor: ${D.checklist.key} är ${scopeOf(c.id)}.`
      : `"${e.value.wrong}" har rätt sökning men är grupperad efter ${e.value.by}. Ändra "Gruppera efter" till ${D.checklist.by} i StreamBIM.` }), button('Läs igen', () => { loadChecklist(c.id); render(); }));
    if (!cl) return box('Checklista i StreamBIM', h('span', { textContent: D.checklist.none(scopeOf(c.id)) }));
    const missing = (g ? [g] : groupsOf(c)).filter((x) => checkChanges(cl, x, null).length);
    const send = missing.length > 0 && button(g ? 'Bocka i det som är klart' : `Bocka i det som är klart (${count(missing.length, W.group, W.groups)})`, () => syncChecklist(missing));
    if (!g) {
      const rows = [...cl.rows.values()], full = rows.filter((r) => cl.items.every((it) => ticked(r.get(it.id)))).length, some = rows.filter((r) => cl.items.some((it) => ticked(r.get(it.id)))).length;
      return box(`Checklista i StreamBIM: ${cl.name}`, h('span', { textContent: `${full} av ${rows.length} ${W.groups} klara · ${some - full} påbörjade. Ett steg bockas i av sig självt när det är klart för hela ${W.theGroup}.` }), send);
    }
    const row = cl.rows.get(String(g.id));
    if (!row) return box(`Checklista i StreamBIM: ${cl.name}`, h('span', { textContent: `${D.groupName(g.id)} finns inte i checklistan.` }));
    return box(`Checklista i StreamBIM: ${cl.name}`, h('div', { className: 'kv-cl-items' }, ...cl.items.map((it) => {
      const on = ticked(row.get(it.id));
      return h('span', { className: `kv-cl-item${on ? ' on' : ''}`, textContent: `${on ? '✓' : '○'} ${it.title}` });
    })), send);
  }
  // Kort text i grupplistan: hur många punkter som är ibockade i StreamBIM, av vem som helst.
  const checklistText = (g) => {
    const cl = clCache.get(scopeOf(g.central))?.value, row = cl?.rows?.get(String(g.id)), n = row ? cl.items.filter((it) => ticked(row.get(it.id))).length : 0;
    return n ? `checklista ${n}/${cl.items.length}` : null;
  };

  // ---------- navigering ----------
  function setView(view) {
    Object.assign(st, { view, room: null, tray: null });
    if (view !== 'trays') fills = null;
    render();
    draw(true);
  }
  async function openTrays() {
    Object.assign(st, { view: 'trays', tray: null });
    render();
    try { fills = await fillOf(st.floor); } catch (e) { fills = []; ctx.say(`Kunde inte läsa stegarna: ${e.message || e}`); }
    render();
    draw(true);
  }
  function selectTray(i) { st.tray = i; render(); draw(true); ctx.panel.scrollTop = 0; }
  async function open(centralId, groupId = null, hits = null) {
    if (!centralId) st.q = '';
    Object.assign(st, { find: false, step: null, hits });
    st.central = centralId;
    st.group = groupId;
    st.cable = null;
    st.view = null;
    st.tray = null;
    st.room = null;
    if (centralId && Date.now() - (clCache.get(scopeOf(centralId))?.at ?? 0) > CL_FRESH) loadChecklist(centralId);
    remember();
    await splitGroup();
    render();
    draw(true);
    showHit();
  }
  // Rullar bara panelen (scrollIntoView flyttade hela sidan).
  function showHit() {
    const e = st.hits && ctx.panel.querySelector('.hit');
    if (e) ctx.panel.scrollTop += e.getBoundingClientRect().top - ctx.panel.getBoundingClientRect().top - ctx.panel.clientHeight / 2;
  }
  // Delar upp den valda gruppen i kablar en gång (behöver centralens läge för hemledningen).
  async function splitGroup() {
    const g = group();
    if (!g) return;
    if (g.split) return expandHits(g);
    if (D.trays) { // el: kablar i dragordning, och stegarna de ligger på
      render();
      const box = await centralBox(g.central);
      g.split ??= splitCables(g.cables, g.devices, box);
      const trays = await traysOf(st.floor);
      for (const cab of g.split) cab.route ??= routeOf(cab, trays);
    } else g.split = splitBySize(g.cables);
    expandHits(g);
  }
  // Sökta apparater ska synas i listan, även när kabelns apparater är ihopfällda.
  function expandHits(g) { if (st.hits) for (const d of g.devices) if (st.hits.has(d.key)) st.expanded.add(`${g.central}|${g.id}|${K.name(d.p)}`); if (st.hits) g.split.forEach((cab, i) => cab.ends.some((e) => st.hits.has(e.key)) && st.expanded.add(`${g.central}|${g.id}|${i}`)); }

  return {
    get open() { return st.open; },
    show() { st.open = true; refresh(true); },
    hide() { st.open = false; ctx.setPen(null); render(); ctx.svg.replaceChildren(); ctx.show3d(null); },
    floorChanged() { if (st.open) refresh(true); },
    planChanged() { if (st.open) draw(true); },
    regsChanged() { if (!st.open) return; render(); if (!redraw) redraw = requestAnimationFrame(() => { redraw = 0; draw(); }); }, // det gröna ligger i ritningen
  };
}
