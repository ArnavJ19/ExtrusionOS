import assert from "node:assert/strict";
import test from "node:test";
import { apIds as ids, createAutopilotFixture, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

test("Manual work preserves scope, audit authorship and exact retries", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    const { asUser, db, one } = fixture;
    const dealerId = nid(99100);
    const otherDealer = nid(99101);
    const dealerOrder = nid(99102);
    await db.exec("set session_replication_role=replica");
    await db.query("insert into dealers(id,company_id,dealer_code,dealer_name) values($1,$3,'FS6-D1','Synthetic dealer'),($2,$3,'FS6-D2','Different synthetic dealer')", [dealerId, otherDealer, ids.company]);
    await db.query("update app_users set dealer_id=$1 where id=$2", [dealerId, ids.dealer]);
    await db.query("insert into dealer_orders(id,company_id,dealer_id,order_number) values($1,$2,$3,'FS6-DEALER-ORDER')", [dealerOrder, ids.company, dealerId]);
    await db.exec("set session_replication_role=origin");
    await fixture.start();
    const task = (record, actor = ids.owner, key = nid(99103)) =>
      asUser("select public.create_manual_task($1,$2) saved", [key, record], actor).then(([row]) => row.saved);
    const notification = (record, actor = ids.owner, key = nid(99104)) =>
      asUser("select public.publish_manual_notification($1,$2) saved", [key, record], actor).then(([row]) => row.saved);

    const request = { title: "Review shop-floor stock", assigned_to: ids.production, related_entity_type: "orders", related_entity_id: ids.order };
    await assert.rejects(task(request, ids.viewer), { code: "42501" });
    await assert.rejects(task(request, ids.inactive), { code: "42501" });
    await assert.rejects(task({ ...request, company_id: ids.foreignCompany }), { code: "22023" });
    await assert.rejects(task({ ...request, assigned_to: ids.foreign }), { code: "23503" });
    await assert.rejects(task({ ...request, related_entity_id: nid(99110) }), { code: "23503" });
    await assert.rejects(task({ ...request, related_entity_type: "unsupported_type" }), { code: "23514" });
    const created = await task(request);
    assert.equal(created.created_by, ids.owner);
    assert.equal(created.company_id, ids.company);
    assert.equal(created.related_entity_type, "order");
    assert.deepEqual(await task(request), created);
    await assert.rejects(task({ ...request, title: "Changed details" }), /already used/i);
    await assert.rejects(task(request, ids.admin), /already used/i);
    assert.equal((await one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='task_created'", [created.id, ids.owner])).n, 1);

    const setStatus = (id, status, actor) => asUser("select public.set_manual_task_status($1,$2) saved", [id, status], actor).then(([row]) => row.saved);
    await assert.rejects(setStatus(created.id, "completed", ids.dealer), { code: "42501" });
    await assert.rejects(setStatus(created.id, "completed", ids.foreign), { code: "42501" });
    const completed = await setStatus(created.id, "completed", ids.admin);
    assert.ok(completed.completed_at);
    assert.deepEqual(await setStatus(created.id, "completed", ids.admin), completed);
    assert.equal((await one("select count(*) n from audit_logs_enterprise where entity_id=$1 and action_type='task_status_changed'", [created.id])).n, 1);

    const dealerRequest = { title: "Check dealer order", assigned_to: ids.dealer };
    await assert.rejects(task({ ...dealerRequest, dealership_id: otherDealer }, ids.dealer, nid(99105)), { code: "42501" });
    await assert.rejects(task({ ...dealerRequest, assigned_to: ids.production }, ids.dealer, nid(99105)), { code: "23503" });
    const dealerTask = await task(dealerRequest, ids.dealer, nid(99105));
    assert.equal(dealerTask.dealership_id, dealerId);
    assert.equal((await setStatus(dealerTask.id, "in_progress", ids.dealer)).status, "in_progress");

    const message = { title: "Inspection notes ready", recipient_user_id: ids.quality, severity: "info" };
    await assert.rejects(notification(message, ids.sales), { code: "42501" });
    await assert.rejects(notification({ ...message, recipient_user_id: ids.foreign }), { code: "23503" });
    await assert.rejects(notification({ ...message, is_read: true }), { code: "22023" });
    const published = await notification(message);
    assert.equal(published.created_by, ids.owner);
    assert.equal(published.is_read, false);
    assert.deepEqual(await notification(message), published);
    await assert.rejects(asUser("select public.mark_notification_read($1)", [published.id], ids.viewer), { code: "42501" });
    await asUser("select public.mark_notification_read($1)", [published.id], ids.quality);
    assert.equal((await one("select is_read from notifications where id=$1", [published.id])).is_read, true);

    const broadcast = await notification({ title: "Factory briefing" }, ids.owner, nid(99106));
    await asUser("select public.mark_notification_read($1)", [broadcast.id], ids.viewer);
    assert.equal((await one("select is_read from notifications where id=$1", [broadcast.id])).is_read, false);
    assert.equal((await one("select count(*) n from notification_read_receipts where notification_id=$1 and user_id=$2", [broadcast.id, ids.viewer])).n, 1);

    for (const table of ["tasks", "notifications"]) {
      await assert.rejects(asUser(`insert into public.${table} default values`, [], ids.owner), { code: "42501" });
      await assert.rejects(asUser(`update public.${table} set title='Blocked' where false`, [], ids.admin), { code: "42501" });
      await assert.rejects(asUser(`delete from public.${table} where false`, [], ids.owner), { code: "42501" });
      assert.deepEqual(await one(`select has_table_privilege('authenticated',$1,'truncate') as staff,
        has_table_privilege('anon',$1,'truncate') as anonymous`, [`public.${table}`]), { staff: false, anonymous: false });
    }

    const addComment = (text, visibility) => asUser(`insert into public.dealer_order_comments(company_id,dealer_order_id,comment_text,visibility,created_by,created_by_role)
      values($1,$2,$3,$4,$5,'owner')`, [ids.company, dealerOrder, text, visibility, ids.owner]);
    await addComment("Synthetic internal review", "factory_only");
    await addComment("Synthetic customer update", "dealer_factory");
    assert.deepEqual(await asUser("select body from public.notifications where related_entity_id=$1", [dealerOrder], ids.dealer), [{ body: "Synthetic customer update" }]);

    await asUser("select public.ensure_staff_default_roles()", [], ids.owner);
    const role = await one("select id from roles where company_id=$1 and role_key='sales'", [ids.company]);
    const invite = nid(99107);
    await db.query("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'Synthetic invite','custom-fs6@example.invalid',$4,$5,now()+interval '1 day')",
      [invite, ids.company, role.id, "b".repeat(64), ids.owner]);
    await assert.rejects(asUser("select public.record_invite_notification($1)", [invite], ids.foreign), { code: "42501" });
    await asUser("select public.record_invite_notification($1)", [invite], ids.owner);
    await asUser("select public.record_invite_notification($1)", [invite], ids.owner);
    const inviteNotices = await asUser("select title,body,recipient_user_id,action_link from notifications where related_entity_id=$1", [invite], ids.owner);
    assert.deepEqual(inviteNotices, [{ title: "User invitation created", body: "Review the invitation status in Access control.",
      recipient_user_id: ids.owner, action_link: "/settings/access" }]);
    assert.deepEqual(await asUser("select id from notifications where related_entity_id=$1", [invite], ids.viewer), []);
    await fixture.db.exec("set constraints all immediate");
  } finally {
    await fixture.db.close();
  }
});
