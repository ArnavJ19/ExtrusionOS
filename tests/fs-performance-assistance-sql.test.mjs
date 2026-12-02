import assert from "node:assert/strict";
import { test } from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

const company = "88101111-1111-4111-8111-111111111111";
const foreign = "88102222-2222-4222-8222-222222222222";
const owner = "88103333-3333-4333-8333-333333333333";
const floor = "88104444-4444-4444-8444-444444444444";
const customer = "88105555-5555-4555-8555-555555555555";
const foreignCustomer = "88106666-6666-4666-8666-666666666666";
const die = "88107777-7777-4777-8777-777777777777";
const profile = "88108888-8888-4888-8888-888888888888";
const foreignProfile = "88108888-8888-4888-8888-888888888889";
const order = "88109999-9999-4999-8999-999999999999";
const request = "88111111-1111-4111-8111-111111111111";

test("scoped order summaries and bounded lists preserve totals, ordered rows and restricted audit writes", async () => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    await db.exec(`
      begin;
      set local session_replication_role = replica;
      insert into public.companies(id,name) values ('${company}', 'Performance sample'), ('${foreign}', 'Foreign sample');
      insert into auth.users(id,email) values ('${owner}', 'test-owner@example.invalid'), ('${floor}', 'test-floor@example.invalid');
      insert into public.app_users(id,company_id,role,is_active,status) values ('${owner}','${company}','owner',true,'active'), ('${floor}','${company}','production_manager',true,'active');
      insert into public.customers(id,company_id,customer_name) values ('${customer}','${company}','Local customer'), ('${foreignCustomer}','${foreign}','Foreign customer');
      insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
        values ('${profile}','${company}','PR-PERF','Measured section',1.5),
          ('${foreignProfile}','${foreign}','PR-FOREIGN','Foreign section',2);
      insert into public.dies(id,company_id,die_number,profile_id,total_runs)
        values ('${die}','${company}','DIE-PERF','${profile}',25),
          (gen_random_uuid(),'${foreign}','DIE-FOREIGN','${foreignProfile}',15);
      insert into public.die_corrections(company_id,die_id,correction_date,correction_reason)
        values ('${company}','${die}','2026-11-01','bearing_issue'), ('${company}','${die}','2026-11-06','die_lines');
      insert into public.orders(id,company_id,customer_id,order_number,order_date,expected_dispatch_date,current_stage,order_value,manufacturing_weight_kg)
      values ('${order}','${company}','${customer}','PERF-00','2026-11-01','2026-11-10','finishing',12500,1000),
        (gen_random_uuid(),'${foreign}','${foreignCustomer}','PERF-FOREIGN','2026-11-01','2026-11-10','packing',999999,1000),
        (gen_random_uuid(),'${company}','${customer}','PERF-PAYMENT','2026-11-01','2026-11-10','payment_pending',3500,1000);
      insert into public.orders(company_id,customer_id,order_number,order_date,expected_dispatch_date,current_stage,order_value,manufacturing_weight_kg)
      select '${company}','${customer}','PERF-' || lpad(i::text,2,'0'),'2026-11-01','2026-11-10','finishing',120,1000
      from generate_series(1,16) i;
      insert into public.production_jobs(company_id,order_id,profile_id,job_number,die_id,planned_date,status,input_billet_weight,output_good_weight)
      values ('${company}','${order}','${profile}','J-PERF-1','${die}','2026-11-20','completed',100,74),
        ('${company}','${order}','${profile}','J-PERF-2','${die}','2026-11-21','completed',200,160);
      insert into public.invoices(company_id,customer_id,invoice_number,invoice_date,status)
        values ('${company}','${customer}','PERF-INV','2026-11-01','sent'),
          ('${foreign}','${foreignCustomer}','PERF-FOREIGN-INV','2026-11-01','sent');
      insert into public.payments(company_id,invoice_id,amount,payment_method,payment_type,payment_status)
        select company_id,id,100,'bank_transfer','RECEIPT','PAID' from public.invoices where invoice_number like 'PERF-%';
      insert into public.expense_ledger(company_id,expense_number,expense_category)
        values ('${company}','PERF-EXP','packaging'), ('${foreign}','PERF-FOREIGN-EXP','packaging');
      insert into public.expense_payments(company_id,expense_ledger_id,amount_paid)
        select company_id,id,100 from public.expense_ledger where expense_number like 'PERF-%';
      commit;
      set role authenticated;
      set request.jwt.claim.role = 'authenticated';
      set request.jwt.claim.sub = '${owner}';
    `);
    const value = async (query, bindings = []) => (await db.query(query, bindings)).rows[0].value;
    const overview = await value("select public.get_order_overview('2026-11-26') as value");
    assert.equal(overview.active, 17);
    assert.equal(overview.delayed, 17);
    assert.equal(overview.value, 14420);
    assert.equal(overview.stages.find((row) => row.status === "payment_pending").count, 1);
    const list = async (search, page) => value(
      "select public.get_operation_database_page('orders',$1,'{}','order_number','asc',$2) as value", [search, page]);
    const first = await list("", 1);
    assert.equal(first.count, 18);
    assert.equal(first.rows.length, 10);
    assert.deepEqual(first, await list("PERF-", 1));
    assert.equal((await list("", 2)).rows.length, 8);
    assert.ok(first.rows.every((row) => row.company_id === company));
    const recovery = await value("select public.get_factory_die_recovery($1,'2026-10-01','2027-01-01') as value", [die]);
    assert.equal(recovery.jobs_count, 2);
    assert.equal(recovery.output_kg, 234);
    assert.equal(recovery.input_kg, 300);
    assert.equal((await value("select public.get_factory_die_recovery($1,'2025-10-01','2027-01-01') as value", [die])).jobs_count, 0);
    assert.deepEqual(await value("select jsonb_agg(to_jsonb(d)) as value from public.get_factory_die_corrections() d"), [
      { id: die, die_number: "DIE-PERF", profile_id: profile, total_runs: 25, correction_count: 2 },
    ]);
    const financeCounts = () => value(`select jsonb_build_array(
      (select count(*) from public.payments), (select count(*) from public.expense_ledger),
      (select count(*) from public.expense_payments)) as value`);
    assert.deepEqual(await financeCounts(), [1, 1, 1]);
    await db.exec(`set request.jwt.claim.sub = '${floor}';`);
    const limited = await value("select public.get_order_overview('2026-11-26') as value");
    assert.equal(limited.active, 17);
    assert.equal(limited.value, 0);
    assert.ok((await list("", 1)).rows.every((row) => !Object.hasOwn(row, "order_value")));
    assert.deepEqual(await financeCounts(), [0, 0, 0]);
    await assert.rejects(db.exec("select prompt from public.factory_assistant_interactions"), /permission denied/);
    await db.exec(`reset role; set role service_role;
      insert into public.factory_assistant_interactions(company_id,user_id,request_id,request_hash,mode,provider,status,prompt,result)
      values ('${company}','${owner}','${request}',repeat('a',64),'ask','local','completed','test question','{"answer":"sample"}');`);
    await assert.rejects(db.exec("update public.factory_assistant_interactions set prompt='changed'"), /permission denied/);
  } finally {
    await db.close();
  }
});
