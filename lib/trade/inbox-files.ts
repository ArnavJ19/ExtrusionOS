// What customers attach to a message, turned into text where that is certain. Nothing is ever guessed: a photo, a voice note or a scan stays with
// a person unless a reading service is configured. The kind of a file comes from its first bytes, never from its name.
import { inflateSync } from "node:zlib";
import { parseSpreadsheetGrid } from "../master-data/import/spreadsheet.ts";

export const MAX_INBOX_FILE = 15 * 1024 * 1024;
const MAX_TEXT = 12_000, MAX_ROWS = 200;
export type ReadFile = { status: "read"; mime: string; text: string; note?: string } | { status: "person" | "refused"; mime: string; note: string };
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function kindOf(b: Uint8Array): string | null {
  const at = (from: number, s: string) => s.split("").every((c, i) => b[from + i] === c.charCodeAt(0));
  if (at(0, "%PDF-")) return "application/pdf"; if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"; if (b[0] === 0x89 && at(1, "PNG\r\n")) return "image/png"; if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "OggS")) return "audio/ogg"; if (at(0, "#!AMR")) return "audio/amr"; if (at(4, "ftypM4A") || at(4, "ftypisom") || at(4, "ftypmp42")) return "audio/mp4"; if (at(0, "ID3")) return "audio/mpeg"; if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "audio/aac"; if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return "audio/mpeg";
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "application/vnd.ms-excel"; if (at(0, "PK\x03\x04") && Buffer.from(b).includes("xl/workbook.xml")) return XLSX;
  if (b.includes(0)) return null;
  try { new TextDecoder("utf-8", { fatal: true }).decode(b); return "text/plain"; } catch { return null; }
}
/** The text of a PDF that was made on a computer. Fonts with their own numbering give no letters here, and then a person looks at it. */
export function pdfText(bytes: Uint8Array): string {
  const all = Buffer.from(bytes), raw = all.toString("latin1"), out: string[] = []; let from = 0, size = 0;
  for (;;) {
    const start = raw.indexOf("stream", from); if (start < 0 || size > 200_000) break; const end = raw.indexOf("endstream", start); if (end < 0) break; from = end + 9;
    const head = raw.slice(raw.lastIndexOf("obj", start), start), data = start + 6 + (raw[start + 6] === "\r" ? 2 : 1); let content: string;
    if (/\/Filter/.test(head) && !/\/Filter\s*\[?\s*\/FlateDecode\s*\]?/.test(head)) continue;
    try { content = /\/FlateDecode/.test(head) ? inflateSync(all.subarray(data, end), { maxOutputLength: 4_000_000, finishFlush: 2 }).toString("latin1") : raw.slice(data, end); } catch { continue; }
    if (!/\bBT\b/.test(content)) continue;
    for (const m of content.matchAll(/\((?:\\[\s\S]|[^\\()])*\)|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]\b|T\*|\bTm\b|\bET\b/g)) {
      const piece = m[0][0] === "(" ? m[0].slice(1, -1).replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c: string) => /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) : ({ n: "\n", r: "\n", t: " " } as Record<string, string>)[c] ?? c) : m[2] !== undefined && Number(m[2]) === 0 ? " " : "\n";
      out.push(piece); size += piece.length;
    }
  }
  const text = out.join("").replace(/[ \t]+/g, " ").replace(/ ?\n\s*/g, "\n").trim();
  const plain = text.replace(/[^\x20-\x7e\n]/g, "").length; return text.length >= 5 && plain / text.length > 0.95 && /[A-Za-z]{2,}/.test(text) ? text : "";
}

export type Ocr = (file: { name: string; mime: string; bytes: Uint8Array }) => Promise<string | null>;
/** An outside service that reads photos and scans. Used only when Omalco configures all three values. */
export function ocrFrom(env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch): Ocr | null {
  const provider = env.OCR_PROVIDER?.trim(), key = env.OCR_API_KEY?.trim(), url = env.OCR_ENDPOINT_URL?.trim(); if (!provider || !key || !url || !/^https:\/\//.test(url)) return null;
  return async f => { try { const r = await fetcher(url, { method: "POST", signal: AbortSignal.timeout(25_000), headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ provider, fileName: f.name, mimeType: f.mime, base64: Buffer.from(f.bytes).toString("base64") }) });
    const text = r.ok ? ((await r.json()) as { text?: unknown }).text : null; return typeof text === "string" && text.trim() ? text.trim() : null; } catch { return null; } };
}

/** Reads one file. A list that is too long is not cut and passed on as if it were whole: a person takes it. */
export async function readInboxFile(file: { name: string; mime: string; bytes: Uint8Array }, ocr: Ocr | null = null): Promise<ReadFile> {
  if (!file.bytes.length) return { status: "refused", mime: file.mime || "unknown", note: "The file is empty." };
  if (file.bytes.length > MAX_INBOX_FILE) return { status: "refused", mime: file.mime || "unknown", note: "The file is larger than 15 MB." };
  const mime = kindOf(file.bytes); if (!mime) return { status: "refused", mime: file.mime || "unknown", note: "This kind of file is not accepted." };
  const whole = (type: string, text: string, note?: string): ReadFile => !text.trim() ? { status: "person", mime: type, note: "The file holds no text. Please look at it." } : text.length > MAX_TEXT ? { status: "person", mime: type, note: "The list is too long to read by itself. Please look at it." } : { status: "read", mime: type, text: text.trim(), ...(note ? { note } : {}) };
  const csv = mime === "text/plain" && (/csv/.test(file.mime) || /\.csv$/i.test(file.name));
  if (csv || mime === XLSX) try {
    const rows = parseSpreadsheetGrid(csv ? "file.csv" : "file.xlsx", Buffer.from(file.bytes)), type = csv ? "text/csv" : XLSX;
    return rows.length > MAX_ROWS ? { status: "person", mime: type, note: "The list is too long to read by itself. Please look at it." } : whole(type, rows.map(r => r.join(" | ")).join("\n"), csv ? undefined : "Read from the first sheet of the workbook.");
  } catch { return { status: "person", mime: csv ? "text/csv" : XLSX, note: "The list could not be read. Please look at it." }; }
  if (mime === "text/plain") return whole(mime, new TextDecoder().decode(file.bytes));
  if (mime === "application/pdf") { const text = pdfText(file.bytes); if (text) return whole(mime, text); }
  if (mime === "application/pdf" || mime.startsWith("image/")) { const text = ocr ? await ocr({ ...file, mime }) : null; return text ? whole(mime, text, "Read from a picture. Check it.") : { status: "person", mime, note: mime === "application/pdf" ? "A scanned page. Please look at it." : "A photo. Please look at it." }; }
  return { status: "person", mime, note: mime.startsWith("audio/") ? "A voice note. Please listen to it." : "An old Excel file. Please look at it." };
}

/** What the customer wrote now, without the earlier mails underneath. Our own question must never come back as the customer's answer. */
export function newMailText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n"), stop = lines.findIndex((l, i) => /^\s*(On\b.{5,200}\bwrote:|-{2,}\s*(Original Message|Forwarded message)\s*-{2,}|_{10,}|From:\s.+@.+)\s*$/i.test(l) || (/^\s*On\b.{5,}/i.test(l) && /wrote:\s*$/i.test(lines[i + 1] ?? "")));
  return (stop >= 0 ? lines.slice(0, stop) : lines).filter(l => !/^\s*>/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
