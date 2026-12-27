// Screens rendered from their own source: what a person sees when records load, when there are none, when the database
// fails, and when their role has no access. Replaces tests that only looked for words in the page files.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { calls, elements, given, has, html, loadServerModules, person, queries, redirected } from "../scripts/lib/server-module-fixture.mjs";

let m;
before(async () => {
  m = await loadServerModules({
    home: "app/(dashboard)/mobile/page.tsx", jobs: "app/(dashboard)/mobile/jobs/page.tsx", dispatch: "app/(dashboard)/mobile/dispatch/page.tsx",
    quality: "app/(dashboard)/mobile/quality/page.tsx", tasks: "app/(dashboard)/mobile/tasks/page.tsx",
    billets: "app/(dashboard)/foundry/billets/page.tsx", billet: "app/(dashboard)/foundry/billets/[id]/page.tsx", billetEdit: "app/(dashboard)/foundry/billets/[id]/edit/page.tsx",
    column: "components/status-board/status-column.tsx", production: "app/(dashboard)/production/page.tsx", quotes: "app/(dashboard)/quotes/page.tsx", orders: "app/(dashboard)/orders/page.tsx", dispatches: "app/(dashboard)/dispatches/page.tsx", inventory: "app/(dashboard)/inventory/page.tsx",
    analytics: "app/(dashboard)/analytics/page.tsx", dealerBoard: "components/modules/dealer-orders-overview-board.tsx",
  });
});
const open = async (name, search = {}) => html(m, await m[name].default({ searchParams: Promise.resolve(search), params: Promise.resolve({ id: "b1" }) }));

const queues = {
  jobs: { table: "production_jobs", closed: ["status", "in", "(completed,cancelled)"], row: { id: "j1", job_number: "PJ-101", status: "in_progress", planned_quantity_kg: 900, actual_quantity_kg: 640, scrap_records: [{ weight_kg: 12 }, { weight_kg: 8 }] }, shows: ["PJ-101", "640.000 kg", "20.000 kg"], empty: "No active production jobs" },
  dispatch: { table: "dispatches", closed: ["delivery_status", "in", "(delivered,returned)"], row: { id: "d1", dispatch_number: "DSP-7", delivery_status: "pending", number_of_bundles: 4, total_weight_kg: 812.5 }, shows: ["DSP-7", "812.500 kg"], empty: "No active dispatches" },
  quality: { table: "quality_inspections", row: { id: "q1", batch_number: "B-9", status: "pending", quantity_checked_kg: 75, surface_finish_ok: false }, shows: ["B-9", "75.000 kg", "Surface review required"] },
  tasks: { table: "tasks", row: { id: "t1", title: "Call the transporter", status: "open", priority: "high" }, shows: ["Call the transporter"] },
};
for (const [name, queue] of Object.entries(queues)) {
  test(`mobile ${name}: shows open records of this company, ten to a page`, async () => {
    given({ rows: { [queue.table]: Object.assign([queue.row], { count: 25 }) } });
    const page = await open(name, { page: "2" });
    for (const text of queue.shows) assert.ok(page.includes(text), `${name} shows ${text}`);
    const [query] = queries(queue.table);
    assert.ok(has(query, "eq", "company_id", person("owner").companyId)); assert.ok(has(query, "range", 10, 19), "second page of ten");
    if (queue.closed) assert.ok(has(query, "not", ...queue.closed), "finished work is left out");
    assert.match(page, new RegExp(`/mobile/${name}\\?page=3`));
  });
  test(`mobile ${name}: a database failure never looks like an empty queue`, async () => {
    given(); const empty = await open(name);
    given({ errors: { [queue.table]: "connection lost" } }); const failed = await open(name);
    assert.match(failed, /could not (be )?load|could not be loaded/i); assert.doesNotMatch(empty, /could not/i);
    if (queue.empty) { assert.ok(empty.includes(queue.empty)); assert.ok(!failed.includes(queue.empty)); }
  });
  test(`mobile ${name}: "Both" shows Hindi with English underneath`, async () => {
    given({ rows: { [queue.table]: [queue.row] } }); const english = await open(name);
    given({ rows: { [queue.table]: [queue.row] }, prefs: { lang: "hi", bilingual: false } }); const hindi = await open(name);
    given({ rows: { [queue.table]: [queue.row] }, prefs: { lang: "hi", bilingual: true } }); const both = await open(name);
    const title = english.match(/<h1[^>]*>(.*?)<\/h1>/)[1].replace(/<[^>]+>/g, "");
    assert.match(hindi, /<h1[^>]*>.*[\u0900-\u097F].*<\/h1>/); assert.ok(!hindi.includes(title)); assert.ok(both.includes(title), "English title is shown too");
    assert.match(both.match(/<h1[^>]*>(.*?)<\/h1>/)[1], /[\u0900-\u097F]/);
  });
}
test("mobile screens turn away a role without access before reading anything", async () => {
  for (const name of ["jobs", "dispatch", "quality"]) {
    given({ session: person("accounts") });
    assert.equal(await redirected(() => open(name)), "/dashboard?denied=1"); assert.equal(queries(queues[name].table).length, 0);
  }
});
test("mobile home counts open jobs and inspections and says when a count failed", async () => {
  given({ rows: { production_jobs: Object.assign([], { count: 7 }), quality_inspections: Object.assign([], { count: 3 }) } });
  const page = await open("home"); assert.match(page, />7</); assert.match(page, />3</);
  assert.ok(has(queries("production_jobs")[0], "not", "status", "in", "(completed,cancelled)"));
  given({ errors: { production_jobs: "down" } }); await assert.rejects(open("home"), /Could not load mobile factory queues/);
});

