// Disciplinerna i widgeten. Vyn (app/kabelvy.js) är gemensam: våning → system → central eller aggregat → grupp, med steg,
// märkpenna, sök och checklista. Här står det som skiljer: objekten, hur de grupperas, stegen, orden och checklistan.
// En ny disciplin (rör, sprinkler) är en beskrivning till i DISCIPLINES.
import { SYSTEMS, EL_KEYS, placeOf, groupsByGroup, searchesFor, exactOn, aggregateOf, airOf, systemCodeOf, ductSizeOf, donName, NO_AGGREGATE, NO_SYSTEM } from './kabelvy-data.js';

const rule = (psetName, propKey, propValue, operator) => ({ ...(psetName && { psetName }), propKey, ...(propValue != null && { propValue }), ...(operator && { operator }) });
const onFloor = (floor) => rule('Location', 'Floor by position', floor);
const kind = (v, op) => rule(null, '@kind', v, op);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// Figurerna till stegen: det som steget gäller i färg (x). El: centralen, kabeln och två apparater. Ventilation:
// aggregatet, kanalen och två don.
const svg = (base, marks) => `<svg class="kv-fig" viewBox="0 0 72 26" aria-hidden="true">${base}${marks}</svg>`;
const elFig = (m) => svg('<path class="b" d="M14 13H60"/><rect class="b" x="1.5" y="4" width="12" height="18" rx="2"/><circle class="b" cx="38" cy="13" r="4.5"/><circle class="b" cx="64" cy="13" r="4.5"/>', m);
const ventFig = (m) => svg('<rect class="b" x="1.5" y="3" width="14" height="16" rx="2"/><path class="b" d="M15.5 7H70V15H15.5M34 15v4M60 15v4"/><path class="b" d="M28 20h12l-2 4h-8zM54 20h12l-2 4h-8z"/>', m);

