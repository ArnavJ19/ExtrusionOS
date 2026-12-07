import assert from "node:assert/strict";
import test from "node:test";
import { createNov7Fixture, nids as i } from "../scripts/lib/nov-batch7-fixture.mjs";

test("the authority matrix governs write-offs from rule setup through the monthly report", async () => {
  const f = await createNov7Fixture();
  try {
    await f.start();
    const sql = async (fn, command, payload, actor) => (await f.asUser(`select public.${fn}($1,$2) result`, [command, payload], actor))[0].result;
    const authority = (command, payload = {}, actor = i.owner) => sql("fs_authority", command, payload, actor);
    const receivable = (command, payload, actor = i.accounts) => sql("receivable_followup_command", command, payload, actor);
    const invoice = f.nextId();
    const number = "OMX/26-27/7301";
    await f.seed(`insert into invoices(id,company_id,customer_id,order_id,invoice_number,invoice_date,due_date,status,
      subtotal,tax_total,grand_total,amount_paid,place_of_supply_state_code,supplier_state_code,igst_amount)
      values($1,$2,$3,$4,$5,private.business_today()-20,private.business_today()-5,'generated',500,0,500,0,'07','07',0)`,
    [invoice, i.company, i.customer, i.order, number]);

    const rule = { transaction_type: "write_off", min_amount: 0, max_amount: null, approver_roles: ["accounts", "admin"],
      second_approver_from: 40, second_approver_roles: ["owner"], reason: "Write-off policy FY27" };
    assert.ok((await authority("overview")).enforced_types.includes("write_off"));
    await assert.rejects(() => authority("save_rule", { ...rule, approver_roles: ["sales_manager"] }), /access to this workflow/);
    await assert.rejects(() => authority("save_rule", rule, i.admin), error => error.code === "42501");
    const { id: ruleId } = await authority("save_rule", rule);
    const propose = (id, actor) => receivable("write_off.propose", { id, invoice_id: invoice, amount: 60,
      reason_category: "rounding", reason: "Reviewed customer remittance difference." }, actor);
    const decide = (id, actor, decision = "approve") => receivable("write_off.decide", {
      id, decision, note: "Reviewed the remittance difference and supporting statement." }, actor);
    const proposal = f.nextId();
    await propose(proposal);
    await assert.rejects(() => decide(proposal, i.accounts), /You proposed this write-off/);
    await assert.rejects(() => decide(proposal, i.owner), /does not approve this amount/);
    const held = await decide(proposal, i.admin);
    assert.equal(held.exceptions.find(row => row.id === proposal).status, "proposed");
    assert.equal(Number(held.collectible.written_off), 0);
    await assert.rejects(() => decide(proposal, i.admin), /second, different person/);
    const approved = await decide(proposal, i.owner);
    assert.equal(approved.exceptions.find(row => row.id === proposal).status, "approved");
    assert.equal(Number(approved.collectible.written_off), 60);
    const report = (await authority("report")).approvals.filter(row => row.source_id === proposal);
    assert.deepEqual(report.map(row => [row.step, row.reference, row.completes]).sort(), [[1, number, false], [2, number, true]]);

    const stale = f.nextId();
    await propose(stale);
    await decide(stale, i.admin);
    await authority("retire_rule", { id: ruleId, reason: "Reconsider the approval bands" });
    await assert.rejects(() => decide(stale, i.owner), /rule changed after the first approval/);
    assert.equal((await decide(stale, i.owner, "reject")).exceptions.find(row => row.id === stale).status, "rejected");

    const own = f.nextId();
    const opened = await propose(own, i.owner);
    assert.equal(opened.exceptions.find(row => row.id === own).can_decide, false);
    await assert.rejects(() => decide(own, i.owner), /You proposed this write-off/);
  } finally {
    await f.rollback();
    await f.close();
  }
});
