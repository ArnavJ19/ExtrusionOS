// Controlled CSV import for instruments that export files (§23), e.g. a spectrometer or tensile tester report.
// Header row: measured_at, subject_kind, subject_id, then one column per reading. Numbers become numbers,
// true/false become booleans. The packet ID is derived from the file name, line number and line text, so
// importing the same file again produces the same IDs and the server refuses nothing twice.
import { createHash } from "node:crypto";
import { basename } from "node:path";

function splitLine(line) {
  const out = []; let cell = ""; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cell); cell = ""; }
    else cell += c;
  }
  if (quoted) throw new Error("Unclosed quote");
  out.push(cell);
  return out.map((v) => v.trim());
}

function value(raw) {
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (raw === "true" || raw === "false") return raw === "true";
  return raw;
}

/** Returns { packets, errors }; a bad line is reported with its number and never guessed. */
export function csvPackets(text, fileName) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/);
  const header = splitLine(lines[0] ?? "");
  const errors = [], packets = [];
  for (const required of ["measured_at", "subject_kind", "subject_id"]) {
    if (!header.includes(required)) return { packets, errors: [`Header must include ${required}`] };
  }
  if (new Set(header).size !== header.length) return { packets, errors: ["Header has a repeated column"] };
  const file = basename(String(fileName));
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let cells;
    try { cells = splitLine(line); } catch { errors.push(`Line ${i + 1}: unclosed quote`); continue; }
    if (cells.length !== header.length) { errors.push(`Line ${i + 1}: expected ${header.length} cells, found ${cells.length}`); continue; }
    const row = Object.fromEntries(header.map((h, k) => [h, cells[k]]));
    if (Number.isNaN(Date.parse(row.measured_at)) || !/[zZ]|[+-]\d\d:?\d\d$/.test(row.measured_at)) { errors.push(`Line ${i + 1}: measured_at needs a date-time with a time zone`); continue; }
    if (!/^[0-9a-f-]{36}$/i.test(row.subject_id)) { errors.push(`Line ${i + 1}: subject_id is not a record id`); continue; }
    const readings = Object.fromEntries(header.filter((h) => !["measured_at", "subject_kind", "subject_id"].includes(h)).map((h) => [h, value(row[h])]));
    const packet_id = `csv-${createHash("sha256").update(`${file}:${i + 1}:${line}`).digest("hex").slice(0, 40)}`;
    packets.push({ packet_id, measured_at: new Date(row.measured_at).toISOString(), subject_kind: row.subject_kind, subject_id: row.subject_id.toLowerCase(), readings });
  }
  return { packets, errors };
}