// Ett steg: kind 'line' (meter, med pennan; item: vilka sträckor det gäller), 'points' (apparater eller don) eller 'once'
// (en gång per grupp; when: gäller den gruppen, ready: steget som ska vara klart före). type är registreringens typ.
// check: punktens titel i StreamBIM:s checklista.
const EL = {
  id: 'el', name: 'El', title: 'Kablar', pre: 'kabel', trays: true, keys: EL_KEYS, sheet: 'EL',
  // Orden i panelen. top: centralen, group: gruppen, line: sträckan, dev: apparaten.
  W: { top: 'central', tops: 'centraler', group: 'grupp', groups: 'grupper', theGroup: 'gruppen', line: 'kabel', lines: 'kablar', theLine: 'kabeln', dev: 'apparat', devs: 'apparater', short: 'app.', noType: 'Kabeltyp saknas' },
  topName: (id) => `central ${id}`, gr: (id) => `gr ${id}`, groupName: (id) => `Grupp ${id}`, groupInfo: (g) => [...g.types].join(', '),
  systemName: (code) => (SYSTEMS[code] ? `${SYSTEMS[code]} ${code}` : code), where: (x) => EL.systemName(x.system),
  steps: [
    { id: 'drawn', kind: 'line', type: 'Kabeldragning', short: 'Dra', title: 'Dra kabel', done: 'dragen', undo: 'dragen kabel', what: 'Kabeln ligger på plats hela vägen.', how: 'Eller dra fingret längs kabeln i ritningen.', fig: elFig('<path class="x" d="M14 13H33.5M42.5 13H59.5"/>'), check: /drag/i },
    { id: 'mounted', kind: 'points', type: 'Montage', short: 'Montera', title: 'Montera', done: 'monterad', undo: 'montage', what: 'Apparaterna sitter uppe: uttag, dosor, armaturer.', fig: elFig('<circle class="x f" cx="38" cy="13" r="4.5"/><circle class="x f" cx="64" cy="13" r="4.5"/>'), check: /monter/i },
    { id: 'connected', kind: 'once', type: 'Inkoppling', key: 'ink', short: 'Koppla in', title: 'Koppla in', done: 'inkopplad', undo: 'inkoppling', what: 'Hemledningen, gruppens första kabel, är ansluten i centralen.', ready: 'drawn', bulk: 'Markera alla dragna som inkopplade', readyWord: 'dragna', fig: elFig('<path class="x" d="M14 13H26"/><circle class="x f" cx="13" cy="13" r="3"/>'), check: /koppl/i },
    { id: 'checked', kind: 'once', type: 'Kontroll', key: 'kontroll', short: 'Kontroll', title: 'Kontrollera', done: 'godkänd', undo: 'kontroll', what: 'Gruppen är provad och godkänd.', ready: 'connected', bulk: 'Markera alla inkopplade som godkända', readyWord: 'inkopplade', fig: elFig('<path class="x" d="M18 12l6 7L36 4"/>'), check: /kontroll/i },
  ],
  // Objekten på våningen: sträckorna och punkterna, som sökregler. isLine: vilka sökrader som är sträckor.
  lineKind: 'Cable carrier segment',
  lines: (floor) => [[kind('Cable carrier segment'), onFloor(floor), rule('BIP', 'Central', null, 'hasValue')]],
  points: (floor) => [[onFloor(floor), rule('BIP', 'Central', null, 'hasValue'), kind('Cable carrier segment', '!=')]],
  // Det valda i 3D.
  find3d: {
    system: (system, floor) => [[rule('BIP', 'System', system), onFloor(floor), rule('BIP', 'Central', null, 'hasValue')]],
    top: (id) => [[rule('BIP', 'Central', id)]],
    group: (g) => [[rule('BIP', 'Central', g.central), rule('BIP', 'Grupp', g.id)]],
  },
  // Sök i hela huset: ordet i någon av egenskaperna, på objekt som hör till en central.
  house: (word) => [['BIP', 'Central'], ['BIP', 'Kabeltyp'], ['BIP', 'Familj'], ['BIP', 'Typ'], ['_EL_Prod', 'Produkt']].map(([p, k]) => [rule(p, k, word, 'contains'), rule('BIP', 'Central', null, 'hasValue')]),
  findHint: { box: 'Sök central, kabel, apparat, rum', ex: 'Till exempel: en central (1-05-2), en kabeltyp (5G2,5), en apparat (uttag) eller ett rum (05-01). Flera ord smalnar av: uttag 05-01.' },
  // Checklistan: en per central, en rad per grupp.
  checklist: { by: 'BIP Grupp', key: 'BIP Central', single: (rules) => exactOn(rules, ['Central', 'Matas från']), groupBy: groupsByGroup, scope: (central) => central, matches: (rules, central) => searchesFor(rules, ['Central', 'Matas från'], central),
    none: (central) => `Centralen har ingen checklista som Kablar kan bocka i. Skapa en i StreamBIM: sök på BIP Central = ${central}, välj Grupp och gruppera efter BIP Grupp.` },
  help: [
    ['Hitta', 'Våning (överst) → system → central → grupp → kabel. Stigen ovanför visar var du är; tryck på ett steg för att gå tillbaka.'],
    ['Knapparna', 'Orange fylld knapp: den kabel som står ovanför. Knapp med bara kant: alla på en gång.'],
    ['Dra kabel', 'Öppna gruppen och dra fingret längs kabeln som är dragen, eller ta en kabel i taget i rutan: kaplängd, från–till och en knapp.'],
    ['Montera', 'Tryck på en apparat (ring). Ring in flera med fingret för att bocka av alla inuti. I centralen: steg 2 ger alla apparater per rum.'],
    ['Koppla in, Kontrollera', 'Steg 3 och 4 i gruppen. I centralen går det att bocka av alla grupper som är redo med en knapp.'],
    ['Sök', 'Förstoringsglaset: central, kabeltyp, grupp, apparat eller rum. Skriv flera ord för att smalna av, till exempel "uttag 05-01". "Sök i hela huset" letar på alla våningar.'],
    ['Stegar', 'Startsidan → Stegar och fyllnad. Grön under 50 %, orange under 80 %, röd däröver. Tryck på en stege för kablarna på den.'],
    ['Checklista', 'Finns en checklista i StreamBIM för centralen (sökning på BIP Central, grupperad efter BIP Grupp) bockar Kablar i punkten när hela gruppen är klar i det steget.'],
  ],
};

