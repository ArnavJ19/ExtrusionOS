import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";
import { entityLink, entityType } from "../lib/entities/registry.ts";
import { searchRecordLink } from "../lib/entities/search-record-link.ts";

const id = number => `a9130000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const company = id(1), foreignCompany = id(2), owner = id(3), quality = id(4), foreignOwner = id(5), sales = id(6);
const customer = id(10), otherCustomer = id(11), order = id(20), otherOrder = id(21), invoice = id(22), profile = id(23);
const lab = id(24), instrument = id(25);
const job = id(27), machine = id(28), die = id(29), recipe = id(30), batch = id(31);
const packagingMaterial = id(32), packagingPurchase = id(33), dispatchStaff = id(34), foreignMaterial = id(35);
let db, orderNumber, invoiceNumber, materialCode, purchaseNumber;

before(async () => {
  const replay = await replayMigrationChain({ throughMigration: "20261126112500_fs_finance_read_plans.sql", testTemplate: null });
  db = replay.db;
  assert.deepEqual(replay.failures, []);
  await db.exec(`
    insert into public.companies(id,name,gst_state_code) values('${company}','Navigation test','07'),('${foreignCompany}','Foreign navigation test','07');
    insert into auth.users(id,email) values('${owner}','owner@nav.invalid'),('${quality}','quality@nav.invalid'),('${foreignOwner}','other@nav.invalid'),('${sales}','sales@nav.invalid'),
      ('${dispatchStaff}','dispatch@nav.invalid');
    insert into public.app_users(id,company_id,role,full_name,email,is_active,status) values
      ('${owner}','${company}','owner','Owner','owner@nav.invalid',true,'active'),
      ('${quality}','${company}','quality','Quality','quality@nav.invalid',true,'active'),
      ('${foreignOwner}','${foreignCompany}','owner','Foreign owner','other@nav.invalid',true,'active'),
      ('${sales}','${company}','sales_manager','Sales','sales@nav.invalid',true,'active'),
      ('${dispatchStaff}','${company}','dispatch','Dispatch','dispatch@nav.invalid',true,'active');
    insert into public.customers(id,company_id,customer_name,phone) values
      ('${customer}','${company}','Arena Crossrail','+91 98765 43210'),
      ('${otherCustomer}','${foreignCompany}','Foreign Arena Crossrail','9876543210');
    insert into public.orders(id,company_id,order_number,customer_id,order_date,requested_weight_kg,manufacturing_weight_kg,production_quantity_kg) values
      ('${order}','${company}','NAV/24-0123','${customer}',current_date,100,100,100),
      ('${otherOrder}','${foreignCompany}','NAV/24-0123','${otherCustomer}',current_date,100,100,100);
    insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
      values('${profile}','${company}','NAV/24-0123','Navigation rail',1.25);
    insert into public.invoices(id,company_id,invoice_number,customer_id,order_id,place_of_supply_state_code)
      values('${invoice}','${company}','INV-NAV-3371','${customer}','${order}','07');
    insert into public.vendors(id,company_id,vendor_name,vendor_type) values('${id(26)}','${company}','Navigation Test Lab','other');
    insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,unit,consumption_rate)
      values('${packagingMaterial}','${company}','PACK-Z-1102','Packing wrap','stretch_film','meter',1),
        ('${foreignMaterial}','${foreignCompany}','PACK-Z-1102','Packing wrap','stretch_film','meter',1);
    insert into public.packaging_material_purchases(id,company_id,purchase_number,material_id,vendor_id,quantity,unit,rate,invoice_number,notes)
      values('${packagingPurchase}','${company}','PKP-NAV-925','${packagingMaterial}','${id(26)}',2,'meter',12,'SUP-BILL-779','Fixture private receipt note');
    insert into public.lab_requests(id,company_id,request_number,sample_ref,material_kind,material_note,lab_vendor_id,tests,promised_date,created_by)
      values('${lab}','${company}','LAB-NAV-414','Sample 414','other','Test coupon','${id(26)}','[]',current_date+7,'${quality}');
    insert into public.measuring_instruments(id,company_id,code,name,unit,range_min,range_max,registered_by)
      values('${instrument}','${company}','MI-NAV-522','Fixture hardness tester','HW',0,20,'${quality}');
    insert into public.machines(id,company_id,machine_name,machine_type) values('${machine}','${company}','Test ageing oven','aging_oven');
    insert into public.dies(id,company_id,die_number,profile_id,die_status) values('${die}','${company}','NAV-DIE','${profile}','active');
    insert into public.production_jobs(id,company_id,order_id,profile_id,die_id,status,planned_quantity_kg)
      values('${job}','${company}','${order}','${profile}','${die}','planned',50);
    insert into public.treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,
      temp_min_c,temp_max_c,soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by)
      values('${recipe}','${company}','nav_ageing',4,'Recorded ageing','artificial_ageing',array['6063'],'T6',175,195,120,135,2,'approved','${quality}','${owner}');
    insert into public.treatment_batches(id,company_id,batch_number,recipe_id,machine_id,load_note,loaded_by)
      values('${batch}','${company}','NAV-HT-22','${recipe}','${machine}','Recorded test batch','${owner}');
    insert into public.treatment_inputs(company_id,batch_id,production_job_id,profile_id,quantity_kg)
      values('${company}','${batch}','${job}','${profile}',50);`);
  orderNumber = (await db.query("select order_number from public.orders where id = $1", [order])).rows[0].order_number;
  invoiceNumber = (await db.query("select invoice_number from public.invoices where id = $1", [invoice])).rows[0].invoice_number;
  materialCode = (await db.query("select material_code from public.packaging_materials where id = $1", [packagingMaterial])).rows[0].material_code;
  purchaseNumber = (await db.query("select purchase_number from public.packaging_material_purchases where id = $1", [packagingPurchase])).rows[0].purchase_number;
  for (const file of ["20261127102000_fs_navigation_search.sql", "20261127102100_fs_shared_record_references.sql",
    "20261127102300_fs_workflow_search_visibility.sql", "20261127102400_fs_profile_treatment_history.sql",
    "20261206150000_fs_packaging_search.sql"]) {
    await db.exec(readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8"));
  }
});

after(() => db?.close());

const as = (actor, run) => db.transaction(async tx => {
  await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub','${actor}',true);`);
  return run(tx);
});
const search = (actor, term) => as(actor, async tx => (await tx.query("select * from public.search_records($1,20)", [term])).rows);

