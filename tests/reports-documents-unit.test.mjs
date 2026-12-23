import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as catalogue from "../lib/documents/catalogue/index.ts";
import { parseCatalogue } from "../lib/documents/parse.ts";
import { commandSchemas, readListParams } from "../lib/documents/commands.ts";
import { bindingsFor, compareSpecs, freeKey } from "../lib/documents/designer.ts";
import { changedEntries, draftKey, fromInput, startingDraft, toInput } from "../lib/documents/edit.ts";
import { documentCsv, documentWorkbook } from "../lib/documents/export.ts";
import { centreNav } from "../lib/documents/presentation.ts";
import { PDFDocument, decodePDFRawStream } from "pdf-lib";
import { nodeFontLoader } from "../lib/pdf/font-loader-node.ts";
import { renderDocuments } from "../lib/documents/pdf.ts";
import { sampleContent } from "../lib/documents/sample.ts";
import { fieldValue, formatValue, indexEntries, tableRows } from "../lib/documents/values.ts";

const sources = JSON.parse(readFileSync(new URL("../lib/documents/source-columns.json", import.meta.url), "utf8"));
const types = catalogue.buildCatalogue(sources), byCode = new Map(types.map(t => [t.code, t]));
const spec = { v: 1, size: "A4", signers: ["Operator"], blocks: [
  { t: "fields", k: "ref", title: "Reference", fields: [{ k: "job", label: "Job", type: "text", src: "job.job_number", req: true }, { k: "at", label: "Read at", type: "datetime", req: true }, { k: "kg", label: "Weight", type: "num", unit: "kg" }] },
  { t: "table", k: "run", title: "Run", cols: [], extra: [{ k: "push", label: "Push", type: "int", req: true }], blank: 3 }] };

test("the catalogue holds 301 mandatory, 90 additional and 83 analytical documents with unique codes", () => {
  assert.equal(types.length, 474); assert.equal(byCode.size, 474);
  assert.deepEqual([catalogue.MANDATORY_TEXT, catalogue.ADDITIONAL_TEXT, catalogue.ANALYSIS_TEXT].map(texts => texts.flatMap(text => parseCatalogue(text, sources)).length), [301, 90, 83]);
});

test("an empty value is never shown as zero, and a hidden amount says so", () => {
  for (const type of ["num", "int", "money", "date", "text", "yn"]) assert.equal(formatValue(type, null), "", type);
  assert.equal(formatValue("num", 0), "0"); assert.equal(formatValue("money", 1234567.5), "12,34,567.50"); assert.equal(formatValue("text", "in_progress"), "In progress");
  assert.deepEqual(fieldValue("ref", { k: "x", label: "X", type: "money", src: "quote.total" }, { values: {}, rows: {}, hidden: ["quote.total"] }, new Map()), { value: null, hidden: true });
});

test("only changed values are sent, clearing one is a change, and times are saved in Indian time", () => {
  const before = startingDraft(spec, [{ b: "ref", r: "", f: "kg", v: 12.5 }]), key = draftKey("ref", "", "kg");
  assert.equal(before[key], "12.5"); assert.deepEqual(changedEntries(spec, before, { ...before }), []);
  assert.deepEqual(changedEntries(spec, before, { ...before, [key]: "" }), [{ b: "ref", r: "", f: "kg", v: null }]);
  assert.deepEqual(changedEntries(spec, before, { ...before, [draftKey("run", "n1", "push")]: "4" }), [{ b: "run", r: "n1", f: "push", v: "4" }]);
  assert.equal(fromInput("datetime", "2026-12-23T10:15"), "2026-12-23T10:15:00+05:30"); assert.equal(toInput("datetime", "2026-12-23T04:45:00Z"), "2026-12-23T10:15");
});

test("lines typed by hand keep their number order", () => {
  const rows = tableRows(spec.blocks[1], { values: {}, rows: {}, hidden: [] }, ["n10", "n2", "n1"].map(r => ({ b: "run", r, f: "push", v: r })));
  assert.deepEqual(rows.map(r => r.key), ["n1", "n2", "n10"]);
});

