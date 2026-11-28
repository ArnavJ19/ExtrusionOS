import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { COMMS_READS, EVENT_TYPES, MESSAGE_TYPES, commsCommands, describeSchedule, exportQueryFromView, inQuietHours, nextReportRun, urgencyFromSeverity, waPhone } from "../lib/comms/commands.ts";
import { buildXlsx, columnName, excelSerial, unzipStored, XLSX_MIME } from "../lib/exports/xlsx.ts";
import { decryptPayload, encryptPayload, generateVapidKeys, sendPush, vapidConfig, vapidHeader } from "../lib/communications/web-push.ts";
import { parseWebhook, sendTemplate, templateBody, templateText, verifyChallenge, verifySignature, whatsAppConfig } from "../lib/communications/whatsapp-cloud.ts";
import { runDelivery } from "../lib/communications/delivery.ts";
import { hasRouteAccess, isProtectedPath } from "../lib/auth/route-permissions.ts";

// Events and communication (FS-13, FS-36, FS-48, FS-78, FS-86, FS-127): the pure rules, the Excel writer, Web Push
// encryption and VAPID signing, the WhatsApp Cloud API client and webhook, the delivery runner with fake providers,
// and parity between the screens' command list and the database gateway. Expected values worked out by hand.
const migration = readFileSync("supabase/migrations/20261129100000_fs_events_communication.sql", "utf8");
const gateway = migration.slice(migration.indexOf("create or replace function public.fs_comms("), migration.indexOf("revoke all on function public.fs_comms(text, jsonb)"));

test("parity: every screen command exists in public.fs_comms, and the role groups match", () => {
  for (const command of Object.keys(commsCommands)) assert.ok(gateway.includes(`'${command}'`), `${command} is handled by the gateway`);
  const writes = Object.keys(commsCommands).filter(c => !COMMS_READS.includes(c));
  assert.deepEqual(writes.sort(), ["ack", "consent_set", "delivery_retry", "escalation_set", "prefs_save", "push_subscribe", "push_unsubscribe", "rule_set", "schedule_save", "schedule_toggle", "subscriber_set", "type_set", "wa_type_set"]);
  assert.match(gateway, /'events_overview', 'events_list', 'event_get'\) then select \* into c from private\.ap_ctx\(v_console\)/);
  assert.match(gateway, /'delivery_retry', 'subscriber_set', 'review', 'type_set', 'rules_get', 'rule_set', 'escalation_set', 'wa_type_set'\) then select \* into c from private\.ap_ctx\(v_admin\)/);
  for (const type of Object.keys(EVENT_TYPES)) assert.ok(migration.includes(`('${type}',`), `${type} is in the event catalogue`);
  for (const type of Object.keys(MESSAGE_TYPES)) assert.ok(migration.includes(`('${type}', 'exos_${type}'`), `${type} has a seeded template`);
});

test("routes: the new screens are protected and role-scoped like the gateway", () => {
  assert.ok(isProtectedPath("/events"));
  assert.ok(hasRouteAccess("/events", "factory_manager")); assert.ok(!hasRouteAccess("/events", "production_manager"));
  assert.ok(hasRouteAccess("/notifications/review", "admin")); assert.ok(!hasRouteAccess("/notifications/review", "factory_manager"));
  assert.ok(hasRouteAccess("/notifications/preferences", "production")); assert.ok(!hasRouteAccess("/notifications/preferences", "dealer_admin"));
  assert.ok(hasRouteAccess("/communications/business", "accounts")); assert.ok(!hasRouteAccess("/communications/business", "dispatch"));
  assert.ok(hasRouteAccess("/reports/scheduled/new", "viewer")); assert.ok(!hasRouteAccess("/reports/scheduled", "dealer_staff"));
  assert.ok(!hasRouteAccess("/reports", "viewer"), "the older reports page keeps its own rule");
});

