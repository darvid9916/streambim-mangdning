// Kabelvyn i Platsvy: elektrikerns arbetslista per central och grupp, live ur StreamBIM.
// Flöde: system på våningen → central → grupp. Ritningen visar centralens grupper i var sin färg, eller den valda
// gruppens kablar och apparater. Märkpennan grönmarkerar dragen kabel längs gruppens väg, och ett tryck på en apparat
// markerar den som monterad. Framstegen sparas som registreringar (Kabeldragning, Montage) med central och grupp.
// Lärdomar från Kabelvy: arbeta per central och grupp, "Vad ska du göra?", Alla dragna.
import { SYSTEMS, indexCables, sumGroups, placeOf, natural, productOf, deviceName, splitCables, cableTypeOf, routeOf, trayFill, uniqTrays, trayName } from './kabelvy-data.js';
import { covered, isLoop, inside, distToStroke } from './markering.js';
import { markedOf, doneParts } from '../widgets/shared/delar.js';

// Färger per grupp eller central: väl åtskilda och synliga mot en vit ritning.
const PALETTE = ['#e6194b', '#3a86ff', '#f58231', '#911eb4', '#2a9d8f', '#f032e6', '#9a6324', '#469990', '#c1121f', '#6a4c93', '#bc6c25', '#1d3557'];
const DONE = '#2fe39a'; // samma gröna som märkpennan
const SVG = 'http://www.w3.org/2000/svg';
// Stegar och rännor som kablarna kan ligga på (Type Name innehåller). ponytail: testprojektet; konfigurerbart per projekt vid behov.
const TRAY_TYPES = ['Kabelstege', 'Kabelränna'];

