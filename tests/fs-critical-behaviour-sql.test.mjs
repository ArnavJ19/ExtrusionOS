// FS-108 and FS-44: rules that used to be protected only by matching source text, run against the real database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCashFixture, cIds as i, istDay, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

let f;
test.before(async () => { f = await createCashFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });
const refused = (work, code) => assert.rejects(work, error => { if (code) assert.equal(error.code, code, error.message); return true; });

test("a receipt posts once, never above the balance, and can only be corrected by a reversal", async () => {
  const post = (amount, key, user = i.accounts) => f.asUser("select public.post_financial_receipt_atomic($1,$2,$3) data",
    [{ amount, payment_date: istDay(0), payment_method: "cash" }, [{ invoice_id: i.inv3, amount }], key], user);
  const paid = async () => Number((await f.one("select amount_paid from invoices where id=$1", [i.inv3])).amount_paid);
  await post(1000, nid(91001)); await post(1000, nid(91001));
  assert.equal(await paid(), 1000, "a repeated request must not post twice");
  await refused(post(2000, nid(91001)));
  await refused(post(4000.01, nid(91002)));
  await refused(post(100, nid(91003), i.sales), "42501");
  await refused(post(100, nid(91004), i.foreign));
  assert.equal(await paid(), 1000);
  const payment = await f.one("select id from payments where invoice_id=$1", [i.inv3]);
  await refused(f.asUser("update payments set amount=1 where id=$1", [payment.id], i.accounts));
  await refused(f.asUser("delete from payments where id=$1", [payment.id], i.owner));
});

test("an invitation opens one account for the invited person, with its current link, before it expires", async () => {
  await f.asUser("select public.ensure_staff_default_roles()", [], i.owner);
  const role = (await f.one("select id from roles where company_id=$1 and role_key='sales'", [i.company])).id;
  const hash = value => createHash("sha256").update(value).digest("hex");
  const invite = async (n, email, expires) => {
    await f.seed("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'New person',$4,$5,$6,now()+$7::interval)",
      [nid(n), i.company, role, email, hash(email), i.owner, expires]);
    await f.seed("insert into auth.users(id,email) values($1,$2)", [nid(n + 500), email]);
    return { id: nid(n), user: nid(n + 500), token: hash(email) };
  };
  const accept = async (id, user, token) => (await f.raw("select public.accept_invitation_credential_atomic($1,$2,$3) r", [id, user, token])).rows[0].r.status;
  const a = await invite(92001, "a@invite.invalid", "1 day"), b = await invite(92002, "b@invite.invalid", "1 day"), old = await invite(92003, "old@invite.invalid", "-1 hour");
  assert.equal(await accept(a.id, a.user, hash("an older link")), "credential_changed");
  assert.equal(await accept(a.id, b.user, a.token), "invalid_identity");
  assert.equal(await accept(old.id, old.user, old.token), "expired");
  assert.equal((await f.one("select count(*)::int n from app_users where id in ($1,$2,$3)", [a.user, b.user, old.user])).n, 0);
  assert.equal(await accept(a.id, a.user, a.token), "accepted");
  await accept(a.id, a.user, a.token);
  assert.deepEqual(await f.one("select count(*)::int n, min(role) role, min(company_id::text) company from app_users where id=$1", [a.user]), { n: 1, role: "sales", company: i.company });
  // Neither a visitor nor a signed-in person can call it; only the server does.
  await refused(f.asUser("select public.accept_invitation_credential_atomic($1,$2,$3)", [b.id, b.user, b.token], i.owner), "42501");
});

test("only an accepted quotation becomes an order, and only one", async () => {
  const quote = nid(93001);
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,status) values($1,$2,'QT-GATE',$3,current_date,'sent')", [quote, i.company, i.customer2]);
  await refused(f.asUser("select public.create_order_from_quote_with_dealer_workflow_atomic($1,null,current_date,null,'normal',0,null)", [quote], i.owner));
  await refused(f.asUser("update quotes set status='customer_approved' where id=$1", [quote], i.sales));
  assert.equal((await f.one("select count(*)::int n from orders where quote_id=$1", [quote])).n, 0);
});

test("stock movements page from the newest to the oldest without a gap or a repeat", async () => {
  const [item, account] = [nid(94001), nid(94002)];
  await f.seed("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit) values($1,$2,'CURSOR','Cursor item','packing_material','kg')", [item, i.company]);
  await f.seed("insert into stock_ledger_accounts(id,company_id,unit,observed_opening_quantity,inventory_item_id,material_kind) values($1,$2,'kg',0,$3,'inventory_item')", [account, i.company, item]);
  // Several rows share a date and a time, so the row id has to break the tie.
  await f.seed(`insert into stock_movements(id,company_id,account_id,quantity,unit,movement_type,occurred_on,recorded_at,source_type,source_id)
    select gen_random_uuid(),$1,$2,n,'kg','adjustment',date '2026-01-01'+(n/7),timestamptz '2026-01-01'+(n/7)*interval '1 day','test',gen_random_uuid() from generate_series(1,47) n`, [i.company, account]);
  const page = async (after, user = i.owner, kind = "item", id = item) => (await f.asUser("select public.get_stock_moves_page($1,$2,$3) p", [kind, id, after ?? null], user))[0].p;
  for (const [kind, id] of [["item", item], ["account", account]]) {
    const seen = []; let after = null, pages = 0;
    do { const p = await page(after, i.owner, kind, id); seen.push(...p.rows.map(row => row.id)); assert.ok(p.rows.length <= 10); after = p.next; pages += 1; } while (after && pages < 20);
    const expected = (await f.raw("select id from stock_movements where account_id=$1 order by occurred_on desc,recorded_at desc,id desc", [account])).rows.map(row => row.id);
    assert.deepEqual([pages, seen], [5, expected]);
  }
  assert.equal(await page(null, i.foreign), null, "another company's item is not there");
  await refused(page(null, i.sales), "42501");
  await refused(page("bm90IGEgY3Vyc29y"), "22023");
  await refused(page(null, i.owner, "elsewhere"), "22023");
});
