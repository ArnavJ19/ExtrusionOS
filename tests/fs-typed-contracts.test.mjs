// FS-41 and FS-105: the app calls only commands that exist, with the arguments they take, and reads stored snapshots
// only in the shape the database wrote.
import assert from "node:assert/strict";
import test from "node:test";
import { functionSignatures, rpcCalls, rpcProblems } from "../scripts/lib/rpc-calls.mjs";
import { matchesShape, readStoredJson } from "../lib/database/json-contracts.ts";
import { jsonContracts } from "../types/json-contracts.generated.ts";

test("every database call names a real command and sends its arguments", () => {
  const signatures = functionSignatures(), calls = rpcCalls();
  assert.ok(signatures.size > 500 && calls.length > 500, `${signatures.size} commands, ${calls.length} calls`);
  assert.deepEqual(rpcProblems(calls, signatures), []);
  // A name chosen while the app runs cannot be checked here, so these stay few.
  assert.ok(calls.filter(call => !call.name).length <= 12);
});

test("the check itself catches a wrong name, a missing and an unknown argument", () => {
  const signatures = new Map([["save", [{ required: ["p_id"], optional: ["p_note"] }]]]);
  const call = (name, args) => rpcProblems([{ file: "f", line: 1, name, args }], signatures).length;
  assert.deepEqual([call("save", ["p_id"]), call("save", ["p_id", "p_note"]), call("save", null)], [0, 0, 0]);
  assert.deepEqual([call("sav", []), call("save", []), call("save", ["p_id", "p_other"])], [1, 1, 1]);
});

test("a damaged stored snapshot is an error, never an empty document", () => {
  const line = { date: "2026-12-01", kind: "invoice", debit: 100, credit: 0, balance: 100, reference: null, extra: "kept" };
  assert.deepEqual(readStoredJson("customer_statements.lines", [line]), [line]);
  for (const bad of [null, undefined, {}, [{ ...line, debit: "100" }], [{ ...line, balance: null }], [null]]) {
    assert.throws(() => readStoredJson("customer_statements.lines", bad), /incomplete and cannot be shown/);
  }
  assert.equal(matchesShape({ items: [{ kind: "a", label: "b" }] }, { type: "object", keys: { items: { type: "array", items: { type: "object", keys: { state: "string" } } } } }), false);
  for (const [name, contract] of Object.entries(jsonContracts)) assert.ok(contract.version >= 1 && contract.meaning, name);
});