test("billets are read-only: no edit control, and an edit link opens the record", async () => {
  given({ rows: { foundry_billets: [{ id: "b1", status: "available", production_job_id: null }] } });
  const named = (tree, text) => elements(tree, node => typeof node.type === "function" && text in node.props);
  const list = await m.billets.default({}); assert.deepEqual(named(list, "canUpdate").map(node => node.props.canUpdate), [false]);
  const detail = await m.billet.default({ params: Promise.resolve({ id: "b1" }) }); assert.deepEqual(named(detail, "canEdit").map(node => node.props.canEdit), [false]);
  assert.equal(await redirected(() => m.billetEdit.default({ params: Promise.resolve({ id: "b1" }) })), "/foundry/billets/b1");
});

test("status boards: groups, limits and links", async () => {
  const rows = Array.from({ length: 8 }, (_, n) => ({ id: `r${n}`, order_number: `DO-${n}`, href: `/dealer-orders/r${n}`, dealer: "Sample dealer", source: "portal", priority: "normal", created_at: `2026-12-0${n + 1}`, status: n < 6 ? "submitted" : "approved" }));
  const closed = await html(m, m.createElement(m.dealerBoard.DealerOrdersOverviewBoard, { statuses: ["submitted", "approved"], records: rows, counts: { submitted: 6, approved: 2 } }));
  assert.equal(closed.match(/aria-expanded="false"/g).length, 2); assert.ok(!closed.includes("DO-"), "nothing is listed until a group is opened");
  const column = props => html(m, m.createElement(m.column.StatusColumn, { status: "submitted", emptyText: "None", defaultExpanded: true, ...props }));
  assert.match(await column({ count: 6, viewMoreHref: "/dealer-orders/database?status=submitted", children: "card" }), /href="\/dealer-orders\/database\?status=submitted"/);
  assert.doesNotMatch(await column({ count: 2, children: "card" }), /href=/); assert.match(await column({ count: 0 }), /None/);
});

const overviews = { production: "production_jobs", quotes: "quotes_authorized", orders: "orders_authorized", dispatches: "dispatches", inventory: "inventory_items" };
test("each module overview has one shell with its own dashboard, and no second set of charts", async () => {
  for (const name of Object.keys(overviews)) {
    given(); const page = await m[name].default({ searchParams: Promise.resolve({}), params: Promise.resolve({}) });
    const shells = elements(page, node => node.props.moduleKey && "hideMetricsAndCharts" in node.props);
    assert.equal(shells.length, 1, name); assert.equal(shells[0].props.hideMetricsAndCharts, true, name); assert.ok(elements(shells[0].props.children, node => typeof node.type === "function").length > 0, `${name} shows its dashboard`);
  }
});
test("the production overview stops on a failed read, uses local business days and links to small loads and finishing", async () => {
  given({ errors: { finishing_jobs: "connection lost" } }); await assert.rejects(m.production.default({}), /Could not load the production overview: connection lost/);
  given(); const page = await m.production.default({}); const links = elements(page, node => node.props.href).map(node => node.props.href);
  for (const href of ["/production/consolidation", "/production/finishing"]) assert.ok(links.includes(href), href);
  const month = queries("production_jobs").find(query => query.chain.some(step => step[0] === "gte" && step[1] === "completed_at")).chain.find(step => step[0] === "gte")[2];
  assert.equal(new Date(new Date(month).getTime() + 5.5 * 3600_000).toISOString().slice(8, 19), "01T00:00:00", "the month starts at midnight in India");
});
test("analytics shows no figures when the database answer is missing or malformed, and reads only the one summary", async () => {
  for (const answer of [null, { version: "unknown" }, () => ({ data: null, error: { message: "timeout" } })]) {
    given({ rpc: { get_advanced_analytics_snapshot: answer } }); const page = await html(m, await m.analytics.default());
    assert.match(page, /Analytics is unavailable/); assert.doesNotMatch(page, /₹/); assert.equal(calls("query").length, 0); assert.equal(calls("rpc").length, 1);
  }
  given({ session: person("production") }); assert.equal(await redirected(() => m.analytics.default()), "/dashboard");
});
