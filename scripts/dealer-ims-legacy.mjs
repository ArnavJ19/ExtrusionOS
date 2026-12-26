// Moves the earlier Om Udyog inventory system into ExtrusionOS under control. Each step is separate and safe to repeat.
//   export  read-only copy of the earlier database to a folder, with a checksum of every table
//   plan    offline: what would be imported, what stays a record, what stays in the backup, and the totals
//   load    sends the planned rows to an import of one dealer (Data migration in that dealer's system). It posts no stock: the dry run,
//           the second person's approval and the posting happen on that screen.
// Usage: node --no-warnings --experimental-strip-types scripts/ims-legacy.mjs <export|plan|load> <folder> [--dealer CODE] [--label "Cutover"]
// Environment: export needs LEGACY_SUPABASE_URL and LEGACY_SUPABASE_KEY; load needs EXTRUSIONOS_SUPABASE_URL,
// EXTRUSIONOS_SUPABASE_KEY (publishable) and an owner or admin sign-in in EXTRUSIONOS_EMAIL and EXTRUSIONOS_PASSWORD.
// Keys are read from the environment only and are never printed or written to a file.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planLegacyImport } from "../lib/trade/legacy.ts";

const [mode, dir] = process.argv.slice(2), label = process.argv.includes("--label") ? process.argv[process.argv.indexOf("--label") + 1] : "Om Udyog cutover";
const dealer = process.argv.includes("--dealer") ? process.argv[process.argv.indexOf("--dealer") + 1]?.toUpperCase() : "";
const need = k => { const v = process.env[k]; if (!v) throw Error(`Set ${k} first`); return v; }, sha = x => createHash("sha256").update(x).digest("hex");
const TABLES = "organizations sites profiles profile_aliases profile_standard_lengths customers storage_areas storage_racks storage_locations storage_rules bundles dispatches dispatch_items inventory_lots inventory_movements goods_receipts goods_receipt_items bundle_receipts receipt_inspections sales sales_lines sales_allocations customer_orders customer_order_lines order_collections stock_reservations transfers transfer_items transfer_checks stock_issues stock_counts stock_count_items blind_counts blind_count_items rack_audits rack_audit_items cycle_count_plans quantity_corrections customer_returns return_inspections disputes dispute_items dispute_comments dispute_investigations dispute_commitments dispute_evidence settlement_fulfilments replenishment_requests site_day_closures commercial_price_lists commercial_pricing_rules commercial_pricing_rule_revisions pricing_approval_requests pricing_approval_decisions sales_conversations sales_conversation_messages sales_enquiries sales_enquiry_lines sales_enquiry_revisions sales_clarification_requests proforma_invoices proforma_invoice_lines proforma_invoice_charges stock_thresholds tolerance_settings system_settings number_sequences label_prints problem_reports pattern_flags report_generations workflow_tasks integrity_runs attachments audit_logs".split(" ");
function backup() {
  const files = readdirSync(dir).filter(f => f.endsWith(".json") && !f.startsWith("_")).sort(), data = {}, sums = {};
  for (const f of files) { const text = readFileSync(join(dir, f)), rows = JSON.parse(text); if (!Array.isArray(rows)) throw Error(`${f} is not a list of rows`); data[f.slice(0, -5)] = rows; sums[f] = sha(text); }
  if (!data.inventory_lots || !data.profiles || !data.sites) throw Error("This folder does not hold a complete backup");
  const manifest = existsSync(join(dir, "_manifest.json")) ? JSON.parse(readFileSync(join(dir, "_manifest.json"))) : null;
  if (manifest) for (const [f, s] of Object.entries(manifest.files)) if (sums[f] !== s) throw Error(`${f} changed after the export`);
  return { data, checksum: sha(JSON.stringify(sums)), taken_at: manifest?.taken_at ?? null };
}
if (!["export", "plan", "load"].includes(mode) || !dir) { console.error("Choose export, plan or load, and a folder"); process.exit(2); }

