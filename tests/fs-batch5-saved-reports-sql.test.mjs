import assert from "node:assert/strict";
import test from "node:test";
import { reportFieldMap } from "../lib/reports/report-builder.ts";
import { apIds as ids, createAutopilotFixture, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

test("Saved report writes validate usable definitions, preserve visibility and record the creator once", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    const { db } = fixture;
    await fixture.start();
    const request = nid(99870);
    const config = {
      report_name: "Private synthetic cash collection",
      data_source: "payments",
      selected_fields: ["payment_date", "signed_amount", "collection_amount"],
      filters: [{ field: "payment_date", operator: "between", value: "2026-09-01|2026-09-30" }],
      grouping: "payment_method",
      date_range: { from: "2026-09-01", to: "2026-09-30" },
      visibility: "private",
    };
    const save = (payload, actor = ids.accounts, key = request) =>
      fixture.asUser("select public.save_report_configuration($1,$2) result", [key, payload], actor).then(([row]) => row.result);

    await assert.rejects(save(config), { code: "42501" });
    await db.query("insert into feature_flags(company_id,module_name,is_enabled) values($1,'report_builder',true),($2,'report_builder',true) on conflict (company_id,module_name) do update set is_enabled=true", [ids.company, ids.foreignCompany]);
    await assert.rejects(save(config, ids.sales), { code: "42501" });
    await assert.rejects(save({ ...config, visibility: "owner_only" }), { code: "42501" });
    await assert.rejects(save({ ...config, company_id: ids.foreignCompany }), { code: "22023" });
    await assert.rejects(save({ ...config, selected_fields: ["company_id"] }), { code: "22023" });
    await assert.rejects(save({ ...config, grouping: "signed_amount" }), { code: "22023" });
    await assert.rejects(save({ ...config, filters: [{ field: "collection_amount", operator: "gt", value: "0" }] }), { code: "22023" });
    await assert.rejects(save({ ...config, filters: [{ field: "payment_method", operator: "between", value: "a|b" }] }), { code: "22023" });
    await assert.rejects(save({ ...config, date_range: { from: "2026-10-01", to: "2026-09-30" } }), { code: "22023" });
    assert.equal((await fixture.one("select count(*) n from saved_reports where company_id=$1", [ids.company])).n, 0);

    const created = await save(config);
    assert.equal(created.report_name, config.report_name);
    assert.equal(created.visibility, "private");
    assert.deepEqual(created.config_json, {
      selected_fields: config.selected_fields, filters: config.filters, grouping: config.grouping, date_range: config.date_range,
    });
    assert.deepEqual(await save(config), created);
    await assert.rejects(save({ ...config, report_name: "Edited report title" }), /request.*already used/i);
    const row = await fixture.one("select company_id,created_by from saved_reports where id=$1", [created.id]);
    assert.deepEqual(row, { company_id: ids.company, created_by: ids.accounts });
    assert.equal((await fixture.one("select count(*) n from audit_logs_enterprise where actor_user_id=$1 and entity_id=$2 and action_type='insert_saved_reports'", [ids.accounts, created.id])).n, 1);
    const visible = (id, actor) => fixture.asUser("select id from saved_reports where id=$1", [id], actor).then(rows => rows.length);
    assert.equal(await visible(created.id, ids.accounts), 1);
    assert.equal(await visible(created.id, ids.admin), 1);
    assert.equal(await visible(created.id, ids.salesManager), 0);
    assert.equal(await visible(created.id, ids.foreign), 0);

    const { id: shared } = await save({ ...config, visibility: "company" }, ids.accounts, nid(99871));
    assert.equal(await visible(shared, ids.salesManager), 1);
    assert.equal(await visible(shared, ids.foreign), 0);
    const { id: internal } = await save({ ...config, visibility: "owner_only" }, ids.admin, nid(99872));
    assert.equal(await visible(internal, ids.owner), 1);
    assert.equal(await visible(internal, ids.accounts), 0);
    await assert.rejects(fixture.asUser("update saved_reports set visibility='company' where id=$1", [created.id], ids.owner), { code: "42501" });
    await assert.rejects(fixture.asUser("delete from saved_reports where id=$1", [created.id], ids.accounts), { code: "42501" });

    for (const [source, fields] of Object.entries(reportFieldMap)) {
      assert.deepEqual((await fixture.one("select private.fs_report_allowed_fields($1) fields", [source])).fields, fields, source);
    }
    assert.deepEqual((await fixture.one("select private.fs_report_allowed_fields('purchases') fields")).fields, reportFieldMap.packaging_material_purchases);
  } finally {
    await fixture.db.close();
  }
});