const insulated = (p) => !!p['BIP~InsulationType'] || Number(p['BIP~InsulationThickness']) > 0;
const VENT = {
  id: 'vent', name: 'Ventilation', title: 'Ventilation', pre: 'vent', trays: false, sheet: 'V',
  keys: { system: () => 'Ventilation', central: (p) => aggregateOf(systemCodeOf(p)), group: systemCodeOf, type: ductSizeOf, name: donName,
    sysText: () => '', groupText: () => '', topText: (c) => [c.id, ...c.groups.keys()].join(' '), deviceText: (p) => [donName(p), p['Type Name'], p['BIP~TypeDescription'], placeOf(p).place].filter(Boolean).join(' ') },
  W: { top: 'aggregat', tops: 'aggregat', group: 'system', groups: 'system', theGroup: 'systemet', line: 'dimension', lines: 'dimensioner', theLine: 'kanalen', dev: 'don', devs: 'don', short: 'don', noType: 'Dimension saknas' },
  topName: (id) => (id === NO_AGGREGATE ? 'utan aggregat' : `aggregat ${id}`), gr: (id) => id, groupName: (id) => id, groupInfo: (g) => airOf((g.cables[0] ?? g.devices[0])?.p),
  systemName: (code) => code, where: (x) => airOf(x.shapes[0]?.p),
  // I den ordning arbetet brukar göras: täthetsprovet före isoleringen, injusteringen sist.
  steps: [
    { id: 'duct', kind: 'line', type: 'Kanalmontage', short: 'Kanal', title: 'Montera kanal', done: 'monterad', undo: 'monterad kanal', what: 'Kanalen hänger på plats.', how: 'Eller i ritningen: dra längs kanalerna, ring in dem, eller tryck på en i taget. Ett tryck till ångrar.', fig: ventFig('<path class="x" d="M15.5 7H70V15H15.5"/>'), check: /kanal/i },
    { id: 'tight', kind: 'once', type: 'Täthetsprov', key: 'tathet', short: 'Täthet', title: 'Täthetsprova', done: 'täthetsprovat', undo: 'täthetsprov', what: 'Systemets kanaler på våningen är provade och täta.', ready: 'duct', bulk: 'Markera alla monterade som täthetsprovade', readyWord: 'monterade', fig: ventFig('<path class="x" d="M36 11l5 5L52 4"/>'), check: /täthet|provtryck/i },
    { id: 'insulated', kind: 'line', type: 'Isolering', item: insulated, short: 'Isolera', title: 'Isolera', done: 'isolerad', undo: 'isolering', none: 'Gäller inte: inga kanaler i systemet ska isoleras på våningen.', what: 'Kanalerna som har isolering i modellen är isolerade.', how: 'Eller i ritningen: dra längs kanalerna, ring in dem, eller tryck på en i taget. Bara kanaler som ska isoleras är tydliga.', fig: ventFig('<path class="x" d="M20 7v8M27 7v8M34 7v8M41 7v8M48 7v8M55 7v8M62 7v8"/>'), check: /isoler/i },
    { id: 'terminal', kind: 'points', type: 'Donmontage', short: 'Don', title: 'Montera don', done: 'monterad', undo: 'donmontage', what: 'Donen sitter uppe.', fig: ventFig('<path class="x f" d="M28 20h12l-2 4h-8zM54 20h12l-2 4h-8z"/>'), check: /\bdon/i },
    { id: 'adjusted', kind: 'once', type: 'Injustering', key: 'injust', short: 'Injust.', title: 'Injustera', done: 'injusterat', undo: 'injustering', when: (g) => g.devices.length > 0, none: 'Gäller inte: inga don i systemet på våningen.', what: 'Flödena är injusterade vid donen.', ready: 'terminal', bulk: 'Markera alla med monterade don som injusterade', readyWord: 'klara med donen', fig: ventFig('<path class="x" d="M34 15v4M60 15v4"/><path class="x" d="M4 11l4 5 5-10"/>'), check: /injuster/i },
  ],
  lineKind: 'Duct segment',
  lines: (floor) => [[kind('Duct segment'), onFloor(floor)]],
  points: (floor) => [[kind('Air terminal'), onFloor(floor)]],
  // Böjar, T-stycken och andra delar: räknas inte, men binder ihop kanalerna i ritningen och blir gröna med dem.
  fittings: (floor) => [[kind('Duct fitting'), onFloor(floor)]],
  whole: true, // kanaler ritas i verklig bredd och fylls med grönt, och steget avgör om pennan tar kanaler eller don
  find3d: {
    system: (_, floor) => ['Duct segment', 'Duct fitting', 'Air terminal'].map((k) => [kind(k), onFloor(floor)]),
    top: (id, floor) => (id === NO_AGGREGATE ? null : [[rule('BIP', 'SystemCode', `${id}-`, 'contains'), onFloor(floor)]]),
    group: (g, floor) => (g.id === NO_SYSTEM ? null : [[rule('BIP', 'SystemCode', g.id), onFloor(floor)]]),
  },
  house: (word) => [
    ...['Duct segment', 'Air terminal'].flatMap((k) => [['BIP', 'SystemCode'], ['BIP', 'ProductType']].map(([p, f]) => [rule(p, f, word, 'contains'), kind(k)])),
    [rule('BIP', 'ProductSize', word.replace(/^ø/i, ''), 'contains'), kind('Duct segment')], [rule('_VVS_Prod', 'Beteckning', word, 'contains'), kind('Air terminal')]],
  findHint: { box: 'Sök aggregat, system, dimension, don', ex: 'Till exempel: ett system (LB0501-T1), en dimension (Ø160 eller 800x400), ett don (TD501) eller ett rum (05-01). Flera ord smalnar av: TD501 LB0501.' },
  // Checklistan: en per våning, en rad per system. Systemen går genom flera våningar, så våningen måste stå i sökningen.
  checklist: { by: 'BIP SystemCode', key: 'Location Floor by position', single: (rules) => exactOn(rules, ['Floor by position']), groupBy: (s) => /^BIP~SystemCode(~\w+)?$/.test(s ?? ''), scope: (_, floor) => floor, matches: (rules, floor) => searchesFor(rules, ['Floor by position'], floor),
    none: (floor) => `${floor} har ingen checklista för ventilation. Skapa en i StreamBIM: sök på Location Floor by position = ${floor}, välj Grupp och gruppera efter BIP SystemCode.` },
  help: [
    ['Hitta', 'Våning (överst) → aggregat → system → dimension. Stigen ovanför visar var du är; tryck på ett steg för att gå tillbaka.'],
    ['Knapparna', 'Orange fylld knapp: den dimension som står ovanför. Knapp med bara kant: allt på en gång.'],
    ['Pennan', 'Steget du har valt avgör vad pennan markerar: kanaler i Kanal och Isolera, don i Don.'],
    ['Kanal, Isolera', 'Dra längs kanalerna, ring in dem, eller tryck på en i taget. Det som är under pennan blir grönt medan du drar. Ett tryck tar sträckan mellan två avstick, och ett tryck till ångrar den.'],
    ['Don', 'Tryck på ett don, dra över flera eller ring in dem. I aggregatet: steget Don ger alla don per rum.'],
    ['Täthet, Injustera', 'En gång per system och våning. I aggregatet går det att bocka av alla system som är redo med en knapp.'],
    ['Ritningen', 'Kanalerna ritas i sin verkliga bredd. Grön fyllning är klart. Böjar, T-stycken och andra kanaldelar ritas förenklat, räknas inte och blir gröna med kanalen de sitter på.'],
    ['Checklista', 'Finns en checklista i StreamBIM för våningen (sökning på Location Floor by position, grupperad efter BIP SystemCode) bockas punkten i när hela systemet är klart i det steget på våningen.'],
  ],
};

export const DISCIPLINES = [EL, VENT];
for (const d of DISCIPLINES) { d.steps.forEach((s, i) => { s.n = i + 1; }); d.cap = cap; }
// Punktens titel → steget. "Kanaler isolerade" är isoleringen, så kanal prövas sist.
export const checkStep = (d, title) => [...d.steps].sort((a, b) => (a.id === 'duct') - (b.id === 'duct')).find((s) => s.check.test(title ?? ''))?.id ?? null;