if (mode === "export") {
  if (existsSync(dir) && readdirSync(dir).length) throw Error("Choose an empty folder; a backup is never overwritten");
  const url = need("LEGACY_SUPABASE_URL").replace(/\/$/, ""), key = need("LEGACY_SUPABASE_KEY"), taken_at = new Date().toISOString(), files = {}, missing = []; mkdirSync(dir, { recursive: true });
  for (const t of TABLES) {
    const rows = []; let total = null;
    for (let from = 0; ; from += 1000) {   // GET only: this tool has no way to change the earlier system
      const r = await fetch(`${url}/rest/v1/${t}?select=*&order=id.asc&limit=1000&offset=${from}`, { headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact" } });
      if (r.status === 404) { missing.push(t); break; } if (!r.ok) throw Error(`${t}: the earlier system answered ${r.status}. The backup is not complete.`);
      total = Number(r.headers.get("content-range")?.split("/")[1]); const page = await r.json(); rows.push(...page); if (page.length < 1000) break;
    }
    if (missing.includes(t)) continue; if (Number.isFinite(total) && total !== rows.length) throw Error(`${t}: ${rows.length} of ${total} rows arrived. Stop posting in the earlier system and export again.`);
    const text = JSON.stringify(rows); writeFileSync(join(dir, `${t}.json`), text); files[`${t}.json`] = sha(text); console.log(`${t}: ${rows.length}`);
  }
  writeFileSync(join(dir, "_manifest.json"), JSON.stringify({ taken_at, files, not_in_that_version: missing }, null, 2)); console.log(`Backup complete. Checksum ${backup().checksum}`);
} else {
  const b = backup(), plan = planLegacyImport(b.data), count = Object.entries(Object.groupBy(plan.rows, r => r.entity)).map(([k, v]) => `${k} ${v.length}`).join(", ");
  console.log(`Checksum ${b.checksum}\nRows: ${count}\nTotals: ${JSON.stringify(plan.totals)}`); for (const t of plan.tables) console.log(`  ${t.table}: ${t.rows}, ${t.use}`); for (const x of plan.notes) console.log(`  Note: ${x}`);
  if (mode === "load") {
    if (!b.taken_at) throw Error("This folder has no manifest. Load only a backup made by the export step.");
    const url = need("EXTRUSIONOS_SUPABASE_URL").replace(/\/$/, ""), apikey = need("EXTRUSIONOS_SUPABASE_KEY"), login = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey, "Content-Type": "application/json" }, body: JSON.stringify({ email: need("EXTRUSIONOS_EMAIL"), password: need("EXTRUSIONOS_PASSWORD") }) });
    if (!login.ok) throw Error("ExtrusionOS did not accept the sign-in"); const { access_token } = await login.json();
    const rpc = async (name, body) => { const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey, Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw Error(j.message ?? `ExtrusionOS answered ${r.status}`); return j; };
    // The data goes into exactly one dealer, named on the command line.
    const unit = (await rpc("trade_read", { p_view: "dealers", p_params: {} })).rows.find(d => d.status === "open" && d.code === dealer); if (!unit) throw Error(`Name an open dealer with --dealer CODE${dealer ? `; ${dealer} is not one` : ""}`);
    const command = (p_command, payload) => rpc("trade_command", { p_command, p_payload: { unit_id: unit.unit_id, ...payload, request_id: randomUUID() } });
    const { id } = await command("import.start", { label, checksum: b.checksum, taken_at: b.taken_at, totals: plan.totals });
    for (let i = 0; i < plan.rows.length; i += 500) { await command("import.load", { id, rows: plan.rows.slice(i, i + 500) }); console.log(`Loaded ${Math.min(i + 500, plan.rows.length)} of ${plan.rows.length}`); }
    console.log("Loaded. Open the dealer's system, Data migration, and run the dry run. No stock was posted.");
  }
}
