import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url); require("tsx/cjs");
const Module = require("node:module");
const sent = [];
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/communications/email") return { sendEmailWithResend: async payload => { sent.push(payload); return { success: true, provider: "resend", id: "email-id" }; } };
  return original(request, parent, isMain);
};
let route;
try { route = require("../app/api/email/send/route.ts"); } finally { Module._load = original; }

const message = { to: "customer@example.com", subject: "Statement", text: "Balance" };
const post = (headers = {}, body = message) => route.POST(new Request("https://erp.example/api/email/send", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
const saved = process.env.EMAIL_WEBHOOK_SECRET;
test.beforeEach(() => { sent.length = 0; process.env.EMAIL_WEBHOOK_SECRET = "server-secret"; });
test.after(() => { if (saved === undefined) delete process.env.EMAIL_WEBHOOK_SECRET; else process.env.EMAIL_WEBHOOK_SECRET = saved; });

test("a signed-in browser without the server secret cannot send email", async () => {
  assert.equal((await post({ cookie: "sb-access-token=staff" })).status, 401);
  assert.equal((await post({ "x-email-webhook-secret": "guess" })).status, 401);
  delete process.env.EMAIL_WEBHOOK_SECRET;
  assert.equal((await post()).status, 401);
  assert.equal((await post({ "x-email-webhook-secret": "" })).status, 401);
  assert.equal(sent.length, 0);
});

test("the server's own webhook call still sends, and still checks the message", async () => {
  const headers = { "x-email-webhook-secret": "server-secret" };
  assert.equal((await post(headers)).status, 200);
  assert.deepEqual(sent, [message]);
  assert.equal((await post(headers, { ...message, to: "not-an-address" })).status, 400);
  assert.equal(sent.length, 1);
});
