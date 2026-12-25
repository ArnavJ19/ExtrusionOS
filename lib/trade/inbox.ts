// Work that follows an incoming message: fetching its files, reading them, storing them. The database holds the list of work and leases it.
import { fetchMedia, type WhatsAppConfig } from "../communications/whatsapp-cloud.ts";
import { MAX_INBOX_FILE, readInboxFile, type Ocr } from "./inbox-files.ts";
import { createHash } from "node:crypto";

type Row = Record<string, any>;
export type InboxDeps = { call: (command: string, payload: Row) => Promise<any>; store: (path: string, bytes: Uint8Array, mime: string) => Promise<void>; whatsApp: WhatsAppConfig | null; ocr?: Ocr | null; fetcher?: typeof fetch };
export type InboxFile = { id: string; name: string; mime: string; ref?: string | null };

/** Keeps one file and tells the database what is in it. A file of a kind that is not accepted is not stored at all. */
export async function keepFile(deps: InboxDeps, unit: string, file: InboxFile, bytes: Uint8Array) {
  const r = await readInboxFile({ name: file.name, mime: file.mime, bytes }, deps.ocr);
  if (r.status === "refused") return deps.call("file", { id: file.id, status: "refused", mime: r.mime, size: bytes.length, note: r.note });
  const path = `${unit}/${file.id}`; await deps.store(path, bytes, r.mime);
  return deps.call("file", { id: file.id, status: r.status, path, mime: r.mime, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), note: r.note, ...(r.status === "read" ? { text: r.text } : {}) });
}
/** Fetches the files that wait. Without a configured WhatsApp token nothing is claimed, so nothing is given up. */
export async function runInboxFiles(deps: InboxDeps, limit = 10): Promise<{ done: number; failed: number; errors: string[] }> {
  const out = { done: 0, failed: 0, errors: [] as string[] }; if (!deps.whatsApp) return out; let jobs: Row[];
  try { jobs = await deps.call("claim", { limit }) ?? []; } catch (e) { return { ...out, errors: [e instanceof Error ? e.message : "claim failed"] }; }
  for (const j of jobs) try {
    const got = await fetchMedia(deps.whatsApp, j.file.ref, MAX_INBOX_FILE, deps.fetcher);
    if (got.ok) { await keepFile(deps, j.unit_id, { ...j.file, mime: got.mime || j.file.mime }, got.bytes); out.done++; }
    else if (got.permanent) { await deps.call("file", { id: j.file.id, status: /large/.test(got.error) ? "refused" : "failed", note: /large/.test(got.error) ? "The file is larger than 15 MB." : "The file is no longer there. Ask the customer to send it again." }); out.failed++; }
    else { await deps.call("retry", { id: j.id, lease: j.lease, error: got.error }); out.failed++; }
  } catch (e) { out.failed++; const error = e instanceof Error ? e.message : "file failed"; out.errors.push(error); await deps.call("retry", { id: j.id, lease: j.lease, error }).catch(() => undefined); }
  return out;
}