test("rules: urgency from severity, Indian WhatsApp numbers, quiet hours across midnight", () => {
  assert.deepEqual(["critical", "warning", "info", "success"].map(urgencyFromSeverity), ["act_now", "today", "fyi", "fyi"]);
  assert.equal(waPhone("98123 45678"), "919812345678");
  assert.equal(waPhone("098123-45678"), "919812345678");
  assert.equal(waPhone("+91 98123 45678"), "919812345678");
  assert.equal(waPhone("12345"), null);
  assert.equal(waPhone("5123456789"), null, "Indian mobiles start 6-9");
  assert.equal(waPhone("447911123456"), "447911123456");
  assert.equal(inQuietHours(22, 7, 23), true); assert.equal(inQuietHours(22, 7, 6), true); assert.equal(inQuietHours(22, 7, 7), false); assert.equal(inQuietHours(22, 7, 12), false);
  assert.equal(inQuietHours(13, 15, 14), true); assert.equal(inQuietHours(null, null, 3), false);
});

test("schedules: next send on the IST calendar for daily, weekly and monthly; described in words", () => {
  // Saturday 28 Nov 2026, 10:00 IST = 04:30 UTC.
  const at = new Date("2026-11-28T04:30:00Z");
  assert.equal(nextReportRun("daily", 9, null, null, at).toISOString(), "2026-11-29T03:30:00.000Z", "09:00 has passed today, so tomorrow");
  assert.equal(nextReportRun("daily", 11, null, null, at).toISOString(), "2026-11-28T05:30:00.000Z");
  assert.equal(nextReportRun("weekly", 9, 1, null, at).toISOString(), "2026-11-30T03:30:00.000Z", "Monday 30 Nov");
  assert.equal(nextReportRun("monthly", 8, null, 1, at).toISOString(), "2026-12-01T02:30:00.000Z");
  assert.equal(nextReportRun("daily", 0, null, null, new Date("2026-11-28T18:29:00Z")).toISOString(), "2026-11-28T18:30:00.000Z", "midnight IST is 18:30 UTC");
  assert.equal(describeSchedule({ frequency: "weekly", send_hour: 9, weekday: 1 }), "Every Monday at 09:00");
  assert.equal(describeSchedule({ frequency: "monthly", send_hour: 18, monthday: 5 }), "On day 5 of every month at 18:00");
  const sql = migration.slice(migration.indexOf("create or replace function private.fs_report_next"), migration.indexOf("create or replace function private.fs_staff_roles"));
  assert.match(sql, /extract\(isodow from d \+ i\) = p_weekday/, "the database uses ISO weekdays 1-7 like the screen");
});

test("views: a list page's URL becomes the export query, dropping anything the database would refuse", () => {
  const q = exportQueryFromView("search=Sharma&status=sent&secondary=true&dateFrom=2026-11-01&dateTo=2026-11-30&sort=due_date&direction=desc&customer_id=bd000000-0000-4000-8000-000000000031&evil=1&profile_id=nope&page=3");
  assert.deepEqual(q, { search: "Sharma", filters: { status: "sent", secondary: "true", customer_id: "bd000000-0000-4000-8000-000000000031" }, sort: "due_date", direction: "desc", date_from: "2026-11-01", date_to: "2026-11-30" });
  assert.deepEqual(exportQueryFromView(""), { search: "", filters: {}, sort: "", direction: "asc", date_from: "", date_to: "" });
  assert.equal(exportQueryFromView("sort=due_date;drop&dateFrom=yesterday").sort, "due_datedrop");
  assert.equal(exportQueryFromView("dateFrom=yesterday").date_from, "");
});

