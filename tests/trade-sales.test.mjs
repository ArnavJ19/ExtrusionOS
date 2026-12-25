import assert from "node:assert/strict"; import test from "node:test";
import { runSales } from "../lib/trade/sales.ts"; import { aiConfig, withFiles } from "../lib/trade/ai.ts";
import { MESSAGE_STATES, SALES_STEPS, messageKind } from "../lib/trade/message-text.ts";

// The worker between the list of work in the database and the AI service, with both replaced by stand-ins. No service is called.
const config = { key: "k", model: "test", baseUrl: "https://ai.invalid", ...aiConfig({ NVIDIA_API_KEY: "k", NVIDIA_BASE_URL: "https://ai.invalid", NVIDIA_MODEL: "test" }) }, LINE = { description: "Track", section: "OM-2045", quantity: "20", unit: "PIECES", length: "5", lengthUnit: "M", finish: null, colour: null, note: null };
const says = (content, status = 200) => new Response(JSON.stringify({ id: "x", usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [{ finish_reason: "stop", message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] }), { status, headers: { "content-type": "application/json" } });
const job = (more = {}) => ({ id: "j1", lease: "l1", unit_id: "u1", messages: [{ direction: "in", body: "Rate please, call 9810000001", files: ["OM-2045 | 20 | pcs"] }], existing: [], ...more });
const world = (claims, answer) => { const calls = [], prompts = []; return { calls, prompts, deps: { config, wait: async () => undefined, fetcher: async (_, init) => { prompts.push(String(init.body)); return answer(prompts.length); }, call: async (command, payload) => { calls.push([command, payload]); return command === "sales.claim" ? claims.shift() ?? [] : command === "sales.names" ? [{ section: "OM-2045", name: "Track", finish: null }] : { ok: true }; } } }; };
const of = (w, c) => w.calls.filter(x => x[0] === c).map(x => x[1]);

test("OU-AD1 a due message is read with its files and what was read is handed back under its lease, never a price", async () => {
  const w = world([[job()]], () => says({ intent: "NEW_ENQUIRY", language: "EN", items: [LINE] })), r = await runSales(w.deps); assert.deepEqual(r, { read: 1, failed: 0, errors: [] }); assert.deepEqual(of(w, "sales.claim").map(x => x.model), [true, true], "a second round makes the paper the reading led to");
  assert.match(w.prompts[0], /OM-2045 \| 20 \| pcs/); assert.doesNotMatch(w.prompts[0], /9810000001/, "phone numbers stay here"); const [x] = of(w, "sales.result"); assert.deepEqual([x.id, x.lease, x.intent, x.language, x.lines.length, x.lines[0].section, x.run.outcome], ["j1", "l1", "NEW_ENQUIRY", "EN", 1, "OM-2045", "valid"]); assert.doesNotMatch(JSON.stringify(x.lines), /rate|price|cost/i);
});
test("OU-AD2 a wrong key or an unreadable answer goes to a person at once; a busy service is tried again later", async () => {
  for (const [answer, final] of [[() => says("", 401), true], [() => says("not json"), true], [() => says({ intent: "NEW_ENQUIRY", language: "EN", items: [], price: 5 }), true], [() => says("", 503), false], [() => { throw new TypeError("network"); }, false]]) { const w = world([[job()]], answer), r = await runSales(w.deps); assert.deepEqual([r.read, r.failed], [0, 1]); const [x] = of(w, "sales.fail"); assert.equal(x.final, final, x.error); assert.doesNotMatch(x.error, /Enter the lines/); assert.equal(of(w, "sales.result").length, 0); }
});
test("OU-AD3 without a service nothing is read and the database is told so; a database that is away stops the round", async () => {
  const w = world([[]], () => says("")); await runSales({ ...w.deps, config: null }); assert.deepEqual(of(w, "sales.claim").map(x => x.model), [false]); assert.equal(w.prompts.length, 0);
  const r = await runSales({ config, call: async () => { throw Error("away"); } }); assert.deepEqual(r, { read: 0, failed: 0, errors: ["away"] });
});
test("OU-AD4 one message that breaks does not stop the others, and is reported as interrupted", async () => {
  const w = world([[job(), job({ id: "j2", lease: "l2" })]], () => says({ intent: "NEW_ENQUIRY", language: "EN", items: [LINE] })), call = w.deps.call; const r = await runSales({ ...w.deps, call: async (c, p) => { if (c === "sales.names" && p.id === "j1") throw Error("lost"); return call(c, p); } }); assert.deepEqual([r.read, r.failed, r.errors], [1, 1, ["lost"]]); assert.deepEqual(of(w, "sales.fail").map(x => [x.id, x.error, x.final ?? false]), [["j1", "The reading was interrupted.", false]]);
});
test("OU-AD5 only files that were read count as words of the customer; the service must be on https, or on this computer for the checks", () => {
  assert.deepEqual(withFiles([{ direction: "in", body: "a", files: [{ status: "read", text: "list" }, { status: "person", text: null }, { status: "refused", text: "x" }] }]).map(x => x.body), ["a", "list"]); assert.ok(aiConfig({ NVIDIA_API_KEY: "x", NVIDIA_BASE_URL: "http://127.0.0.1:9/ai" }));
  for (const bad of ["http://127.0.0.1.evil.invalid", "http://127.0.0.1:80@evil.invalid", "http://localhost.evil.invalid", "ftp://x"]) assert.equal(aiConfig({ NVIDIA_API_KEY: "x", NVIDIA_BASE_URL: bad }), null, bad); assert.ok(MESSAGE_STATES.unsure && SALES_STEPS.person && messageKind("ask") !== messageKind("reply"));
});
