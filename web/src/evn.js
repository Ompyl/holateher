// Vehicle numbers (EVN / UIC, 12 digits), the own loco list (public/data/loks.csv) and external links.

const COUNTRY = {
  "80": "Germany", "81": "Austria", "55": "Hungary", "54": "Czechia", "56": "Slovakia",
  "53": "Romania", "51": "Poland", "79": "Slovenia", "78": "Croatia", "72": "Serbia",
  "52": "Bulgaria", "85": "Switzerland", "83": "Italy", "84": "Netherlands", "88": "Belgium",
  "86": "Denmark", "74": "Sweden", "87": "France", "43": "Hungary/Austria (GySEV)",
};
const KIND = {
  "90": "Other", "91": "Electric loco", "92": "Diesel loco", "93": "Electric multiple unit",
  "94": "Electric multiple unit", "95": "Diesel multiple unit", "97": "Diesel shunter", "98": "Shunter",
};

/** @param {any} s */
export const isEvn = s => /^\d{12}$/.test(String(s || ""));
/** @param {string} n */
export const fmtEvn = n => isEvn(n) ? `${n.slice(0, 2)} ${n.slice(2, 4)} ${n.slice(4, 8)} ${n.slice(8, 11)}-${n[11]}` : String(n || "");
/** @param {string} n */
export const countryOf = n => isEvn(n) ? (COUNTRY[n.slice(2, 4)] || "Code " + n.slice(2, 4)) : "";
/** @param {string} n */
export const kindOf = n => isEvn(n) ? (KIND[n.slice(0, 2)] || "") : "";
/** short number as painted on the loco, e.g. "193 837"  @param {string} n */
export const shortNo = n => isEvn(n) ? n.slice(5, 8) + " " + n.slice(8, 11) : String(n || "");
/** locos only (no multiple units): 91 electric, 92 diesel, 97/98 shunters  @param {string} n */
export const isLoco = n => /^(91|92|97|98|90)/.test(n);

/** passenger stock: multiple units (93-95) and coaches / driving trailers (5x-8x)  @param {string} n */
export const isPassengerStock = n => /^(9[345]|[5-8])/.test(n);

/** diesel locos: 92 main line, 98 shunters (97 = electric shunters, 95 = diesel multiple units)  @param {string} n */
export const isDiesel = n => /^(92|98)/.test(n);

/** @param {string} evn */
export const photosUrl = evn => "https://www.bahnbilder.de/name/galerie/kategorie/suchen/suchbegriff/" +
  encodeURIComponent(shortNo(evn)).replace(/%20/g, "+") + ".html";
/** @param {number} lat @param {number} lon */
export const googleUrl = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)},${lon.toFixed(5)}`;
/** @param {number} lat @param {number} lon */
export const ormUrl = (lat, lon) => `https://www.openrailwaymap.org/?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=14`;

/**
 * Minimal CSV parser (quotes, "" inside quotes, CRLF).
 * @param {string} text
 * @returns {Array<Record<string, string>>}
 */
export function parseCsv(text) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f); f = "";
      if (row.some(x => x !== "")) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some(x => x !== "")) rows.push(row);
  const head = (rows.shift() || []).map(h => h.trim());
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}

/** CSV for Excel (UTF-8 BOM, semicolons). @param {Array<Array<any>>} rows */
export function toCsv(rows) {
  const cell = v => { const s = v == null ? "" : String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return "﻿" + rows.map(r => r.map(cell).join(";")).join("\r\n") + "\r\n";
}