test("Excel: a real workbook with typed cells, Indian formats, IST dates, escaping and a frozen filterable header", () => {
  assert.equal(columnName(0), "A"); assert.equal(columnName(25), "Z"); assert.equal(columnName(26), "AA"); assert.equal(columnName(701), "ZZ"); assert.equal(columnName(702), "AAA");
  assert.equal(excelSerial(new Date("2026-11-28T00:00:00+05:30"), false), 46354, "28 Nov 2026 is Excel day 46354");
  assert.equal(excelSerial(new Date("2026-11-27T20:00:00Z"), false), 46354, "01:30 IST on the 28th is still the 28th in Excel");
  const file = buildXlsx([{ name: "Invoices: Nov/26?", title: "Open invoices · 28 Nov 2026", columns: [{ header: "Invoice", kind: "text" }, { header: "Amount", kind: "currency" }, { header: "Net kg", kind: "weight" },
    { header: "Bundles", kind: "number" }, { header: "Due", kind: "date" }, { header: "Issued", kind: "datetime" }],
    rows: [["OMX/26-27/001 <A&B>", "35400.5", 570.25, 3, "2026-11-28", "2026-11-27T10:00:00Z"], ["Second \u0007bell", null, "", "x", "not a date", null]] }]);
  assert.equal(XLSX_MIME, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.deepEqual([...file.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], "a ZIP package");
  const parts = unzipStored(file);
  assert.deepEqual(Object.keys(parts).sort(), ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]);
  assert.match(parts["xl/workbook.xml"], /<sheet name="Invoices  Nov 26" sheetId="1"/, "sheet names lose characters Excel refuses");
  const sheet = parts["xl/worksheets/sheet1.xml"];
  assert.match(sheet, /<pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(sheet, /<autoFilter ref="A3:F5"\/>/);
  assert.match(sheet, /<c r="A4" t="inlineStr"><is><t xml:space="preserve">OMX\/26-27\/001 &lt;A&amp;B&gt;<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B4" s="2"><v>35400.5<\/v><\/c>/, "a numeric string becomes a number in INR format");
  assert.match(sheet, /<c r="C4" s="3"><v>570.25<\/v><\/c>/);
  assert.match(sheet, /<c r="D4" s="6"><v>3<\/v><\/c>/);
  assert.match(sheet, /<c r="E4" s="4"><v>46354<\/v><\/c>/);
  assert.match(sheet, /<c r="F4" s="5"><v>46353\.6458333/, "10:00 UTC is 15:30 IST on the 27th");
  assert.match(sheet, /<c r="A5" t="inlineStr"><is><t xml:space="preserve">Second bell<\/t>/, "control characters removed");
  assert.match(sheet, /<c r="D5" t="inlineStr"><is><t xml:space="preserve">x<\/t>/, "a non-number stays text rather than being lost");
  assert.ok(!/<c r="B5"/.test(sheet), "empty cells are left out");
  assert.match(parts["xl/styles.xml"], /formatCode="#,##0.00"/); assert.match(parts["xl/styles.xml"], /formatCode="dd\\-mmm\\-yyyy"/);
  assert.match(parts["xl/workbook.xml"], /_xlnm\._FilterDatabase" localSheetId="0" hidden="1">'Invoices  Nov 26'!\$A\$3:\$F\$5</);
  const two = unzipStored(buildXlsx([{ name: "Same", columns: [], rows: [] }, { name: "same", columns: [{ header: "A", kind: "text" }], rows: [] }]));
  assert.match(two["xl/workbook.xml"], /<sheet name="Same" sheetId="1"[^>]*\/><sheet name="same 2"/);
  assert.throws(() => buildXlsx([]), /at least one sheet/);
});

test("Web Push: aes128gcm encryption round-trips with the browser's keys, and the VAPID token verifies", () => {
  const browser = createECDH("prime256v1"); browser.generateKeys();
  const auth = Buffer.from("0123456789abcdef").toString("base64url");
  const subscription = { p256dh: browser.getPublicKey().toString("base64url"), auth };
  const message = new TextEncoder().encode(JSON.stringify({ title: "Press 1 stopped", body: "Main cylinder seal", url: "/maintenance" }));
  const body = encryptPayload(subscription, message);
  assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096, "record size"); assert.equal(body[20], 65, "sender key length");
  assert.equal(new TextDecoder().decode(decryptPayload(body, browser, auth)), new TextDecoder().decode(message));
  const tampered = Uint8Array.from(body); tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptPayload(tampered, browser, auth), "a changed byte fails authentication");
  assert.throws(() => encryptPayload({ p256dh: "AAAA", auth }, message), /Invalid push subscription keys/);

  const keys = { ...generateVapidKeys(), subject: "mailto:owner@omalco.example" };
  assert.ok(vapidConfig({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: keys.subject }));
  assert.equal(vapidConfig({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "owner" }), null, "the subject must be mailto: or https:");
  const now = Date.UTC(2026, 10, 28, 4, 30);
  const header = vapidHeader("https://fcm.googleapis.com/fcm/send/abc", keys, now);
  const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, keys.publicKey);
  const [h, c, s] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(c, "base64url")), { aud: "https://fcm.googleapis.com", exp: now / 1000 + 43200, sub: "mailto:owner@omalco.example" });
  const raw = Buffer.from(keys.publicKey, "base64url");
  const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")), "ES256 signature verifies with the public key");
});