export function createKabelvy(ctx) {
  const { $, h, store, num } = ctx;
  // view: null (central/grupp), 'trays' (stegar och fyllnad), 'mount' (montera, hela centralen), 'ink' / 'kontroll' (per grupp).
  const st = { open: false, floor: null, system: store.get('kabel-system'), central: null, group: null, cable: null, q: '', view: null, tray: null, room: null, help: false,
    expanded: new Set(), hideDone: store.get('kabel-dolj-klara') === '1' }; // utfällda kablar (central|grupp|nr), dölj klara
  const centralBoxes = new Map(); // central → Promise<[minX, minY, minZ, maxX, maxY, maxZ] | null>
  const cache = new Map(); // våning → Promise<{ systems, cables, devices }>
  const trayCache = new Map(); // våning → Promise<stegar och rännor som former>
  const fillCache = new Map(); // våning → Promise<fyllnad per stege, fullast först>
  let fills = null; // fyllnaden på våningen när Stegar är öppen
  let bid = null;   // byggnadens id (för sökningarna i 3D)
  let data = null, error = null, loadSeq = 0;

  // ---------- data ----------
  function load(floor) {
    if (!cache.has(floor)) {
      cache.set(floor, (async () => {
        const b = bid = await ctx.buildingId();
        const onFloor = { buildingId: b, psetName: 'Location', propKey: 'Floor by position', propValue: floor };
        const hasCentral = { buildingId: b, psetName: 'BIP', propKey: 'Central', operator: 'hasValue' };
        const c = await ctx.searchRows({ rules: [[{ buildingId: b, propKey: '@kind', propValue: 'Cable carrier segment' }, onFloor, hasCentral]] }, { max: 40000, page: 10000, fieldUnion: true });
        const d = await ctx.searchRows({ rules: [[onFloor, hasCentral, { buildingId: b, propKey: '@kind', propValue: 'Cable carrier segment', operator: '!=' }]] }, { max: 20000, page: 10000, fieldUnion: true });
        const cables = ctx.shapesOf(c.rows, c.header, 'Cable carrier segment');
        const devices = ctx.shapesOf(d.rows.filter((r) => r['IFC Type'] !== 'Cable carrier segment'), d.header, 'Device');
        return { systems: indexCables(cables, devices), cables: cables.length, devices: devices.length, allCables: cables };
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
    try { data = await load(floor); } catch (e) { if (my === loadSeq) error = e.message || e.code || String(e); }
    if (my !== loadSeq) return;
    if (data && (!st.system || !data.systems.has(st.system))) st.system = [...data.systems.keys()].sort()[0] ?? null;
    if (data && st.central && !centrals().has(st.central)) st.central = st.group = null;
    await splitGroup();
    if (st.view === 'trays' && data) fills = await fillOf(floor).catch(() => []);
    if (my !== loadSeq) return;
    render();
    draw(fit);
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
  const sysName = (code) => (SYSTEMS[code] ? `${SYSTEMS[code]} ${code}` : code);
  const lastPlace = () => { try { return JSON.parse(store.get('kabel-senast')); } catch { return null; } };
  const remember = () => store.set('kabel-senast', JSON.stringify({ floor: st.floor, system: st.system, central: st.central, group: st.group }));

  // ---------- framsteg (ur registreringarna på våningen) ----------
  const regsOf = (c, g) => ctx.regs().filter((r) => r.central === c && (g == null || r.group === g));
  const drawn = (g) => markedOf(regsOf(g.central, g.id), 'Kabeldragning');
  const mountedKeys = (c, g) => doneParts(regsOf(c, g), 'Montage');
  const mounted = (g) => { const d = mountedKeys(g.central, g.id); return g.devices.filter((x) => d.has(x.key)).length; };
  // Gruppens framsteg: kablar (meter) och apparater (antal) väger lika när båda finns. En grupp utan kablar på våningen
  // (bara apparater, kablarna dras från en annan våning) följs med apparaterna. Klar = allt draget och allt monterat.
  const groupShare = (g) => {
    const parts = [];
    if (g.len > 0) parts.push(Math.min(1, drawn(g) / g.len));
    if (g.devices.length) parts.push(mounted(g) / g.devices.length);
    return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
  };
  const groupDone = (g) => (g.len <= 0 || drawn(g) >= g.len * 0.98) && mounted(g) === g.devices.length && (g.len > 0 || g.devices.length > 0);
  const sumDone = (groups) => groups.reduce((s, g) => ({ m: s.m + Math.min(drawn(g), g.len), dev: s.dev + mounted(g), done: s.done + (g.len > 0 && drawn(g) >= g.len * 0.98 ? 1 : 0), klar: s.klar + (groupDone(g) ? 1 : 0) }), { m: 0, dev: 0, done: 0, klar: 0 });
  const shareText = (share, done) => (done ? '✓ Klar' : `${Math.round(share * 100)} %`);
  // Koppla in (hemledningen ansluten i centralen) och Kontrollera (gruppen godkänd): en registrering per grupp.
  const STEP = { Inkoppling: 'ink', Kontroll: 'kontroll' };
  const stepKey = (g, type) => `${g.central}|${g.id}|${STEP[type]}`;
  const stepDone = (g, type) => doneParts(regsOf(g.central, g.id), type).has(stepKey(g, type));
  const withCables = (groups) => groups.filter((g) => g.len > 0);
  // Gruppens kablar i dragordning (app/kabelvy-data.js), beräknade en gång när gruppen öppnas.
  const cablesOf = (g) => g.split ?? [];
  const cableDone = (g, cab) => {
    const d = doneParts(regsOf(g.central, g.id), 'Kabeldragning');
    return cab.len ? cab.segs.reduce((t, s) => t + Math.min(d.get(s.key)?.q ?? 0, s.len ?? 0), 0) / cab.len : 0;
  };
  const endName = (c, e) => (e === 'central' ? `central ${c.id}` : `${deviceName(e.p)}${placeOf(e.p).place ? ` ${placeOf(e.p).place}` : ''}`);
  const typeOfCable = (cab) => {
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
      h('button', { type: 'button', className: `kv-x${st.help ? ' on' : ''}`, textContent: '?', title: 'Så här fungerar Kablar', ariaLabel: 'Hjälp', ariaPressed: String(st.help), onclick: () => { st.help = !st.help; render(); } }),
      h('button', { type: 'button', className: 'kv-x', textContent: '✕', ariaLabel: 'Stäng kabelvyn', onclick: () => ctx.close() }));
    if (error) return box.replaceChildren(h('header', { className: 'kv-head' }, h('b', { textContent: `Kablar · ${st.floor}` }), close), h('p', { className: 'kv-muted', textContent: `Kunde inte läsa kablarna: ${error}` }));
    if (!data) return box.replaceChildren(h('header', { className: 'kv-head' }, h('b', { textContent: `Kablar · ${st.floor}` }), close), h('p', { className: 'kv-muted', textContent: 'Läser kablar och apparater ur modellen…' }));
    if (!data.systems.size) return box.replaceChildren(h('header', { className: 'kv-head' }, h('b', { textContent: `Kablar · ${st.floor}` }), close), h('p', { className: 'kv-muted', textContent: 'Inga kablar med central och grupp på våningen.' }));
    const g = group(), c = central();
    const view = st.view === 'trays' ? (fills && st.tray != null ? trayView(fills[st.tray], close) : traysView(close))
      : g ? groupView(c, g, close) : c && st.view === 'mount' ? mountView(c, close) : c && st.view ? stepsView(c, st.view, close) : c ? centralView(c, close) : startView(close);
    const out = view.filter(Boolean);
    out.splice(1, 0, crumbs(c, g), st.help && helpBox());
    box.replaceChildren(...out.filter(Boolean));
  }

  // Stigen: var man är (våning › system › central › grupp › kabel), där varje steg går att trycka på för att gå tillbaka.
  function crumbs(c, g) {
    const items = [[st.floor, () => { fills = null; open(null); }]];
    if (st.view === 'trays') {
      items.push(['Stegar', () => selectTray(null)]);
      if (fills && st.tray != null) items.push([trayName(fills[st.tray].tray.p)]);
    } else {
      if (st.system) items.push([sysName(st.system), () => open(null)]);
      if (c) items.push([`central ${c.id}`, () => open(c.id)]);
      if (c && !g && st.view) items.push([{ mount: 'Montera', ink: 'Koppla in', kontroll: 'Kontrollera' }[st.view]]);
      if (g) items.push([`gr ${g.id}`, () => open(c.id, g.id)]);
      if (g && st.cable != null) items.push([`kabel ${st.cable + 1}`]);
    }
    const last = items.length - 1;
    return h('nav', { className: 'kv-crumbs', ariaLabel: 'Var du är' }, ...items.flatMap(([text, go], i) => [
      i > 0 && h('span', { className: 'kv-sep', ariaHidden: 'true', textContent: '›' }),
      i < last && go ? h('button', { type: 'button', textContent: text, onclick: go }) : h('b', { textContent: text, ariaCurrent: i === last ? 'page' : null }),
    ].filter(Boolean)));
  }
  // Lathunden: kort, i den ordning man arbetar.
  function helpBox() {
    const rows = [
      ['Hitta', 'Våning (överst) → system → central → grupp → kabel. Stigen ovanför visar var du är; tryck på ett steg för att gå tillbaka.'],
      ['3D', 'Det du har valt lyser i 3D och resten tonas ned: centralen, gruppen, kabeln eller stegen. "Visa i 3D" ställer 3D-kameran där, på samma våning.'],
      ['Ritningen', 'Färgerna är centraler (på startsidan) eller grupper. Grönt är klart. Två fingrar (eller höger musknapp) flyttar ritningen, nyp eller hjul zoomar.'],
      ['Dra kabel', 'Öppna gruppen och dra fingret längs kabeln som är dragen. Kortet visar nästa kabel: kaplängd, från–till, och "Kabeln dragen".'],
      ['Montera', 'Tryck på en apparat (ring). Ring in flera med fingret för att bocka av alla inuti. I centralen: kortet Montera ger alla apparater per rum, med "Alla monterade".'],
      ['Koppla in, Kontrollera', 'Tryck på korten i centralen: en grupp i taget, eller alla som är redo med en knapp.'],
      ['Stegar', 'Startsidan → Stegar och fyllnad. Grön under 50 %, orange under 80 %, röd däröver. Tryck på en stege för kablarna på den.'],
      ['EL-ritning', 'Knappen uppe till höger i ritningen: lägg in våningens EL-ritning (PDF) och kalibrera den med fyra tryck (två punkter i båda ritningarna). Välj sedan StreamBIM, EL eller Båda som underlag.'],
      ['Checklista', 'Finns en checklista i StreamBIM för centralen (sökning på BIP Central, grupperad per BIP~Grupp) bockar Kablar i rätt rad när gruppen är klar. Gruppvyn visar raden.'],
      ['Ångra', 'Tar bort senaste markeringen, eller hela senaste avbockningen om du bockade av flera på en gång.'],
    ];
    return h('dl', { className: 'kv-help' }, ...rows.flatMap(([k, v]) => [h('dt', { textContent: k }), h('dd', { textContent: v })]));
  }

  function startView(close) {
    const last = lastPlace();
    const resume = last?.floor === st.floor && last.central && centrals().has(last.central) && !st.central && h('button', { type: 'button', className: 'kv-resume',
      onclick: () => { st.system = last.system; open(last.central, last.group); } },
      h('small', { textContent: 'Fortsätt där du var' }), h('b', { textContent: `${last.central}${last.group ? ` · gr ${last.group}` : ''}` }));
    const tabs = h('div', { className: 'kv-tabs' }, ...[...data.systems.keys()].sort().map((code) => h('button', { type: 'button', ariaPressed: String(code === st.system),
      onclick: () => { st.system = code; store.set('kabel-system', code); render(); draw(true); } },
      h('b', { textContent: SYSTEMS[code] ?? code }), h('small', { textContent: `${code} · ${data.systems.get(code).size}` }))));
    const q = st.q.trim().toLowerCase();
    // Mest kabel på våningen först: våningens egna centraler före dem vars kablar bara passerar.
    const list = [...centrals().values()].sort((a, b) => sumGroups(b.groups.values()).len - sumGroups(a.groups.values()).len || natural(a.id, b.id))
      .filter((c) => !q || c.id.toLowerCase().includes(q) || [...c.groups.values()].some((g) => [...g.types].some((t) => t.toLowerCase().includes(q))));
    const search = h('input', { type: 'search', className: 'kv-search', placeholder: 'Sök central eller kabeltyp', value: st.q,
      oninput: () => { st.q = search.value; const pos = search.selectionStart; render(); const s = ctx.panel.querySelector('.kv-search'); s.focus(); s.setSelectionRange(pos, pos); } });
    const trays = h('button', { type: 'button', className: 'kv-resume', onclick: () => openTrays() },
      h('small', { textContent: 'Stegar och fyllnad' }), h('b', { textContent: 'Vilka kablar ligger på stegarna?' }));
    return [h('header', { className: 'kv-head' }, h('b', { textContent: `Kablar · ${st.floor}` }), close), resume || '', trays, tabs, search,
      h('ul', { className: 'kv-list' }, ...list.map((c) => {
        const groups = [...c.groups.values()], s = sumGroups(groups), d = sumDone(groups);
        return h('li', { onclick: () => open(c.id) },
          h('span', { className: 'kv-sw', style: `background:${colorOfCentral(c.id)}` }),
          h('span', { className: 'kv-name', textContent: c.id }),
          h('span', { className: 'kv-txt', textContent: `${s.groups} grupper (${d.klar} klara) · ${num(s.len)} m · ${s.devices} app.` }),
          h('span', { className: `kv-pct${d.klar === groups.length ? ' done' : ''}` }, shareText(centralShare(groups), d.klar === groups.length)),
          bar(centralShare(groups)));
      })),
      h('p', { className: 'kv-muted', textContent: `Live ur modellen: ${data.cables} kabelsegment och ${data.devices} apparater med central och grupp på ${st.floor}.` })];
  }

  function centralView(c, close) {
    const groups = groupsOf(c), s = sumGroups(groups), d = sumDone(groups), wired = withCables(groups);
    const back = h('button', { type: 'button', className: 'kv-back', textContent: '‹ Alla centraler', onclick: () => open(null) });
    const card = (title, sub, a, b, unit, view) => h(view ? 'button' : 'div', { className: 'kv-card', ...(view && { type: 'button', onclick: () => setView(view) }) },
      h('b', { textContent: title }), h('small', { textContent: sub }),
      h('span', { className: 'kv-big', textContent: `${unit === 'm' ? num(a) : a} av ${unit === 'm' ? num(b) : b}${unit === 'm' ? ' m' : ''}` }), bar(b ? a / b : 0),
      view && h('span', { className: 'kv-open', textContent: 'Bocka av flera ›' }));
    const ink = wired.filter((g) => stepDone(g, 'Inkoppling')).length, ok = wired.filter((g) => stepDone(g, 'Kontroll')).length;
    return [h('header', { className: 'kv-head' }, back, close),
      h('div', { className: 'kv-title' }, h('b', { textContent: `Central ${c.id}` })),
      h('div', { className: 'kv-sub', textContent: 'Vad ska du göra?' }),
      h('div', { className: 'kv-muted', textContent: `${d.klar} av ${s.groups} grupper klara (dragna och monterade)` }),
      h('div', { className: 'kv-cards' }, card('Dra kabel', `${d.done} av ${wired.length} grupper dragna`, d.m, s.len, 'm'), card('Montera', 'apparater monterade', d.dev, s.devices, 'st', 'mount'),
        card('Koppla in', 'hemledningar anslutna', ink, wired.length, 'st', 'ink'), card('Kontrollera', 'grupper godkända', ok, wired.length, 'st', 'kontroll')),
      h('div', { className: 'kv-sub', textContent: 'Grupper' }),
      h('ul', { className: 'kv-list' }, ...groups.map((g) => {
        const m = Math.min(drawn(g), g.len), done = groupDone(g);
        const parts = [g.len > 0 ? `${[...g.types].join(', ')} · ${num(m)} av ${num(g.len)} m` : 'inga kablar på våningen', g.devices.length ? `${mounted(g)}/${g.devices.length} app.` : 'inga apparater'];
        return h('li', { className: done ? 'done' : '', onclick: () => open(c.id, g.id) },
          h('span', { className: 'kv-sw', style: `background:${colorOfGroup(c, g)}` }),
          h('span', { className: 'kv-name', textContent: `gr ${g.id}`, title: [...g.types].join(', ') }),
          h('span', { className: `kv-pct${done ? ' done' : ''}` }, shareText(groupShare(g), done)),
          h('span', { className: 'kv-txt', textContent: parts.join(' · ') }),
          bar(groupShare(g)));
      }))];
  }

  // ---------- bocka av i bulk: montera för hela centralen, per rum ----------
  // Rum = plats och zon ur Space Global Id. I testprojektet är platsen ibland hela våningsytan ("05-01"), så zonen skiljer åt.
  const roomOf = (p) => { const { place, zone } = placeOf(p); return [place, zone && `zon ${zone}`].filter(Boolean).join(' · ') || 'Utan rum'; };
  const backTo = (c) => h('button', { type: 'button', className: 'kv-back', textContent: `‹ Central ${c.id}`, onclick: () => setView(null) });
  function mountView(c, close) {
    const done = mountedKeys(c.id), devs = groupsOf(c).flatMap((g) => g.devices.map((d) => ({ g, d })));
    const rooms = new Map();
    for (const x of devs) { const k = roomOf(x.d.p); (rooms.get(k) ?? rooms.set(k, { place: k, list: [] }).get(k)).list.push(x); }
    const n = devs.filter((x) => done.has(x.d.key)).length;
    return [h('header', { className: 'kv-head' }, backTo(c), close),
      h('div', { className: 'kv-title' }, h('b', { textContent: `Montera · central ${c.id}` })),
      h('div', { className: 'kv-focus' }, h('b', { textContent: 'Monterade' }), h('span', { className: 'kv-big', textContent: `${n} av ${devs.length} apparater` }), h('span', { className: 'kv-pct big', textContent: pct(n, devs.length) }), bar(devs.length ? n / devs.length : 0)),
      h('p', { className: 'kv-hint', textContent: 'Ring in apparater med fingret, eller dra över dem, så bockas alla av på en gång, oavsett grupp. Tryck på en apparat för en i taget. Ångra tar tillbaka hela senaste avbockningen.' }),
      h('div', { className: 'kv-actions' }, h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('div', { className: 'kv-sub', textContent: `Per rum (${rooms.size})` }),
      h('ul', { className: 'kv-list' }, ...[...rooms.values()].sort((a, b) => natural(a.place, b.place)).map((r) => {
        const m = r.list.filter((x) => done.has(x.d.key)).length, all = m === r.list.length;
        const groups = [...new Set(r.list.map((x) => x.g.id))].sort(natural);
        return h('li', { className: `${all ? 'done' : ''}${st.room === r.place ? ' sel' : ''}`, title: 'Visa rummet i ritningen', onclick: () => { st.room = st.room === r.place ? null : r.place; render(); draw(true); } },
          h('span', { className: `kv-dot${all ? ' on' : m ? ' half' : ''}` }),
          h('span', { className: 'kv-name', textContent: r.place }),
          all ? h('span', { className: 'kv-pct done', textContent: '✓' })
            : h('button', { type: 'button', className: 'kv-mini kv-pct', textContent: 'Alla monterade', onclick: (e) => { e.stopPropagation(); mountMany(r.list); } }),
          h('span', { className: 'kv-txt', textContent: `${m} av ${r.list.length} monterade · gr ${groups.slice(0, 6).join(' · ')}${groups.length > 6 ? ` och ${groups.length - 6} till` : ''}` }));
      }))];
  }
  // Koppla in eller Kontrollera för centralens grupper: en i taget, eller alla som är redo.
  function stepsView(c, view, close) {
    const type = view === 'ink' ? 'Inkoppling' : 'Kontroll';
    const L = type === 'Inkoppling' ? { title: 'Koppla in', done: 'Inkopplad', all: 'Alla dragna grupper inkopplade', ready: 'dragna' }
      : { title: 'Kontrollera', done: 'Godkänd', all: 'Alla inkopplade grupper godkända', ready: 'inkopplade' };
    const wired = withCables(groupsOf(c));
    const ready = (g) => (type === 'Inkoppling' ? drawn(g) >= g.len * 0.98 : stepDone(g, 'Inkoppling'));
    const todo = wired.filter((g) => !stepDone(g, type) && ready(g)), n = wired.filter((g) => stepDone(g, type)).length;
    return [h('header', { className: 'kv-head' }, backTo(c), close),
      h('div', { className: 'kv-title' }, h('b', { textContent: `${L.title} · central ${c.id}` })),
      h('div', { className: 'kv-focus' }, h('b', { textContent: L.done }), h('span', { className: 'kv-big', textContent: `${n} av ${wired.length} grupper` }), h('span', { className: 'kv-pct big', textContent: pct(n, wired.length) }), bar(wired.length ? n / wired.length : 0)),
      h('div', { className: 'kv-actions' },
        h('button', { type: 'button', className: 'kv-primary', textContent: `${L.all} (${todo.length})`, disabled: !todo.length, onclick: () => stepMany(todo, type) }),
        h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('p', { className: 'kv-hint', textContent: `Tryck på en grupp för att bocka av eller ångra den. "Alla" tar bara grupper som är ${L.ready}.` }),
      h('ul', { className: 'kv-list' }, ...wired.map((g) => {
        const on = stepDone(g, type), m = Math.min(drawn(g), g.len);
        return h('li', { className: on ? 'done' : '', onclick: () => toggleStep(g, type, on ? `${L.title}: ångrat` : L.done) },
          h('span', { className: `kv-dot${on ? ' on' : ''}` }),
          h('span', { className: 'kv-name', textContent: `gr ${g.id}` }),
          h('span', { className: `kv-pct${on ? ' done' : ''}`, textContent: on ? `✓ ${L.done}` : ready(g) ? 'Redo' : '' }),
          h('span', { className: 'kv-txt', textContent: [[...g.types].join(', '), `${pct(m, g.len)} dragen`, type === 'Kontroll' && (stepDone(g, 'Inkoppling') ? 'inkopplad' : 'ej inkopplad')].filter(Boolean).join(' · ') }));
      }))];
  }

  // ---------- stegar och fyllnad ----------
  const trayDone = (x) => {
    const d = doneParts(regsOf(x.central, x.group), 'Kabeldragning');
    const L = x.segs.reduce((t, s) => t + (s.len ?? 0), 0);
    return L ? x.segs.reduce((t, s) => t + Math.min(d.get(s.key)?.q ?? 0, s.len ?? 0), 0) / L : 0;
  };
  function traysView(close) {
    const label = st.group ? `‹ Grupp ${st.group}` : st.central ? `‹ Central ${st.central}` : '‹ Kablar';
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
    const m = Math.min(drawn(g), g.len), dev = mounted(g), done = mountedKeys(c.id, g.id);
    const back = h('button', { type: 'button', className: 'kv-back', textContent: `‹ Central ${c.id}`, onclick: () => open(c.id) });
    const devices = [...g.devices].sort((a, b) => natural(placeOf(a.p).place ?? '', placeOf(b.p).place ?? ''));
    const cabs = cablesOf(g), sel = cabs[st.cable];
    const status = (f) => (f >= 0.98 ? 'Dragen' : f > 0 ? `Påbörjad ${Math.round(f * 100)} %` : 'Ej dragen');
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
    const finished = (i) => cableDone(g, cabs[i]) >= 0.98 && devsOf.get(i).every((d) => done.has(d.key));
    const nDone = cabs.filter((_, i) => finished(i)).length;
    const anyOpen = cabs.some((_, i) => st.expanded.has(ekey(i)));
    const visible = (r) => (r.cab ? !(st.hideDone && finished(r.i)) : r.under ? st.expanded.has(ekey(r.i)) && !(st.hideDone && finished(r.i)) : true);
    const toggleAll = () => { if (anyOpen) cabs.forEach((_, i) => st.expanded.delete(ekey(i))); else cabs.forEach((_, i) => devsOf.get(i).length && st.expanded.add(ekey(i))); render(); };
    const toggleDone = () => { st.hideDone = !st.hideDone; store.set('kabel-dolj-klara', st.hideDone ? '1' : '0'); render(); };
    const rest = devices.filter((d) => !listed.has(d));
    if (rest.length && cabs.length) rows.push({ head: true });
    rows.push(...rest.map((d) => ({ dev: d, under: false })));
    const cabRow = (x, i) => {
      const f = cableDone(g, x);
      return h('li', { className: `kv-cabrow${i === st.cable ? ' sel' : ''}`, onclick: () => { st.cable = i === st.cable ? null : i; render(); draw(true); } },
        h('span', { className: `kv-dot${f >= 0.98 ? ' on' : f > 0 ? ' half' : ''}` }),
        h('span', { className: 'kv-name', textContent: `${i + 1}. ${typeOfCable(x)}` }),
        h('span', { className: 'kv-pct', textContent: `${num(x.kapa)} m kapa` }),
        h('span', { className: 'kv-txt', textContent: [status(f), x.home && 'hemledning'].filter(Boolean).join(' · ') }),
        devsOf.get(i).length ? (() => {
          const open = st.expanded.has(ekey(i)), list = devsOf.get(i), m = list.filter((d) => done.has(d.key)).length;
          return h('button', { type: 'button', className: `kv-chev${open ? ' open' : ''}`, ariaExpanded: String(open), title: open ? 'Fäll ihop apparaterna' : 'Visa apparaterna',
            onclick: (e) => { e.stopPropagation(); if (open) st.expanded.delete(ekey(i)); else st.expanded.add(ekey(i)); render(); } },
            `${m}/${list.length} app. ${open ? '▾' : '▸'}`);
        })() : null);
    };
    const devRow = (x, under) => {
      if (!x) return h('li', { className: 'kv-listhead', textContent: `Övriga apparater (${rest.length})` });
      const on = done.has(x.key), { place } = placeOf(x.p);
      return h('li', { className: `kv-devrow${under ? ' under' : ''}`, title: on ? 'Monterad. Tryck för att ångra.' : 'Tryck när den är monterad.', onclick: () => toggleMount(g, x) },
        h('span', { className: `kv-dot${on ? ' on' : ''}` }), h('span', { className: 'kv-name', textContent: productOf(x.p) }),
        h('span', { className: 'kv-pct kv-place', textContent: place ?? '' }));
    };
    const step = (type, label, doneLabel) => {
      const on = stepDone(g, type);
      return h('button', { type: 'button', className: `kv-step${on ? ' on' : ''}`, ariaPressed: String(on), onclick: () => toggleStep(g, type, on ? `${label}: ångrat` : doneLabel) },
        h('span', { className: `kv-dot${on ? ' on' : ''}` }), on ? doneLabel : label);
    };
    // Den valda kabeln (eller nästa som inte är dragen) i ett eget kort, som i Kabelvy.
    const focusCab = sel ?? cabs.find((x) => cableDone(g, x) < 0.98);
    const cabCard = focusCab && (() => {
      const f = cableDone(g, focusCab), i = cabs.indexOf(focusCab);
      const [a, b] = focusCab.ends.length ? [focusCab.ends[0], focusCab.ends[1]] : [];
      return h('div', { className: 'kv-cab' },
        h('div', { className: 'kv-cab-head' }, h('b', { textContent: `${i + 1}. ${typeOfCable(focusCab)}${focusCab.home ? ' · hemledning' : ''}` }),
          h('span', { textContent: `kapa ${num(focusCab.kapa)} m · ${num(focusCab.len)} m i modellen` })),
        bar(f),
        h('div', { className: 'kv-muted', textContent: a ? `Från ${endName(c, a)}${b ? ` till ${endName(c, b)}` : ''}` : 'Ansluter inte till någon apparat i modellen.' }),
        h('div', { className: 'kv-actions' },
          h('button', { type: 'button', className: 'kv-primary', textContent: f >= 0.98 ? 'Kabeln är dragen' : 'Kabeln dragen', disabled: f >= 0.98, onclick: () => cableDrawn(g, focusCab, i) }),
          sel && h('button', { type: 'button', textContent: 'Visa alla', onclick: () => { st.cable = null; render(); draw(true); } })));
    })();
    return [h('header', { className: 'kv-head' }, back, close),
      h('div', { className: 'kv-title' },
        h('b', {}, h('span', { className: 'kv-sw', style: `background:${colorOfGroup(c, g)}` }), `Grupp ${g.id}`, groupDone(g) && h('span', { className: 'kv-badge', textContent: '✓ Klar' }))),
      h('div', { className: 'kv-muted', textContent: `${[...g.types].join(', ') || 'Kabeltyp saknas'} · ${g.split ? `${cabs.length} kablar` : 'räknar kablar…'} · ${num(g.len)} m i modellen` }),
      g.len > 0 ? h('div', { className: 'kv-focus' }, h('b', { textContent: 'Dra kabel' }), h('span', { className: 'kv-big', textContent: `${num(m)} av ${num(g.len)} m` }), h('span', { className: 'kv-pct big', textContent: pct(m, g.len) }), bar(g.len ? m / g.len : 0))
        : h('p', { className: 'kv-note', textContent: `Gruppens kablar finns inte på ${st.floor} (de dras från en annan våning). Här följs bara apparaterna upp: gruppen är klar när alla är monterade.` }),
      h('div', { className: 'kv-focus' }, h('b', { textContent: 'Montera' }), h('span', { className: 'kv-big', textContent: `${dev} av ${g.devices.length} apparater` }), h('span', {}), bar(g.devices.length ? dev / g.devices.length : 0)),
      g.len > 0 && h('div', { className: 'kv-steps' }, step('Inkoppling', 'Koppla in hemledningen', 'Hemledningen inkopplad'), step('Kontroll', 'Kontrollera gruppen', 'Gruppen godkänd')),
      checklistLine(g),
      g.len > 0 && (cabCard || ''),
      h('div', { className: 'kv-actions' },
        g.len > 0 && h('button', { type: 'button', textContent: 'Hela gruppen dragen', disabled: m >= g.len * 0.999, onclick: () => allDrawn(g) }),
        h('button', { type: 'button', textContent: 'Visa i 3D', title: 'Ställ 3D-kameran vid det som är valt', onclick: () => goto3d(cabs[st.cable]?.segs ?? (g.cables.length ? g.cables : g.devices)) }),
        h('button', { type: 'button', textContent: 'Ångra', onclick: undo })),
      h('p', { className: 'kv-hint', textContent: g.len > 0 ? 'Dra fingret längs kabeln som är dragen. Tryck på en apparat när den är monterad, eller ring in flera. Två fingrar flyttar ritningen.' : 'Tryck på en apparat (i ritningen eller listan) när den är monterad, eller ring in flera med fingret.' }),
      h('div', { className: 'kv-subrow' }, h('span', { className: 'kv-sub', textContent: g.len > 0 ? `Kablar och apparater, i dragordning` : `Apparater (${g.devices.length})` }),
        g.devices.length > 1 && h('button', { type: 'button', className: 'kv-mini', textContent: 'Alla monterade', disabled: dev === g.devices.length, onclick: () => mountMany(g.devices.map((d) => ({ g, d }))) })),
      cabs.length > 0 && h('div', { className: 'kv-listtools' },
        h('button', { type: 'button', className: 'kv-mini', textContent: anyOpen ? 'Fäll ihop alla' : 'Visa alla apparater', onclick: toggleAll }),
        h('button', { type: 'button', className: 'kv-mini', ariaPressed: String(st.hideDone), textContent: st.hideDone ? `Visa klara (${nDone})` : `Dölj klara (${nDone})`, disabled: !nDone && !st.hideDone, onclick: toggleDone })),
      h('ul', { className: 'kv-list kv-cabs' }, ...rows.filter(visible).map((r) => (r.cab ? cabRow(r.cab, r.i) : devRow(r.head ? null : r.dev, r.under))))];
  }

  // ---------- ritningen ----------
  // Centralens grupper i var sin färg, eller den valda gruppens kablar (gruppens färg) och apparater (ringar).
  // Utan vald central: alla centraler i systemet, en färg per central. Det dragna ritar Platsvys märkpenna i grönt.
  function draw(fit = false) {
    const svg = ctx.svg;
    if (!st.open || !data || !ctx.planReady()) return svg.replaceChildren();
    if (st.view === 'trays') return drawTrays(fit);
    const { w, hgt } = ctx.planSize();
    svg.setAttribute('width', w);
    svg.setAttribute('height', hgt);
    const els = [], shown = [];
    const line = (s, color, cls) => { const [a, b] = s.line.map(ctx.toPx); els.push(el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: cls }, { stroke: color })); shown.push(s); };
    const ring = (s, color, cls) => { const [cx, cy] = ctx.toPx(s.point); els.push(el('circle', { cx, cy, class: cls }, { stroke: color })); shown.push(s); };
    const label = (segs, text, color, cls = 'kv-label') => {
      const longest = segs.reduce((a, b) => ((b.len ?? 0) > (a?.len ?? 0) ? b : a), null);
      if (!longest) return;
      const [a, b] = longest.line.map(ctx.toPx);
      els.push(el('text', { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, class: cls }, { fill: color }, text));
    };
    const g = group(), c = central();
    let fitTo = shown;
    if (g) {
      // Gruppens kablar med nummer i dragordning; en vald kabel ritas tjockare och de andra tonas ned.
      const color = colorOfGroup(c, g), cabs = cablesOf(g), sel = cabs[st.cable], inSel = new Set(sel?.segs ?? []);
      // Den valda kabelns stegar som ett grått band under kabeln, och en punkt där kabeln lämnar en stege.
      const used = new Set((sel?.route ?? []).flatMap((l) => [...l.used]));
      for (const t of used) line(t, '#5d6570', 'kv-tray');
      for (const s of g.cables) line(s, color, sel ? (inSel.has(s) ? 'kv-route kv-sel' : 'kv-route kv-dim') : 'kv-route');
      (sel?.route ?? []).forEach((l, k, r) => { if (l.kind === 'tray' && r[k + 1] && r[k + 1].kind !== 'tray') { const [cx, cy] = ctx.toPx(l.to); els.push(el('circle', { cx, cy, class: 'kv-exit' }, { stroke: color })); } });
      for (const s of g.devices) ring(s, color, 'kv-dev');
      label(g.cables, `gr ${g.id} · ${[...g.types].join(', ')}`, color);
      cabs.forEach((cab, i) => label(cab.segs, String(i + 1), color, i === st.cable ? 'kv-num kv-num-sel' : 'kv-num'));
      if (sel) fitTo = sel.segs;
    } else if (c && st.view === 'mount') {
      // Alla centralens apparater, i gruppens färg; ett rum som valts i listan zoomas till.
      const devs = [];
      for (const x of groupsOf(c)) { const color = colorOfGroup(c, x); for (const s of x.cables) line(s, color, 'kv-cable kv-dim'); for (const d of x.devices) { ring(d, color, 'kv-dev'); devs.push(d); } }
      fitTo = st.room ? devs.filter((d) => roomOf(d.p) === st.room) : devs;
    } else if (c) {
      for (const x of groupsOf(c)) { const color = colorOfGroup(c, x); for (const s of x.cables) line(s, color, 'kv-cable'); label(x.cables, `gr ${x.id}`, color); }
    } else {
      for (const x of centrals().values()) { const color = colorOfCentral(x.id); for (const gg of x.groups.values()) for (const s of gg.cables) line(s, color, 'kv-cable'); }
    }
    svg.replaceChildren(...els);
    if (fit && fitTo.length) ctx.fitToShapes(fitTo);
    ctx.setPen({ color: DONE, filter: shownMarks(), onStroke: g ? onStroke : c && st.view === 'mount' ? onMountStroke : null });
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
  const bip = (propKey, propValue) => ({ buildingId: bid, psetName: 'BIP', propKey, propValue });
  function sync3d() {
    if (!st.open || !data || !bid) return ctx.show3d(null);
    const c = central(), g = group();
    if (st.view === 'trays') {
      const sel = fills?.[st.tray];
      if (sel) return ctx.show3d({ rules: guidRules([sel.tray, ...[...sel.cables.values()].flatMap((x) => x.segs)]) });
      const kind = { buildingId: bid, propKey: '@kind', propValue: 'Cable carrier segment' };
      const onFloor = { buildingId: bid, psetName: 'Location', propKey: 'Floor by position', propValue: st.floor };
      return ctx.show3d({ rules: TRAY_TYPES.map((v) => [kind, onFloor, { buildingId: bid, propKey: 'Type Name', propValue: v, operator: 'contains' }]) });
    }
    const sel = g && cablesOf(g)[st.cable];
    if (sel) return ctx.show3d({ rules: guidRules([...sel.segs, ...sel.ends.filter((e) => e !== 'central')]) });
    if (g) return ctx.show3d({ rules: [[bip('Central', c.id), bip('Grupp', g.id)]] });
    if (c) return ctx.show3d({ rules: [[bip('Central', c.id)]] });
    if (st.system) return ctx.show3d({ rules: [[bip('System', st.system), { buildingId: bid, psetName: 'Location', propKey: 'Floor by position', propValue: st.floor }, { ...bip('Central'), operator: 'hasValue' }]] });
    ctx.show3d(null);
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
  const isMark = (r) => !!r.central && (r.type === 'Kabeldragning' || r.type === 'Montage');
  function shownMarks() {
    const c = central(), g = group();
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
    const r = (ctx.PEN_PX / 2 + 2) * mpp;
    if (tap) {
      const hit = covered([path[0]], g.devices, Math.max(r, 14 * mpp))[0];
      return hit ? toggleMount(g, hit.shape) : ctx.say('Tryck på en apparat (ring) för att markera den som monterad, eller dra längs kabeln.');
    }
    // En ring runt apparater bockar av alla inuti (lasso); annars markerar draget kabeln.
    if (isLoop(path, 30 * mpp)) {
      const inn = g.devices.filter((d) => inside(d.point, path));
      if (inn.length) return mountMany(inn.map((d) => ({ g, d })));
    }
    // Är en kabel vald markeras bara den, så att ett drag längs ett stråk med flera av gruppens kablar inte tar alla.
    const sel = cablesOf(g)[st.cable];
    const hits = covered(path, sel ? sel.segs : g.cables, r);
    if (!hits.length) return ctx.say(`Ingen kabel i grupp ${g.id} under pennan. Dra längs den färgade linjen.`);
    const r3 = (v) => Math.round(v * 1000) / 1000;
    commitCables(g, path, hits.map(({ shape: s, from, to }) => [s.key, r3(s.len ?? 0), [...s.line[0], ...s.line[1]], [r3(from), r3(to)]]));
  }
  async function commitCables(g, points, parts) {
    const before = drawn(g);
    const added = markedOf([...regsOf(g.central, g.id), { type: 'Kabeldragning', parts }], 'Kabeldragning') - before;
    if (added < 0.05) return ctx.say(`Redan markerat som draget i grupp ${g.id}.`);
    await ctx.save({ kind: 'line', type: 'Kabeldragning', unit: 'm', points, parts, central: g.central, group: g.id, system: g.system });
    after(`Dragen kabel i gr ${g.id}: +${num(added)} m (${num(Math.min(drawn(g), g.len))} av ${num(g.len)} m)`, [g]);
  }
  function allDrawn(g) {
    const parts = g.cables.map((s) => [s.key, Math.round((s.len ?? 0) * 1000) / 1000, [...s.line[0], ...s.line[1]], [0, 1]]);
    return commitCables(g, [g.cables[0]?.line[0] ?? [0, 0]], parts);
  }
  // En hel kabel dragen (från kortet): alla dess segment, sedan nästa kabel i dragordningen.
  async function cableDrawn(g, cab, i) {
    const parts = cab.segs.map((s) => [s.key, Math.round((s.len ?? 0) * 1000) / 1000, [...s.line[0], ...s.line[1]], [0, 1]]);
    await commitCables(g, [cab.segs[0]?.line[0] ?? [0, 0]], parts);
    const next = cablesOf(g).findIndex((x, k) => k > i && cableDone(g, x) < 0.98);
    st.cable = next >= 0 ? next : null;
    render();
    draw(true);
  }
  // Koppla in eller Kontrollera för gruppen: ett tryck markerar, ett till ångrar.
  async function toggleStep(g, type, message) {
    const key = stepKey(g, type);
    const list = regsOf(g.central, g.id).filter((r) => r.type === type && r.parts?.some((p) => p[0] === key));
    if (list.length) for (const r of list) await ctx.remove(r.id);
    else {
      const at = g.cables[0]?.line[0] ?? g.devices[0]?.point ?? [0, 0];
      await ctx.save({ kind: 'point', type, unit: 'st', points: [at], parts: [[key, 1, at]], central: g.central, group: g.id, system: g.system });
    }
    after(`${message} (gr ${g.id})`, [g], list.length > 0);
  }
  // Montera för hela centralen: ett tryck växlar en apparat, en ring eller ett drag över flera bockar av alla.
  function onMountStroke({ path, tap, mpp }) {
    const c = central();
    if (!c) return;
    const all = groupsOf(c).flatMap((g) => g.devices.map((d) => ({ g, d }))), byDev = new Map(all.map((x) => [x.d, x]));
    const r = (ctx.PEN_PX / 2 + 2) * mpp;
    if (tap) {
      const hit = covered([path[0]], all.map((x) => x.d), Math.max(r, 14 * mpp))[0];
      if (!hit) return ctx.say('Tryck på en apparat (ring), eller ring in flera.');
      const x = byDev.get(hit.shape);
      return toggleMount(x.g, x.d);
    }
    const inn = isLoop(path, 30 * mpp) ? all.filter((x) => inside(x.d.point, path)) : [];
    const under = covered(path, all.map((x) => x.d), r).map((hit) => byDev.get(hit.shape));
    const list = [...new Set([...inn, ...under])];
    if (!list.length) return ctx.say('Inga apparater inuti eller under draget.');
    mountMany(list);
  }
  // Flera apparater monterade på en gång: en registrering per grupp, med samma batch (Ångra tar alla).
  async function mountMany(list) {
    const todo = list.filter((x) => !mountedKeys(x.g.central, x.g.id).has(x.d.key));
    if (!todo.length) return ctx.say('Redan monterade.');
    if (todo.length > 20 && !confirm(`Bocka av ${todo.length} apparater som monterade?`)) return;
    const batch = crypto.randomUUID(), byGroup = new Map();
    for (const x of todo) (byGroup.get(x.g) ?? byGroup.set(x.g, []).get(x.g)).push(x.d);
    for (const [g, devs] of byGroup) {
      await ctx.save({ kind: 'point', type: 'Montage', unit: 'st', points: devs.map((d) => d.point), parts: devs.map((d) => [d.key, 1, d.point]), central: g.central, group: g.id, system: g.system, batch });
    }
    after(`Monterade: ${todo.length} apparater ${byGroup.size > 1 ? `i ${byGroup.size} grupper` : `i gr ${todo[0].g.id}`}`, [...byGroup.keys()]);
  }
  // Koppla in eller Kontrollera för flera grupper på en gång.
  async function stepMany(groups, type) {
    const batch = crypto.randomUUID();
    for (const g of groups) {
      const at = g.cables[0]?.line[0] ?? g.devices[0]?.point ?? [0, 0];
      await ctx.save({ kind: 'point', type, unit: 'st', points: [at], parts: [[stepKey(g, type), 1, at]], central: g.central, group: g.id, system: g.system, batch });
    }
    after(`${type === 'Inkoppling' ? 'Inkopplade' : 'Godkända'}: ${groups.length} grupper`, groups);
  }
  async function toggleMount(g, dev) {
    const list = regsOf(g.central, g.id).filter((r) => r.type === 'Montage' && r.parts?.some((p) => p[0] === dev.key));
    if (list.length) {
      // En avbockning i bulk har flera apparater: ta bort den och spara resten igen.
      for (const r of list) {
        await ctx.remove(r.id);
        const rest = r.parts.filter((p) => p[0] !== dev.key);
        if (rest.length) await ctx.save({ kind: 'point', type: 'Montage', unit: 'st', points: rest.map((p) => p[2]), parts: rest, central: r.central, group: r.group, system: r.system, batch: r.batch });
      }
      return after(`Ej monterad: ${productOf(dev.p)} (gr ${g.id})`, [g], true);
    }
    await ctx.save({ kind: 'point', type: 'Montage', unit: 'st', points: [dev.point], parts: [[dev.key, 1, dev.point]], central: g.central, group: g.id, system: g.system });
    after(`Monterad: ${productOf(dev.p)} (gr ${g.id}, ${mounted(g)} av ${g.devices.length})`, [g]);
  }
  // Efter varje ändring: meddelande, ny panel, och checklistan i StreamBIM för de grupper som ändrats.
  // untick: ändringen tog bort något (Ångra, ej monterad) och då får en ibockad rad bockas ur igen.
  function after(message, groups = [], untick = false) { ctx.say(message); render(); if (groups.length) syncChecklist(groups, untick); }
  async function undo() {
    await ctx.undo();
    const g = group(), c = central();
    syncChecklist(g ? [g] : c ? groupsOf(c) : [], true);
  }

  // ---------- checklistan i StreamBIM ----------
  // Kablar bockar i StreamBIM:s egen checklista för centralen, om en sådan finns: en checklista vars sökning har
  // BIP Central = centralen och som är grupperad efter BIP~Grupp (en rad per elgrupp, radens värde = gruppnumret).
  // Punkterna kopplas efter titel. Raden bockas i när gruppen är klar, och bockas ur bara när något i Kablar ångras.
  // Skrivningen kräver exakt de fält som StreamBIM:s egen app skickar, annars ignoreras statusen (provat 2026-12-01).
  // ponytail: en sida instanser (StreamBIM ger högst ett par hundra per anrop); bläddra när en central har fler grupper.
  const STEPS = [[/drag/i, 'drawn'], [/monter/i, 'mounted'], [/koppl/i, 'connected'], [/kontroll/i, 'checked']];
  const DONE_ID = '3000', OPEN_ID = '2000';
  const clCache = new Map(); // central → { promise, value: null | { id, name, items: [{ id, title, step }], rows: Map grupp → Map punkt → instans } }
  function checklistFor(centralId) {
    if (!clCache.has(centralId)) {
      const entry = { value: null };
      entry.promise = (async () => {
        const list = (await ctx.api('checklists?page[limit]=200')).data ?? [];
        for (const c of list.filter((x) => x.attributes['group-by'] === 'BIP~Grupp' && !x.attributes['is-draft'])) {
          const qid = c.relationships['ifc-query']?.data?.id;
          const rules = qid ? (await ctx.api(`ifc-queries/${qid}`)).data.attributes.rules ?? [] : [];
          if (!rules.flat().some((r) => r.propKey === 'Central' && r.propValue === centralId)) continue;
          const items = await Promise.all((c.relationships['checklist-items']?.data ?? []).map(async (r) => (await ctx.api(`checklist-items/${r.id}`)).data));
          const inst = (await ctx.api(`checklist-item-instances?filter[checklist]=${c.id}&page[limit]=1000`)).data ?? [];
          const rows = new Map();
          for (const x of inst) {
            const gid = String(x.attributes.value), row = rows.get(gid) ?? rows.set(gid, new Map()).get(gid);
            row.set(x.relationships['checklist-item'].data.id, x);
          }
          return (entry.value = { id: c.id, name: c.attributes.name, rows,
            items: items.sort((a, b) => a.attributes.order - b.attributes.order).map((i) => ({ id: i.id, title: i.attributes.title, step: STEPS.find(([re]) => re.test(i.attributes.title))?.[1] })) });
        }
        return null;
      })().catch((e) => { clCache.delete(centralId); console.warn('checklista', e); return null; });
      clCache.set(centralId, entry);
      entry.promise.then(() => st.open && render());
    }
    return clCache.get(centralId);
  }
  // Gruppens läge per steg: true/false, eller null när steget inte gäller (ingen kabel / inga apparater på våningen).
  const stepState = (g) => ({
    drawn: g.len > 0 ? drawn(g) >= g.len * 0.98 : null,
    mounted: g.devices.length ? mounted(g) === g.devices.length : null,
    connected: g.len > 0 ? stepDone(g, 'Inkoppling') : null,
    checked: g.len > 0 ? stepDone(g, 'Kontroll') : null,
  });
  // Samma fält som StreamBIM:s app skickar (ember serialize); statusen är det enda som ändras.
  async function setStatus(inst, statusId) {
    const R = (k) => ({ data: inst.relationships[k]?.data ?? null });
    await ctx.api(`checklist-item-instances/${inst.id}`, { method: 'PATCH', body: { data: { id: inst.id, type: 'checklist-item-instances',
      attributes: { options: inst.attributes.options ?? '', 'option-number': null, 'option-date': null, description: '', title: inst.attributes.title, 'due-date': null, starred: false, 'is-draft': true },
      relationships: { 'checklist-item': R('checklist-item'), checklist: R('checklist'), 'checklist-snapshot': { data: null }, 'signed-by-user': { data: null },
        'checklist-item-copies-meta': { data: null }, object: R('object'), building: R('building'), 'assigned-to-user': { data: null }, 'assigned-to-group': { data: null },
        status: { data: { type: 'statuses', id: statusId } } } } } });
    inst.relationships.status = { data: { type: 'statuses', id: statusId } };
  }
  async function syncChecklist(groups, untick, retry = true) {
    const changed = [];
    try {
      for (const g of groups) {
        const cl = await checklistFor(g.central).promise, row = cl?.rows.get(String(g.id));
        if (!row) continue;
        const want = stepState(g);
        for (const it of cl.items) {
          const inst = row.get(it.id), w = it.step && want[it.step];
          if (!inst || w == null) continue;
          const isDone = inst.relationships.status.data?.id === DONE_ID;
          if (w && !isDone) { await setStatus(inst, DONE_ID); changed.push(`✓ ${it.title} gr ${g.id}`); }
          else if (!w && isDone && untick) { await setStatus(inst, OPEN_ID); changed.push(`○ ${it.title} gr ${g.id}`); }
        }
      }
    } catch (e) {
      // StreamBIM skapar om raderna (nya id) när checklistan ändras: läs in den igen och försök en gång till.
      if (retry) { for (const g of groups) clCache.delete(g.central); return syncChecklist(groups, untick, false); }
      return ctx.say(`Kunde inte uppdatera checklistan i StreamBIM: ${e.message || e}`);
    }
    if (changed.length) { ctx.say(`Checklistan i StreamBIM: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` och ${changed.length - 3} till` : ''}`); render(); }
  }
  // Raden i gruppvyn: checklistans namn och punkterna med StreamBIM:s status.
  function checklistLine(g) {
    const e = checklistFor(g.central), cl = e.value, row = cl?.rows.get(String(g.id));
    if (!cl || !row) return null;
    return h('div', { className: 'kv-cl' }, h('small', { textContent: `Checklista i StreamBIM: ${cl.name}` }),
      h('div', { className: 'kv-cl-items' }, ...cl.items.map((it) => {
        const on = row.get(it.id)?.relationships.status.data?.id === DONE_ID;
        return h('span', { className: `kv-cl-item${on ? ' on' : ''}`, textContent: `${on ? '✓' : '○'} ${it.title}` });
      })));
  }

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
  async function open(centralId, groupId = null) {
    st.central = centralId;
    st.group = groupId;
    st.cable = null;
    st.view = null;
    st.tray = null;
    st.room = null;
    remember();
    await splitGroup();
    render();
    draw(true);
  }
  // Delar upp den valda gruppen i kablar en gång (behöver centralens läge för hemledningen).
  async function splitGroup() {
    const g = group();
    if (!g || g.split) return;
    render();
    const box = await centralBox(g.central);
    g.split ??= splitCables(g.cables, g.devices, box);
    const trays = await traysOf(st.floor);
    for (const cab of g.split) cab.route ??= routeOf(cab, trays);
  }

  return {
    get open() { return st.open; },
    show() { st.open = true; refresh(true); },
    hide() { st.open = false; ctx.setPen(null); render(); ctx.svg.replaceChildren(); ctx.show3d(null); },
    floorChanged() { if (st.open) refresh(true); },
    planChanged() { if (st.open) draw(true); },
    regsChanged() { if (st.open) render(); },
  };
}
