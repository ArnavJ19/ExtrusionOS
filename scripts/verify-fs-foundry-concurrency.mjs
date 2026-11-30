import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const url = new URL(process.env.EOS_CONTRACT_DATABASE_URL ?? "");
if (!["127.0.0.1", "localhost"].includes(url.hostname) || !["postgres:", "postgresql:"].includes(url.protocol)) {
  throw new Error("Use the disposable Foundry acceptance database.");
}

const company = "60000000-0000-4000-8000-000000000001";
const operator = "60000000-0000-4000-8000-000000000003";
const lot = randomUUID();
const first = randomUUID();
const second = randomUUID();
const reference = `QA-CONC-${lot.slice(0, 8)}`;
const payload = JSON.stringify([{ kind: "scrap", lot_id: lot, kg: 15, reference: "Synthetic contention test" }]);

function sql(text, onLocked) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.EOS_PSQL ?? "psql", ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url.href], { windowsHide: true });
    let output = "";
    let errors = "";
    let notified = false;
    child.stdout.on("data", chunk => {
      output += chunk;
      if (!notified && output.includes("charge locked")) {
        notified = true;
        onLocked?.();
      }
    });
    child.stderr.on("data", chunk => { errors += chunk; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, output: output.trim(), errors }));
    child.stdin.end(text);
  });
}

const seed = await sql(`
  insert into public.foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,scrap_category,
    weight_kg,scrap_quality,alloy,origin_reference)
  values('${lot}','${company}','${reference}','in_house','butt_end',20,'clean','6063','Independent synthetic transactions');
  insert into public.foundry_batches(id,company_id,furnace_number,furnace_name,production_date,alloy,temper,billet_length_mm,
    billet_diameter_mm,billet_diameter_inch,billet_count,status,charge_basis)
  values ('${first}','${company}','QF1','QA furnace 1',private.ist_today(),'6063','T5',1000,101.6,4,1,'planned','weighed'),
    ('${second}','${company}','QF2','QA furnace 2',private.ist_today(),'6063','T5',1000,101.6,4,1,'planned','weighed');
`);
assert.equal(seed.code, 0, seed.errors);

const begin = `begin; set local role authenticated;
  set local "request.jwt.claim.sub" = '${operator}';`;
async function fingerprint(heat) {
  const result = await sql(`${begin}
    select public.foundry_charge_sheet('${heat}','${payload}') ->> 'fingerprint';
    commit;`);
  assert.equal(result.code, 0, result.errors);
  assert.match(result.output, /^[0-9a-f]{64}$/);
  return result.output;
}
const [firstPreview, secondPreview] = await Promise.all([fingerprint(first), fingerprint(second)]);
const post = (heat, review) => `select public.foundry_charge_sheet('${heat}','${payload}','${randomUUID()}','${review}');`;
let onLocked;
const locked = new Promise(resolve => { onLocked = resolve; });
const winning = sql(`${begin}
  ${post(first, firstPreview)}
  \\echo charge locked
  select pg_sleep(2);
  commit;`, onLocked);
const firstState = await Promise.race([locked.then(() => null), winning]);
assert.equal(firstState, null, firstState?.errors);
const [won, lost] = await Promise.all([winning, sql(`${begin} ${post(second, secondPreview)} commit;`)]);
assert.equal(won.code, 0, won.errors);
assert.notEqual(lost.code, 0);
assert.match(lost.errors, /lacks available stock/);
const result = await sql(`
  select available_weight_kg,(select count(*) from public.foundry_charge_sheets where heat_id in ('${first}','${second}'))
    from public.foundry_aluminium_scrap where id='${lot}';
`);
assert.equal(result.output, "5.000|1", result.errors);
console.log("Two authenticated PostgreSQL sessions competed for 20 kg. One posted 15 kg; one rolled back; 5 kg remained.");