test("Web Push: send posts the encrypted body with VAPID headers; 404/410 mean the device is gone", async () => {
  const browser = createECDH("prime256v1"); browser.generateKeys();
  const sub = { endpoint: "https://push.example.test/abc", p256dh: browser.getPublicKey().toString("base64url"), auth: Buffer.from("fedcba9876543210").toString("base64url") };
  const keys = { ...generateVapidKeys(), subject: "mailto:owner@omalco.example" };
  let seen;
  const ok = await sendPush(sub, { title: "Die D-9 cracked", body: "Stop the press", url: "/dies", tag: "n1" }, keys, { urgency: "high", fetcher: async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); } });
  assert.deepEqual(ok, { ok: true, status: 201, gone: false, error: undefined });
  assert.equal(seen.init.headers["content-encoding"], "aes128gcm"); assert.equal(seen.init.headers.urgency, "high"); assert.match(seen.init.headers.authorization, /^vapid t=/);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(decryptPayload(new Uint8Array(seen.init.body), browser, sub.auth))), { title: "Die D-9 cracked", body: "Stop the press", url: "/dies", tag: "n1" });
  const gone = await sendPush(sub, { title: "x", body: null, url: null }, keys, { fetcher: async () => new Response(null, { status: 410 }) });
  assert.deepEqual([gone.ok, gone.gone], [false, true]);
  const http = await sendPush({ ...sub, endpoint: "http://evil.example/x" }, { title: "x", body: null, url: null }, keys, { fetcher: async () => { throw new Error("must not be called"); } });
  assert.equal(http.ok, false); assert.match(http.error, /https/);
});

