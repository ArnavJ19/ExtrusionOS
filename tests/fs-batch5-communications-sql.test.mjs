import assert from "node:assert/strict";
import test from "node:test";
import { apIds as ids, createAutopilotFixture, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

test("Quotation assistant draft and analysis share one audited transaction with guarded status changes", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    const { db } = fixture;
    await fixture.start();
    const request = nid(99780);
    const digest = "a".repeat(64);
    const output = {
      confidenceScore: 75,
      redactedInputText: "Need 500 kg of powder-coated profile",
      matchedCustomer: { id: ids.customer },
      suggestedItems: [{ profile_id: ids.profile }],
      externalAi: null
    };
    const save = (value, { key = request, hash = digest, actor = ids.sales } = {}) =>
      fixture.asUser("select public.record_quotation_assistant_analysis($1,'manual',$2,$3) result", [key, hash, value], actor)
        .then(([row]) => row.result);
    const mark = (id, before, after, actor = ids.sales) =>
      fixture.asUser("select public.mark_quotation_suggestion($1,$2,$3) status", [id, before, after], actor)
        .then(([row]) => row.status);

    await assert.rejects(save(output), { code: "42501" });
    await db.query("insert into feature_flags(company_id,module_name,is_enabled) values ($1,'ai_assistant',true),($2,'ai_assistant',true) on conflict (company_id,module_name) do update set is_enabled=true", [ids.company, ids.foreignCompany]);
    assert.equal(await save(null), null);
    await assert.rejects(save(output, { actor: ids.productionManager }), { code: "42501" });
    await assert.rejects(save({ ...output, confidenceScore: -1 }), { code: "22023" });
    await assert.rejects(save({ ...output, matchedCustomer: { id: nid(99781) } }), { code: "23503" });
    const foreignProfile = nid(99782);
    await db.query("insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m) values($1,$2,'SYNTHETIC-FS5-FOREIGN','Foreign fixture',1)", [foreignProfile, ids.foreignCompany]);
    await assert.rejects(save({ ...output, suggestedItems: [{ profile_id: foreignProfile }] }), { code: "23503" });
    await assert.rejects(save({ ...output, similarQuotes: [{ id: nid(99781) }] }), { code: "23503" });
    assert.equal((await fixture.one("select count(*) n from ai_interactions where company_id=$1", [ids.company])).n, 0);

    await db.exec(`create function pg_temp.reject_synthetic_suggestion() returns trigger language plpgsql as
      $$ begin raise exception 'Synthetic suggestion write failure'; end $$;
      create trigger test_suggestion_failure before insert on public.quote_suggestions for each row
      execute function pg_temp.reject_synthetic_suggestion();`);
    await assert.rejects(save(output), /synthetic suggestion write failure/i);
    assert.equal((await fixture.one("select count(*) n from ai_interactions where company_id=$1", [ids.company])).n, 0);
    await db.exec("drop trigger test_suggestion_failure on public.quote_suggestions");

    const saved = await save(output);
    assert.deepEqual(saved.output, output);
    assert.equal(saved.suggestion.customer_id, ids.customer);
    assert.equal(saved.suggestion.suggested_by, ids.sales);
    assert.equal(saved.suggestion.status, "draft");
    assert.equal(saved.interaction.user_id, ids.sales);
    assert.equal(saved.interaction.input_text, output.redactedInputText);
    assert.deepEqual(await save(null), saved);
    assert.deepEqual(await save({ ...output, confidenceScore: 30 }), saved);
    await assert.rejects(save(null, { hash: "b".repeat(64) }), /request.*already used/i);
    await assert.rejects(save(null, { actor: ids.owner }), /request.*already used/i);

    await assert.rejects(mark(saved.suggestion.id, "draft", "accepted", ids.foreign), { code: "23503" });
    await assert.rejects(mark(saved.suggestion.id, "draft", "converted_to_quote"), { code: "22023" });
    assert.equal(await mark(saved.suggestion.id, "draft", "accepted"), "accepted");
    assert.equal(await mark(saved.suggestion.id, "draft", "accepted"), "accepted");
    await assert.rejects(mark(saved.suggestion.id, "draft", "rejected"), /status changed/i);
    assert.equal((await save(null)).suggestion.status, "accepted");
    assert.equal((await fixture.one("select count(*) n from quotes where company_id=$1 and id=$2", [ids.company, saved.suggestion.id])).n, 0);

    await assert.rejects(fixture.asUser("update quote_suggestions set status='draft' where id=$1", [saved.suggestion.id], ids.owner), { code: "42501" });
    await assert.rejects(fixture.asUser("delete from ai_interactions where id=$1", [saved.interaction.id], ids.owner), { code: "42501" });
    await db.query("update quote_suggestions set status='converted_to_quote' where id=$1", [saved.suggestion.id]);
    await assert.rejects(mark(saved.suggestion.id, "accepted", "rejected"), /status changed/i);
    const rows = (await db.query("select action_type,actor_user_id from audit_logs_enterprise where entity_id in ($1,$2) and actor_user_id=$3 order by action_type", [saved.interaction.id, saved.suggestion.id, ids.sales])).rows;
    assert.deepEqual(rows, ["insert_ai_interactions", "insert_quote_suggestions", "update_quote_suggestions"]
      .map(action_type => ({ action_type, actor_user_id: ids.sales })));
  } finally {
    await fixture.db.close();
  }
});

