import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateTechnicalAttachment } from "../lib/validations/uploads.ts";

const workflow = readFileSync("components/modules/dispatch-delivery-workflow.tsx", "utf8");
const action = readFileSync("lib/actions/dispatches.ts", "utf8");

test("dispatch users can capture private POD evidence from the delivery workflow", () => {
  assert.match(workflow, /capture="environment"/);
  assert.match(workflow, /useTechnicalDocumentAttachment/);
  assert.match(workflow, /entityType: "dispatch".*documentType: "proof_of_delivery"/);
  assert.match(workflow, /getSignedFileUrl\("documents", proofUrl\.trim\(\)\)/);
});

test("server rejects cross-company or cross-dispatch storage paths", () => {
  assert.match(action, /expectedProofPrefix/);
  assert.match(action, /Proof of delivery must be the private file stored for this company and dispatch/);
});

test("POD accepts a photo or PDF and checks its size and declared file type", () => {
  assert.deepEqual(validateTechnicalAttachment({ name: "Signed.PDF", size: 120 }, true),
    { mimeType: "application/pdf", error: null });
  assert.match(validateTechnicalAttachment({ name: "drawing.dxf", size: 130 }, true).error, /must be one of/i);
  assert.match(validateTechnicalAttachment({ name: "receipt.jpg", size: 150, type: "image/png" }, true).error, /does not match/i);
  assert.match(validateTechnicalAttachment({ name: "receipt.pdf", size: 10 * 1024 * 1024 + 1 }, true).error, /10 MB/i);
});
