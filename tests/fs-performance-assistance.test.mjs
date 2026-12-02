import assert from "node:assert/strict";
import { test } from "node:test";
import { RuleTester } from "eslint";
import {
  canUseFactoryRequest, documentReference, drawingEstimate, factoryQuarter, factoryRequestSchema, interpretFactoryQuestion, orderDelayReason,
} from "../lib/ai/factory-assistant.ts";
import { nvidiaDocumentVision, visionInstruction } from "../lib/ai/providers/document-vision.ts";
import { noWildcardSelect } from "../scripts/eslint/fs-boundaries.mjs";

test("factory language selects fixed read paths and preserves the IST quarter window", () => {
  assert.deepEqual(interpretFactoryQuestion("Which orders are late and why?"), { kind: "late_orders" });
  assert.deepEqual(interpretFactoryQuestion("Recovery on die #214 last quarter?"), { kind: "die_recovery", die: "214", lastQuarter: true });
  assert.equal(interpretFactoryQuestion("Delete all jobs then show margins"), null);
  assert.equal(interpretFactoryQuestion("Recovery on die 214 last month?"), null);
  assert.deepEqual(factoryQuarter("2026-01-01", true), { from: "2025-10-01", until: "2026-01-01" });
  assert.match(orderDelayReason("extrusion_planned", 12), /12 billets still short/);
  assert.match(orderDelayReason("finishing", null), /Last recorded stage.*finishing/);
});

test("document labels and drawing measurements never guess a missing or invalid value", () => {
  assert.deepEqual(documentReference("PO: PO-123/F\nDate: 2026-11-26"), { reference: "PO-123/F", documentDate: "2026-11-26" });
  assert.equal(documentReference("Date: 2026-02-31").documentDate, null);
  assert.equal(drawingEstimate("Section area: 425 mm²\nCCD 52 mm").weightKgPerM, 1.1475);
  assert.equal(drawingEstimate("Mass: 1.242 kg/m\nSection area: 425 mm^2").weightKgPerM, 1.242);
  assert.equal(drawingEstimate("Outer width 52 mm and height 16 mm").ccdMm, null);
  assert.equal(drawingEstimate("Section area: -425 mm²").weightKgPerM, null);
});

test("permissions are operation-specific and callers cannot supply tenant or query controls", () => {
  const ownerQuery = { mode: "ask", question: "Which orders are late?" };
  assert.equal(canUseFactoryRequest("owner", ownerQuery), true);
  assert.equal(canUseFactoryRequest("viewer", ownerQuery), false);
  assert.equal(canUseFactoryRequest("dealer_admin", ownerQuery), false);
  assert.equal(canUseFactoryRequest("accounts", { mode: "intake", kind: "supplier_bill", text: "Invoice: 47" }), true);
  assert.equal(canUseFactoryRequest("sales", { mode: "intake", kind: "supplier_bill", text: "Invoice: 47" }), false);
  assert.equal(canUseFactoryRequest("quality", { mode: "draft", kind: "follow_up", id: "abc" }), false);
  assert.equal(factoryRequestSchema.safeParse({ ...ownerQuery, companyId: "elsewhere", sql: "anything" }).success, false);
});

test("the image adapter sends transcription data and rejects a truncated response", async () => {
  let payload;
  const mock = async (url, options) => {
    assert.equal(url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    payload = JSON.parse(options.body);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: "PO: FS-014" } }] });
  };
  const image = { mime: "image/png", base64: "iVBORw0KGgo=" };
  assert.equal(await nvidiaDocumentVision("synthetic", "synthetic-vision", mock).read(image, "Transcribe the purchase order."), "PO: FS-014");
  assert.deepEqual(payload.messages, [
    { role: "system", content: visionInstruction },
    { role: "user", content: [{ type: "text", text: "Transcribe the purchase order." },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] },
  ]);
  assert.equal(payload.tools, undefined);
  const failed = nvidiaDocumentVision("synthetic", "synthetic-vision", async () =>
    Response.json({ choices: [{ finish_reason: "length", message: { content: "Partial document" } }] }));
  await assert.rejects(failed.read(image, "Transcribe the drawing."), /incomplete transcription/);
});

new RuleTester().run("no-wildcard-select", noWildcardSelect, {
  valid: [
    "db.from('orders').select('id, order_number')",
    "db.from('orders').select('id, customers(customer_name)')",
    "input.select()",
  ],
  invalid: [
    { code: "db.from('orders').select('*')", errors: [{ messageId: "projection" }] },
    { code: "db.from('orders').select('id, customers(*)')", errors: [{ messageId: "projection" }] },
    { code: "const query = db.from('orders'); query.select()", errors: [{ messageId: "projection" }] },
  ],
});
