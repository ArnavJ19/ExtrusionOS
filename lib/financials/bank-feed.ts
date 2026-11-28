import { createHash } from "node:crypto";
import { parseCsv } from "../master-data/import/spreadsheet.ts";
import { autoMapBank, buildStatementRows } from "./bank-statement.ts";

const MAX_BYTES = 900000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function parseBankFeed(text: string) {
  const sheet = parseCsv(text);
  const mapping = autoMapBank(sheet.headers);
  if (mapping.credit == null || mapping.debit == null || mapping.reference == null
    || !sheet.headers[mapping.date]?.match(/^date$/i) || !sheet.headers[mapping.narration]?.match(/^narration$/i)) {
    throw new Error("Bank feed columns do not match the configured format.");
  }
  const result = buildStatementRows([sheet.headers, ...sheet.rows.map(row => row.cells)], 0, mapping, "YYYY-MM-DD");
  if (result.errors.length || result.rows.length < 1 || result.rows.length > 3000) {
    throw new Error("Bank feed must contain 1 to 3,000 valid transactions.");
  }
  return result.rows;
}

type FeedDatabase = {
  rpc: (name: string, payload: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function synchronizeBankFeed(admin: FeedDatabase, config = process.env, request = fetch) {
  const endpoint = config.FINANCE_BANK_FEED_URL;
  if (!endpoint) return null;
  const url = new URL(endpoint);
  const token = config.FINANCE_BANK_FEED_TOKEN;
  const company = config.FINANCE_BANK_FEED_COMPANY_ID ?? "";
  const actor = config.FINANCE_BANK_FEED_ACTOR_ID ?? "";
  const account = config.FINANCE_BANK_FEED_ACCOUNT?.trim() ?? "";
  if (url.protocol !== "https:" || url.username || url.password || !token
    || !UUID.test(company) || !UUID.test(actor) || !account || account.length > 80) {
    throw new Error("Bank feed is not configured.");
  }
  const response = await request(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "text/csv" },
    signal: AbortSignal.timeout(8000), redirect: "error", cache: "no-store",
  });
  if (response.status === 204) return { state: "empty" };
  const reader = response.body?.getReader();
  if (!response.ok || !reader || !/^text\/csv(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("Bank feed did not return a statement.");
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      length += next.value.byteLength;
      if (length > MAX_BYTES) throw new Error("Bank feed statement is too large.");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, length);
  const closing = response.headers.get("x-closing-balance");
  if (closing != null && (!/^-?\d+(\.\d{1,2})?$/.test(closing) || Math.abs(Number(closing)) > 1000000000)) {
    throw new Error("Bank feed closing balance is invalid.");
  }
  const result = await admin.rpc("fs_finance_import_feed", {
    p_company: company, p_actor: actor, p_payload: {
      source_name: "Automatic bank feed",
      file_fingerprint: createHash("sha256").update(bytes).digest("hex"),
      account_label: account, rows: parseBankFeed(bytes.toString("utf8")),
      ...(closing != null ? { closing_balance: Number(closing) } : {}),
    },
  });
  if (result.error) throw new Error("Bank feed import failed.");
  const data = result.data as { already_imported?: boolean; new_lines?: number } | null;
  return { state: data?.already_imported ? "already_imported" : "imported", newLines: data?.new_lines ?? 0 };
}