test("a spreadsheet cannot run a formula typed into a document", () => {
  const entries = [{ b: "run", r: "n1", f: "push", v: "=HYPERLINK(1)" }], content = { values: { "job.job_number": "@SUM(A1)" }, rows: {}, hidden: [] };
  const csv = documentCsv([["Document", "EXT-02-2026-000001"]], spec, content, entries);
  assert.doesNotMatch(csv, /(^|,|\n)"?[=@]/); assert.match(csv, /HYPERLINK/);
  const book = documentWorkbook("Job card", [["Document", "EXT-02-2026-000001"]], spec, content, entries); assert.equal(String.fromCharCode(book[0], book[1]), "PK");
});

test("test data for a template preview is complete and never blank", () => {
  for (const code of ["EXT-02", "FND-11", "QLT-24", "PKG-09"]) { const t = byCode.get(code), { content, entries } = sampleContent(t.spec), at = indexEntries(entries); for (const b of t.spec.blocks) if (b.t === "fields") for (const x of b.fields.filter(x => x.req)) assert.ok(fieldValue(b.k, x, content, at).value !== null, `${code} ${x.label}`); }
});

test("every document prints: filled with test data it has a page, and a blank one too", { timeout: 170000 }, async () => {
  const blank = { company: { name: "Synthetic Extrusion", lines: [], logo: null }, template: { revision: 1, approvedAt: null }, instance: null, signed: [], scanUrl: null, language: "both", copies: [], generatedAt: new Date("2026-01-01T00:00:00Z") };
  const sheet = (t, body) => ({ ...blank, type: { code: t.code, title: t.title, titleHi: t.titleHi, department: t.department, route: t.route, safety: t.safety }, spec: t.spec, ...body });
  for (const body of [t => sampleContent(t.spec), () => ({ content: { values: {}, rows: {}, hidden: [] }, entries: [] })]) {
    const pdf = await PDFDocument.load(await renderDocuments(types.map(t => sheet(t, body(t))), nodeFontLoader));
    assert.ok(pdf.getPageCount() >= types.length);
  }
});

test("signatures are never alone on a page, however many lines the form has", async () => {
  const base = types.find(t => t.code === "EXT-10"), table = base.spec.blocks.find(b => b.t === "table"); let longest = 0;
  for (let n = 6; n <= 20; n += 1) {
    const rows = { [table.k]: Array.from({ length: n }, (_, i) => ({ _key: `r${i}`, ...Object.fromEntries(table.cols.map(c => [c.c, ["num", "int"].includes(c.type) ? i + 1 : `Item ${i + 1}`])) })) };
    const pdf = await PDFDocument.load(await renderDocuments([{ company: { name: "Synthetic Extrusion", lines: [], logo: null }, template: { revision: 1, approvedAt: null }, instance: null, signed: [], scanUrl: null, language: "both", copies: [], generatedAt: new Date("2026-01-01T00:00:00Z"), type: { ...base }, spec: base.spec, content: { values: {}, rows, hidden: [] }, entries: [] }], nodeFontLoader));
    const last = pdf.getPages().at(-1).node.normalizedEntries().Contents.asArray().map(ref => pdf.context.lookup(ref)).filter(x => x.contents).map(x => Buffer.from(decodePDFRawStream(x).decode()).toString("latin1")).join("\n");
    // Section headings are the only thing drawn in this grey.
    assert.match(last, /0\.93 0\.935 0\.945 rg/, `${n} lines`); longest = Math.max(longest, pdf.getPageCount());
  }
  assert.ok(longest > 1);
});

test("the designer offers approved sources only and says what changed", () => {
  const offered = bindingsFor("job", null); assert.ok(offered.some(b => b.src === "job.job_number")); assert.ok(offered.every(b => !/password|token|secret|bank/i.test(b.src)));
  assert.equal(freeKey("Weight", ["weight"]), "weight_2"); assert.deepEqual(compareSpecs(spec, structuredClone(spec)), []);
  const next = structuredClone(spec); next.blocks[0].fields.pop(); assert.equal(compareSpecs(spec, next).length, 1);
});

test("the registers in docs/reports-documents match the code", () => {
  const run = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", "scripts/build-document-docs.mjs", "--check"], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("requests are checked before they reach the database", () => {
  assert.equal(commandSchemas.save.safeParse({ id: "x", row_version: 1, entries: [] }).success, false);
  const list = readListParams({ q: ["a", "b"], department: "EXT", page: "2", junk: "1" }); assert.equal(list.department, "EXT"); assert.equal("junk" in list, false);
  assert.ok(readListParams({ page: "-5", sort: "drop table" }));
});

test("menus follow the role", () => {
  const links = role => centreNav(role).flatMap(g => g.links.map(l => l.href));
  assert.ok(links("owner").includes("/documents/audit")); assert.ok(!links("viewer").includes("/documents/audit")); assert.ok(links("viewer").includes("/documents/library"));
});