test("WhatsApp: config, template body with buttons, send results, signature and challenge checks", async () => {
  assert.equal(whatsAppConfig({ WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "abc" }), null);
  assert.deepEqual(whatsAppConfig({ WHATSAPP_ACCESS_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "1234567890" }), { token: "tok", phoneNumberId: "1234567890", base: "https://graph.facebook.com/v21.0" });
  assert.equal(whatsAppConfig({ WHATSAPP_ACCESS_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "1234567890", WHATSAPP_API_BASE: "http://example.com" }), null, "only https or a local mock");
  assert.equal(templateText("Line one\nLine two\t\tend      x"), "Line one · Line two · end   x");
  assert.equal(templateText(""), "-");
  const body = templateBody({ to: "919812345678", template: { name: "exos_approval_request", language: "en" }, params: ["Ravi", "Quotation QT-1 (INR 90,000.00) needs approval", "Asha"], buttons: ["apv:t:approve", "apv:t:reject"] });
  assert.deepEqual(body.template.components, [
    { type: "body", parameters: [{ type: "text", text: "Ravi" }, { type: "text", text: "Quotation QT-1 (INR 90,000.00) needs approval" }, { type: "text", text: "Asha" }] },
    { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "apv:t:approve" }] },
    { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "apv:t:reject" }] }]);
  const config = { token: "tok", phoneNumberId: "1234567890", base: "https://graph.example.test" };
  let call;
  const sent = await sendTemplate(config, { to: "919812345678", template: { name: "exos_staff_alert", language: "en" }, params: ["a"] }, async (url, init) => { call = { url, init }; return Response.json({ messages: [{ id: "wamid.X" }] }); });
  assert.deepEqual(sent, { ok: true, id: "wamid.X" });
  assert.equal(call.url, "https://graph.example.test/1234567890/messages"); assert.equal(call.init.headers.authorization, "Bearer tok");
  const bad = await sendTemplate(config, { to: "9", template: { name: "x", language: "en" }, params: [] }, async () => Response.json({ error: { code: 132001, message: "Template does not exist" } }, { status: 404 }));
  assert.deepEqual([bad.ok, bad.permanent], [false, true]); assert.match(bad.error, /132001/);
  const busy = await sendTemplate(config, { to: "9", template: { name: "x", language: "en" }, params: [] }, async () => Response.json({ error: { code: 130429, message: "Rate limit" } }, { status: 429 }));
  assert.deepEqual([busy.ok, busy.permanent], [false, false], "rate limits are retried");
  const down = await sendTemplate(config, { to: "9", template: { name: "x", language: "en" }, params: [] }, async () => { throw new Error("ECONNRESET"); });
  assert.deepEqual([down.ok, down.permanent], [false, false]);

  const secret = "a-long-meta-app-secret", raw = '{"object":"whatsapp_business_account"}';
  const sig = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  assert.equal(verifySignature(raw, sig, secret), true);
  assert.equal(verifySignature(raw + " ", sig, secret), false);
  assert.equal(verifySignature(raw, sig, undefined), false); assert.equal(verifySignature(raw, null, secret), false); assert.equal(verifySignature(raw, "sha256=abc", secret), false);
  const token = "verify-token-0123456789";
  assert.equal(verifyChallenge(new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "1158201444" }), token), "1158201444");
  assert.equal(verifyChallenge(new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1" }), token), null);
  assert.equal(verifyChallenge(new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "<script>" }), token), null);
});

test("WhatsApp webhook: statuses, text, quick-reply buttons, interactive replies and media are read; other changes ignored", () => {
  const body = { object: "whatsapp_business_account", entry: [{ changes: [
    { field: "messages", value: {
      statuses: [{ id: "wamid.1", status: "delivered", timestamp: "1764300000" }, { id: "wamid.2", status: "failed", timestamp: "1764300001", errors: [{ code: 131026, title: "Message undeliverable" }] }],
      messages: [
        { id: "wamid.in1", from: "919820000002", timestamp: "1764300100", type: "text", text: { body: "Please send the LR copy" }, context: { id: "wamid.1" } },
        { id: "wamid.in2", from: "919811111111", timestamp: "1764300200", type: "button", button: { text: "Approve", payload: "apv:abc:approve" } },
        { id: "wamid.in3", from: "919811111111", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "apv:abc:reject", title: "Reject" } } },
        { id: "wamid.in4", from: "919820000002", type: "image", image: { caption: "Damaged bundle" } },
        { id: "wamid.in5", from: "919820000002", type: "reaction" }, { from: "no id" }] } },
    { field: "account_update", value: { statuses: [{ id: "ignored" }] } }] }] };
  const { statuses, messages } = parseWebhook(body);
  assert.deepEqual(statuses, [{ provider_message_id: "wamid.1", status: "delivered", at: "2025-11-28T03:20:00.000Z", error: null },
    { provider_message_id: "wamid.2", status: "failed", at: "2025-11-28T03:20:01.000Z", error: "131026 Message undeliverable" }]);
  assert.deepEqual(messages.map(m => [m.provider_message_id, m.kind, m.body, m.button_payload, m.context_id]), [
    ["wamid.in1", "text", "Please send the LR copy", null, "wamid.1"], ["wamid.in2", "button", "Approve", "apv:abc:approve", null], ["wamid.in3", "interactive", "Reject", "apv:abc:reject", null],
    ["wamid.in4", "media", "Damaged bundle", null, null], ["wamid.in5", "other", null, null, null]]);
  assert.deepEqual(parseWebhook({ object: "page", entry: [] }), { statuses: [], messages: [] });
  assert.deepEqual(parseWebhook(null), { statuses: [], messages: [] });
});