test("WhatsApp records remain company-scoped and record a manual log without activating a campaign", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    await fixture.start();
    const apply = (kind, payload, key, actor = ids.owner) =>
      fixture.asUser("select public.save_whatsapp_record($1,$2,$3) id", [key, kind, payload], actor).then(([row]) => row.id);
    const local = { template_name: "Dispatch follow-up", template_category: "dispatch_update", body: "Your dispatch reference is ready" };
    const template = await apply("template", local, nid(99783));
    assert.equal(await apply("template", local, nid(99783)), template);
    await assert.rejects(apply("template", local, nid(99784), ids.sales), { code: "42501" });
    await assert.rejects(apply("template", { ...local, approval_status: "approved" }, nid(99785)), { code: "22023" });
    await assert.rejects(apply("template", { ...local, body: "different request" }, nid(99783)), /request.*already used/i);
    assert.deepEqual(await fixture.one("select approval_status,is_active from whatsapp_templates where id=$1", [template]), { approval_status: "draft", is_active: false });

    const foreignTemplate = await apply("template", local, nid(99786), ids.foreign);
    const campaign = { campaign_name: "Dispatch updates", trigger_event: "dispatch_created", delay_hours: 2, template_id: template };
    await assert.rejects(apply("campaign", { ...campaign, template_id: foreignTemplate }, nid(99787)), { code: "23503" });
    await assert.rejects(apply("campaign", { ...campaign, delay_hours: 2.5 }, nid(99787)), { code: "22023" });
    const campaignId = await apply("campaign", campaign, nid(99787));
    assert.deepEqual(await fixture.one("select is_active,template_id,delay_hours from message_campaigns where id=$1", [campaignId]), { is_active: false, template_id: template, delay_hours: 2 });

    const log = { customer_id: ids.customer, template_id: template, related_entity_type: "order", related_entity_id: ids.order, recipient_phone: "+91 99999 00000", message_body: "Dispatch reference shared manually" };
    await assert.rejects(apply("log", { ...log, related_entity_id: ids.foreignOrder }, nid(99788), ids.sales), { code: "23503" });
    await assert.rejects(apply("log", { ...log, status: "sent" }, nid(99788), ids.sales), { code: "22023" });
    await assert.rejects(apply("log", log, nid(99788), ids.productionManager), { code: "42501" });
    const logId = await apply("log", log, nid(99788), ids.sales);
    assert.equal(await apply("log", log, nid(99788), ids.sales), logId);
    assert.deepEqual(await fixture.one("select company_id,created_by,status,channel,sent_at is not null timed,provider_message_id from outbound_messages where id=$1", [logId]),
      { company_id: ids.company, created_by: ids.sales, status: "manually_logged", channel: "whatsapp", timed: true, provider_message_id: null });
    assert.deepEqual(await fixture.one("select entity_type,entity_id from private.fs_record_source_links where source_table='outbound_messages' and id=$1", [logId]), { entity_type: "order", entity_id: ids.order });
    assert.equal((await fixture.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='insert_outbound_messages'", [logId, ids.sales])).n, 1);
    assert.equal((await fixture.asUser("select id from outbound_messages where id=$1", [logId], ids.foreign)).length, 0);
    assert.equal((await fixture.asUser("select id from outbound_messages where id=$1", [logId], ids.productionManager)).length, 0);
    await assert.rejects(fixture.asUser("update message_campaigns set is_active=true where id=$1", [campaignId], ids.owner), { code: "42501" });
    await assert.rejects(fixture.asUser("delete from outbound_messages where id=$1", [logId], ids.sales), { code: "42501" });
  } finally {
    await fixture.db.close();
  }
});
