// A list of accessories from Excel or CSV: which column is which, and one plain record for each row. The database checks the values.
type Sheet = { headers: string[]; rows: { row: number; cells: string[] }[] };
export const ACCESSORY_COLUMNS: { key: string; label: string; required?: boolean; names: string[]; example: string }[] = [
  { key: "sku", label: "Code", required: true, names: ["sku", "item code", "part number", "part no"], example: "LOCK-01" },
  { key: "name", label: "Name", required: true, names: ["item", "item name", "product", "product name"], example: "Sliding window lock" },
  { key: "uom", label: "Unit", required: true, names: ["uom", "sold in"], example: "piece" },
  { key: "category", label: "Category", names: [], example: "Locks" }, { key: "series", label: "Series", names: [], example: "" }, { key: "finish", label: "Finish", names: [], example: "Powder coated" }, { key: "colour", label: "Colour", names: ["color"], example: "Black" },
  { key: "manufacturer", label: "Maker", names: ["manufacturer", "brand", "make"], example: "" }, { key: "pack_size", label: "Pack size", names: ["pack"], example: "" }, { key: "hsn_code", label: "HSN code", names: ["hsn"], example: "8301" }, { key: "gst_percent", label: "GST (%)", names: ["gst", "gst rate", "gst percent"], example: "18" },
  { key: "min_stock", label: "Minimum stock", names: ["min stock"], example: "" }, { key: "reorder_level", label: "Reorder level", names: ["reorder"], example: "50" }, { key: "max_stock", label: "Maximum stock", names: ["max stock"], example: "" }, { key: "lead_time_days", label: "Lead time (days)", names: ["lead time"], example: "7" }, { key: "purchase_rate", label: "Purchase rate", names: ["rate", "cost"], example: "" }, { key: "description", label: "Description", names: [], example: "" },
];
const UNITS: Record<string, string> = { pc: "piece", pcs: "piece", piece: "piece", pieces: "piece", no: "piece", nos: "piece", number: "piece", numbers: "piece", each: "piece", set: "set", sets: "set", box: "box", boxes: "box", packet: "packet", packets: "packet", pkt: "packet", pack: "packet", roll: "roll", rolls: "roll", metre: "metre", metres: "metre", meter: "metre", meters: "metre", mtr: "metre", m: "metre", kg: "kg", kgs: "kg", kilogram: "kg", kilograms: "kg" };
const NUMBERS = new Set(["pack_size", "gst_percent", "min_stock", "reorder_level", "max_stock", "lead_time_days", "purchase_rate"]);
const plain = (h: string) => h.toLowerCase().replace(/[()%*.:]/g, " ").replace(/[_\s]+/g, " ").trim();

export type AccessoryList = { rows: { row: number; data: Record<string, string> }[]; used: string[]; ignored: string[]; missing: string[]; repeated: string[] };
export function readAccessoryList(sheet: Sheet): AccessoryList {
  const at = new Map<string, number>(), used: string[] = [], ignored: string[] = [], repeated: string[] = [];
  sheet.headers.forEach((h, i) => { const name = plain(h); if (!name) return; const c = ACCESSORY_COLUMNS.find(x => plain(x.label) === name || x.key.replace(/_/g, " ") === name || x.names.includes(name)); if (!c) ignored.push(h); else if (at.has(c.key)) repeated.push(h); else { at.set(c.key, i); used.push(c.label); } });
  const rows = sheet.rows.map(r => ({ row: r.row, data: Object.fromEntries([...at].flatMap(([key, i]) => { let v = (r.cells[i] ?? "").trim(); if (!v) return []; if (key === "uom") v = UNITS[v.toLowerCase().replace(/\.$/, "")] ?? v; else if (NUMBERS.has(key)) v = v.replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/\s*%$/, "").replace(/(?<=\d),(?=\d)/g, ""); return [[key, v]]; })) })).filter(r => Object.keys(r.data).length);
  return { rows, used, ignored, repeated, missing: ACCESSORY_COLUMNS.filter(c => c.required && !at.has(c.key)).map(c => c.label) };
}
const cell = (v: string) => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
export const accessoryTemplate = () => `\ufeff${ACCESSORY_COLUMNS.map(c => cell(c.label)).join(",")}\r\n${ACCESSORY_COLUMNS.map(c => cell(c.example)).join(",")}\r\n`;