// ------------------------------------------------------------------------------------------------ delivery runner
function fakeAdmin(claim, { reportRows = { rows: [{ invoice_number: "INV-1", grand_total: 1000 }], count: 1, truncated: false } } = {}) {
  const calls = [], uploads = [];
  return {
    calls, uploads,
    rpc: async (fn, { p_command, p_payload }) => {
      calls.push([p_command, p_payload]);
      if (p_command === "tick") return { data: { events: { done: 1 } }, error: null };
      if (p_command === "claim") return { data: claim(p_payload.channels), error: null };
      if (p_command === "report_rows") return { data: reportRows, error: null };
      return { data: { updated: true }, error: null };
    },
    storage: { from: () => ({ upload: async (path, body) => { uploads.push([path, body.length]); return { error: null }; }, createSignedUrl: async path => ({ data: { signedUrl: `https://files.example.test/${path}?token=t` }, error: null }) }) }
  };
}
const approved = { name: "exos_staff_alert", language: "en", approved: true, enabled: true };
const sheet = (module, role, rows, title) => ({ name: module, title, columns: [{ header: "Invoice", kind: "text" }], rows: rows.map(r => [r.invoice_number]) });

test("delivery: nothing is claimed when no provider is configured", async () => {
  const admin = fakeAdmin(() => { throw new Error("must not claim"); });
  const r = await runDelivery(admin, { appUrl: "https://app.example.test", sendEmail: null, sendWhatsApp: null, sendPush: null, reportSheet: sheet });
  assert.deepEqual(r.channels, []); assert.deepEqual(admin.calls.map(c => c[0]), ["tick"]);
});

test("delivery: only configured channels are claimed; each result is recorded; unapproved templates and missing numbers fail permanently", async () => {
  const emails = [], whatsapps = [];
  const admin = fakeAdmin(channels => ({
    deliveries: [
      { id: "d1", channel: "email", attempts: 1, title: "Press 1 stopped", body: "Seal leaking", link: "/maintenance", urgency: "act_now", notification_id: "n1", email: "factory@omalco.example", name: "Ravi", phone: null, template: null, push: [] },
      { id: "d2", channel: "whatsapp", attempts: 1, title: "Press 1 stopped", body: "Seal leaking", link: "/maintenance", urgency: "act_now", notification_id: "n1", email: null, name: "Ravi", phone: "919812345678", template: approved, push: [] },
      { id: "d3", channel: "whatsapp", attempts: 1, title: "x", body: null, link: null, urgency: "act_now", notification_id: "n2", email: null, name: "A", phone: "919812345679", template: { ...approved, approved: false }, push: [] }],
    whatsapp: [{ id: "o1", phone: "919820000002", message_type: "dispatch_notice", body: "Dear…", params: ["Sharma", "DC-9", "{{app_url}}/status/abc"], buttons: null, attempts: 1, template: { name: "exos_dispatch_notice", language: "en", approved: true }, enabled: true },
      { id: "o2", phone: "919820000002", message_type: "quote_sent", body: "x", params: [], buttons: null, attempts: 1, template: { name: "exos_quote_sent", language: "en", approved: false }, enabled: true }],
    reports: [], seen: channels }));
  const r = await runDelivery(admin, { appUrl: "https://app.example.test/", sendPush: null, reportSheet: sheet,
    sendEmail: async p => { emails.push(p); return { success: true, id: "re_1" }; },
    sendWhatsApp: async m => { whatsapps.push(m); return { ok: true, id: `wamid.${whatsapps.length}` }; } });
  assert.deepEqual(admin.calls.find(c => c[0] === "claim")[1].channels, ["email", "whatsapp"]);
  assert.equal(emails[0].subject, "[Act now] Press 1 stopped"); assert.match(emails[0].text, /Open in ExtrusionOS: https:\/\/app\.example\.test\/maintenance/);
  assert.deepEqual(whatsapps[0].params, ["Press 1 stopped", "Seal leaking", "https://app.example.test/maintenance"]);
  assert.deepEqual(whatsapps[1].params, ["Sharma", "DC-9", "https://app.example.test/status/abc"], "the status link gets the app's address");
  assert.equal(whatsapps.length, 2, "nothing sent with an unapproved template");
  const marks = admin.calls.filter(c => c[0].startsWith("mark_")).map(c => [c[0], c[1].id, c[1].ok, c[1].permanent ?? null]);
  assert.deepEqual(marks, [["mark_delivery", "d1", true, null], ["mark_delivery", "d2", true, false], ["mark_delivery", "d3", false, true], ["mark_outbound", "o1", true, null], ["mark_outbound", "o2", false, true]]);
  assert.equal(admin.calls.find(c => c[0] === "mark_delivery" && c[1].id === "d2")[1].phone, "919812345678", "staff WhatsApp alerts are logged with the others");
  assert.equal(admin.calls.find(c => c[0] === "mark_outbound" && c[1].id === "o1")[1].app_url, "https://app.example.test", "the log records the link as sent");
  assert.deepEqual([r.sent, r.failed], [3, 2]);
});