test("backfilled identifiers rank ahead of fuzzy matches, including compound codes and phone punctuation", async () => {
  assert.equal((await search(owner, "NAV 24 0123"))[0].record_id, profile);
  assert.equal((await search(owner, `${invoiceNumber.slice(0, -1)}8`))[0].record_id, invoice);
  assert.equal((await search(owner, "98765-43210"))[0].record_id, customer);
  assert.equal((await search(foreignOwner, orderNumber))[0].record_id, otherOrder);
  assert.deepEqual(await search(owner, "%%%"), []);
});

test("the index refuses restricted roles and exposes only approved fields through the search RPC", async () => {
  assert.deepEqual(await search(quality, invoiceNumber), []);
  assert.deepEqual(await search(foreignOwner, invoiceNumber), []);
  assert.deepEqual(Object.keys((await search(owner, invoiceNumber))[0]).sort(), ["record_id", "record_number", "status", "title", "type_key"]);
  await assert.rejects(db.transaction(async tx => {
    await tx.exec("set local role anon; select * from public.search_records('NAV',10)");
  }), /permission denied/);
  await assert.rejects(as(owner, tx => tx.exec("delete from public.search_index")), /permission denied/);
});

test("search results require the permission checked by the exact detail page", () => {
  assert.equal(searchRecordLink("profile", profile, "owner")?.href, `/profiles/${profile}`);
  assert.equal(searchRecordLink("profile", profile, "sales")?.href, `/profiles/${profile}`);
  assert.equal(searchRecordLink("profile", profile, "dispatch"), null);
  assert.equal(searchRecordLink("die", die, "quality")?.href, `/dies/${die}`);
  assert.equal(searchRecordLink("die", die, "dispatch"), null);
  assert.equal(searchRecordLink("lab_request", lab, "sales"), null);
  assert.equal(searchRecordLink("lab_request", lab, "quality")?.href, `/quality/workflows/lab/${lab}`);
  assert.equal(searchRecordLink("invoice", invoice, "accounts")?.href, `/invoices/${invoice}`);
  assert.equal(searchRecordLink("invoice", invoice, "viewer"), null);
});

test("writes refresh the same projection and a deleted source disappears", async () => {
  await db.query("update public.customers set customer_name = 'Boreal Systems' where id = $1", [customer]);
  assert.equal((await search(owner, "Boreal Systems"))[0].title, "Boreal Systems");
  assert.deepEqual(await search(owner, "Arena Crossrail"), []);
  const disposable = id(12);
  await db.query("insert into public.customers(id,company_id,customer_name) values($1,$2,'Chromium Factory')", [disposable, company]);
  assert.equal((await search(owner, "Chromium Factory"))[0].record_id, disposable);
  await db.query("update public.customers set deleted_at = now() where id = $1", [disposable]);
  assert.deepEqual(await search(owner, "Chromium Factory"), []);
});

