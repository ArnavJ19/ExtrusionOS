// Rehearses the cutover of the earlier Om Udyog system on a throwaway local database, then rolls everything back.
// Usage: EXTRUSIONOS_TEST_MIGRATION_TEMPLATE=<template> node --no-warnings --experimental-strip-types scripts/ims-rehearsal.mjs <backup folder>
// The sections of the backup are added to the synthetic profile master first, so this proves the mechanism, not the live master data.
import fs from "node:fs";
import { join } from "node:path";
import { createTradeFixture, ids } from "./lib/trade-fixture.mjs";
import { planLegacyImport } from "../lib/trade/legacy.ts";

const dir = process.argv[2];
const data = Object.fromEntries(fs.readdirSync(dir).filter(f => f.endsWith(".json") && !f.startsWith("_")).map(f => [f.slice(0, -5), JSON.parse(fs.readFileSync(join(dir, f)))]));
const plan = planLegacyImport(data), f = await createTradeFixture();
await f.start();
await f.setup();

const names = (await f.all("select column_name from information_schema.columns where table_schema='public' and table_name='aluminium_profiles' and is_generated='NEVER' and is_identity='NO'")).map(x => x.column_name);
const pattern = (await f.all("select * from aluminium_profiles where id=$1", [ids.profile2]))[0];
for (const p of data.profiles) {
  const code = p.profile_number.replace("OU-", "OM-");
  if ((await f.one("select count(*)::int n from aluminium_profiles where profile_code=$1", [code])).n) { await f.seed("update aluminium_profiles set section_weight_kg_per_m=$2 where profile_code=$1", [code, p.kg_per_m]); continue; }
  const row = { ...pattern, id: f.nextId(), profile_code: code, profile_name: p.name, section_weight_kg_per_m: p.kg_per_m };
  const used = names.filter(k => row[k] !== null && row[k] !== undefined);
  const value = v => typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : v;
  await f.seed(`insert into aluminium_profiles(${used.join(",")}) values(${used.map((_, i) => `$${i + 1}`).join(",")})`, used.map(k => value(row[k])));
}

const batch = await f.cmd("import.start", { label: "Rehearsal", checksum: "b".repeat(64), taken_at: "2026-10-10T10:00:00Z", totals: plan.totals }, ids.admin);
for (let i = 0; i < plan.rows.length; i += 500) await f.cmd("import.load", { id: batch.id, rows: plan.rows.slice(i, i + 500) }, ids.admin);
const check = (await f.cmd("import.check", { id: batch.id }, ids.admin)).result;
console.log("Dry run", JSON.stringify({ ...check, declared: undefined }));
const view = await f.read("import", { id: batch.id });
console.log(view.summary.map(x => `${x.entity}/${x.outcome}: ${x.n}`).join(", "));
for (const x of view.problems) console.log(`  ${x.entity} ${x.outcome}: ${x.message}`);
await f.cmd("import.approve", { id: batch.id, accept_errors: "Rehearsal only, reviewed by hand" }, ids.owner);
const done = (await f.cmd("import.apply", { id: batch.id, source_is_read_only: true, last_numbers: plan.totals.last_numbers }, ids.admin)).result;
console.log("Applied", JSON.stringify(done));
console.log("Ledger faults", (await f.integrity()).length);

let good = 0;
const bad = [];
for (const lot of data.inventory_lots.filter(l => l.pieces_available > 0)) {
  const label = data.bundles.find(x => x.id === lot.bundle_id)?.qr_token;
  for (const code of [lot.qr_token, label, lot.lot_code].filter(Boolean)) {
    const seen = await f.read("scan", { code });
    if (Number(seen.qty) === lot.pieces_available) good++; else bad.push(code);
  }
}
console.log(`Old labels and codes that open the right bundle: ${good}, wrong: ${bad.length}`);
const next = await f.one("select doc_type, last_value from trade_counters where doc_type='receipt' order by fy desc limit 1");
console.log("Receipt numbers continue after", next?.last_value);
await f.rollback();
await f.close();