test("delivery: push to every device; a gone device is switched off; reports go as Excel by email or a signed link by WhatsApp; a denied recipient is skipped", async () => {
  const pushes = [], emails = [], whatsapps = [];
  const admin = fakeAdmin(() => ({
    deliveries: [{ id: "p1", channel: "push", attempts: 1, title: "Die cracked", body: null, link: "/dies", urgency: "act_now", notification_id: "n9", email: null, name: null, phone: null, template: null,
      push: [{ endpoint: "https://push.example.test/a", p256dh: "x", auth: "y" }, { endpoint: "https://push.example.test/b", p256dh: "x", auth: "y" }] }],
    whatsapp: [],
    reports: [
      { id: "r1", schedule_id: "s1", name: "Open invoices", module: "invoices", view_query: "status=sent", channel: "email", window: "2026-11-30T09", company_id: "c1", recipient_id: "u1", recipient_name: "Asha Rao", email: "asha@omalco.example", phone: null, whatsapp_opt_in: false, role: "accounts", template: null },
      { id: "r2", schedule_id: "s1", name: "Open invoices", module: "invoices", view_query: "", channel: "whatsapp", window: "2026-11-30T09", company_id: "c1", recipient_id: "u2", recipient_name: "Ravi K", email: null, phone: "919812345678", whatsapp_opt_in: true, role: "owner",
        template: { name: "exos_scheduled_report", language: "en", approved: true, enabled: true } }] }));
  let denyNext = false;
  const rpc = admin.rpc;
  admin.rpc = async (fn, args) => { if (args.p_command === "report_rows" && denyNext) return { data: { denied: true, reason: "The recipient cannot open this list with their current role" }, error: null }; return rpc(fn, args); };
  const deps = { appUrl: "https://app.example.test", reportSheet: sheet,
    sendPush: async (s, m, urgency) => { pushes.push([s.endpoint, urgency]); return s.endpoint.endsWith("/a") ? { ok: false, status: 410, gone: true } : { ok: true, status: 201, gone: false }; },
    sendEmail: async p => { emails.push(p); return { success: true }; }, sendWhatsApp: async m => { whatsapps.push(m); return { ok: true, id: "wamid.R" }; } };
  const r = await runDelivery(admin, deps);
  assert.deepEqual(pushes, [["https://push.example.test/a", "high"], ["https://push.example.test/b", "high"]]);
  assert.deepEqual(admin.calls.filter(c => c[0] === "push_gone").map(c => c[1].endpoint), ["https://push.example.test/a"]);
  assert.deepEqual(admin.calls.find(c => c[0] === "mark_delivery")[1], { id: "p1", ok: true });
  assert.deepEqual(admin.calls.find(c => c[0] === "report_rows" && c[1].run_id === "r1")[1].query.filters, { status: "sent" }, "the schedule's saved view is applied");
  assert.equal(emails[0].attachments[0].filename, "Open-invoices-2026-11-30.xlsx");
  const xlsx = unzipStored(new Uint8Array(Buffer.from(emails[0].attachments[0].content, "base64")));
  assert.match(xlsx["xl/worksheets/sheet1.xml"], /INV-1/); assert.match(xlsx["xl/worksheets/sheet1.xml"], /Open invoices · 2026-11-30 09:00 IST/);
  assert.deepEqual(whatsapps[0].params, ["Ravi", "Open invoices", "1", "https://files.example.test/c1/s1/r2.xlsx?token=t"]);
  assert.equal(admin.uploads[0][0], "c1/s1/r2.xlsx", "stored under the company folder");
  assert.deepEqual(admin.calls.filter(c => c[0] === "mark_report").map(c => [c[1].id, c[1].state]), [["r1", "sent"], ["r2", "sent"]]);
  assert.equal(r.sent, 3);

  denyNext = true;
  const admin2 = fakeAdmin(() => ({ deliveries: [], whatsapp: [], reports: [{ id: "r3", schedule_id: "s1", name: "Open invoices", module: "invoices", view_query: "", channel: "email", window: "2026-12-07T09", company_id: "c1", recipient_id: "u3", recipient_name: "Sales", email: "s@omalco.example", phone: null, whatsapp_opt_in: false, role: "sales", template: null }] }));
  const rpc2 = admin2.rpc;
  admin2.rpc = async (fn, args) => args.p_command === "report_rows" ? { data: { denied: true, reason: "The recipient cannot open this list with their current role" }, error: null } : rpc2(fn, args);
  const before = emails.length;
  const r2 = await runDelivery(admin2, deps);
  assert.equal(emails.length, before, "nothing is emailed to a recipient who may not see the list");
  assert.deepEqual(admin2.calls.find(c => c[0] === "mark_report")[1], { id: "r3", state: "skipped", error: "The recipient cannot open this list with their current role" });
  assert.equal(r2.skipped, 1);
});

