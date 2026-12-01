// Framsteg: markerat arbete mot modellens mängd (test: framsteg.test.mjs).
import { markedOf } from '../widgets/shared/delar.js';
//
// En installationstyp kopplas till modellobjekt i widgets/shared/installationstyper.json:
//   "model": { "kind": "Cable carrier segment", "typeName": "Kabelstege" }
// kind är StreamBIM:s @kind, och typeName (valfri) ska ingå i objektets Type Name. Linjetyper jämförs i meter
// (objektens längd), punkttyper i antal.

// Sökvillkor (StreamBIM:s regelformat) för typens modellobjekt, på en våning eller i hela projektet (floor = null).
export function modelRules(model, buildingId, floor) {
  return [
    { buildingId, propKey: '@kind', propValue: model.kind },
    ...(floor ? [{ buildingId, psetName: 'Location', propKey: 'Floor by position', propValue: floor }] : []),
    ...(model.typeName ? [{ buildingId, propKey: 'Type Name', propValue: model.typeName, operator: 'contains' }] : []),
  ];
}

// Modellens längd i meter: per objekt den första längden som finns, IFC-standardmängder (Qto_*, BaseQuantities) före
// övriga (BIP~Length). objs = prepareRows(...) i widgets/shared/quantities.js, där mm redan är meter.
export function modelLength(objs) {
  let sum = 0;
  for (const { p } of objs) {
    const keys = Object.keys(p).filter((k) => /(^|~)Length$/.test(k) && Number.isFinite(p[k]));
    const k = keys.find((x) => /^(Qto_|BaseQuantities~)/.test(x)) ?? keys[0];
    if (k) sum += p[k];
  }
  return sum;
}

// En rad per typ: { type, marked, total, share }. total = null när typen saknar modellkoppling eller inte är räknad än;
// share = null när det inte går att räkna (ingen modell, eller 0 i modellen).
export function progressRows(types, regs, totals) {
  return types.map((type) => {
    const marked = markedOf(regs, type.name);
    const total = type.model ? totals[type.name] ?? null : null;
    return { type, marked, total, share: total > 0 ? marked / total : null };
  });
}