test("workflow search reuses owning role checks and leaves restricted tables sealed", async () => {
  assert.equal((await search(quality, "LAB-NAV-414"))[0].record_id, lab);
  assert.equal((await search(quality, "MI-NAV-522"))[0].record_id, instrument);
  for (const actor of [sales, foreignOwner]) {
    assert.deepEqual(await search(actor, "LAB-NAV-414"), []);
    assert.deepEqual(await search(actor, "MI-NAV-522"), []);
  }
  await assert.rejects(as(quality, tx => tx.exec("select * from public.lab_requests")), /permission denied/);
});

test("profile treatment history uses the recorded input and exact recipe revision", async () => {
  const history = (actor, page) => as(actor, async tx =>
    (await tx.query("select public.get_profile_treatment_history($1,$2) as history", [profile, page])).rows[0].history);
  const data = await history(owner, 1);
  assert.equal(data.count, 1);
  assert.equal(data.rows[0].id, batch);
  assert.equal(data.rows[0].recipe_id, recipe);
  assert.equal(data.rows[0].revision, 4);
  assert.deepEqual(await history(quality, 2), { count: 1, rows: [] });
  await assert.rejects(history(sales, 1), /Treatment history is unavailable/);
  await assert.rejects(history(foreignOwner, 1), /Profile is unavailable/);
});

test("registered results share the app link contract, and new live links reject a foreign source", async () => {
  const { rows } = await db.query("select type_key,table_name,page_url_pattern,display_label from entity_types where search_read_relation is not null");
  assert.equal(rows.length, 38);
  for (const row of rows) {
    assert.equal(entityType(row.type_key)?.table, row.table_name);
    assert.equal(entityLink(row.type_key, order)?.href, row.page_url_pattern.replace("{id}", order));
  }
  await assert.rejects(db.query(`insert into public.record_subscriptions(company_id,user_id,entity_type,entity_id,categories)
    values($1,$2,'order',$3,array['status'])`, [company, owner, otherOrder]), /does not exist in this company/);
  await db.query(`insert into public.record_subscriptions(company_id,user_id,entity_type,entity_id,categories)
    values($1,$2,'order',$3,array['status'])`, [company, owner, order]);
  assert.equal((await db.query("select count(*)::int as total from private.fs_record_source_links where source_table='record_subscriptions' and company_id = $1", [company])).rows[0].total, 1);
});

test("packaging material and purchase searches reuse existing routes and staff access", async () => {
  const material = (await search(dispatchStaff, materialCode.replaceAll("-", " ")))[0];
  assert.equal(material.record_id, packagingMaterial);
  assert.equal(material.title, "Packing wrap");
  const purchase = (await search(owner, "SUP BILL 779")).find(result => result.type_key === "packaging_purchase");
  assert.ok(purchase);
  assert.equal(purchase.record_id, packagingPurchase);
  assert.equal(purchase.record_number, purchaseNumber);
  assert.equal((await search(owner, purchaseNumber))[0].record_id, packagingPurchase);
  assert.deepEqual(await search(owner, "Fixture private receipt note"), []);
  assert.equal((await search(foreignOwner, "Packing wrap"))[0].record_id, foreignMaterial);
  assert.deepEqual(await search(foreignOwner, "SUP BILL 779"), []);
  for (const actor of [sales, quality]) {
    assert.deepEqual(await search(actor, materialCode), []);
    assert.deepEqual(await search(actor, "SUP BILL 779"), []);
  }
  assert.equal(searchRecordLink(material.type_key, material.record_id, "dispatch")?.href, `/packaging/materials/${packagingMaterial}`);
  assert.equal(searchRecordLink(purchase.type_key, purchase.record_id, "owner")?.href, `/packaging/purchases/${packagingPurchase}`);
  assert.equal(searchRecordLink(purchase.type_key, purchase.record_id, "viewer"), null);
});

test("packaging index follows receipt corrections and material lifecycle", async () => {
  await db.query("update public.packaging_material_purchases set invoice_number = 'SUP-CORRECTED-771' where id = $1", [packagingPurchase]);
  assert.equal((await search(dispatchStaff, "SUP CORRECTED 771"))[0].record_id, packagingPurchase);
  assert.deepEqual(await search(dispatchStaff, "SUP BILL 779"), []);
  const temporary = id(36);
  const { rows: [created] } = await db.query("insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,consumption_rate) values($1,$2,'PK-M2760','Temp reel','strapping',1) returning material_code", [temporary, company]);
  assert.equal((await search(owner, created.material_code))[0].record_id, temporary);
  await db.query("delete from public.packaging_materials where id = $1", [temporary]);
  assert.deepEqual(await search(owner, "Temp reel"), []);
});