test("files: routes, worker and service worker are in place; the service-role key stays on the server", () => {
  const cron = readFileSync("app/api/cron/deliver/route.ts", "utf8");
  assert.match(cron, /isAuthorizedCronRequest\(request\.headers\.get\("authorization"\), process\.env\.CRON_SECRET\)/);
  const hook = readFileSync("app/api/whatsapp/webhook/route.ts", "utf8");
  assert.ok(hook.indexOf("verifySignature") < hook.indexOf("createAdminClient()"), "nothing is touched before the signature checks out");
  const exp = readFileSync("app/api/exports/database/route.ts", "utf8");
  assert.ok(!exp.includes("createAdminClient"), "exports run as the signed-in person"); assert.match(exp, /private, no-store/);
  for (const file of ["components/modules/comms/kit.tsx", "components/modules/comms/events.tsx", "components/modules/comms/notify.tsx", "components/modules/comms/whatsapp.tsx", "components/modules/comms/reports.tsx"]) {
    const text = readFileSync(file, "utf8");
    assert.ok(text.startsWith('"use client"'), file); assert.ok(!/SERVICE_ROLE|createAdminClient|delivery-server/.test(text), `${file} has no server-only imports`);
  }
  const sw = readFileSync("public/sw.js", "utf8");
  assert.match(sw, /addEventListener\("push"/); assert.match(sw, /addEventListener\("notificationclick"/);
  assert.match(sw, /data\.url\.startsWith\("\/"\)/, "a push can only open a page of this app");
  assert.match(readFileSync("vercel.json", "utf8"), /"\/api\/cron\/deliver"/);
});
