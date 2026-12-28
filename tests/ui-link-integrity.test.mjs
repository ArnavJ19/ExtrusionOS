import assert from "node:assert/strict";
import test from "node:test";
import { ESLint, Linter } from "eslint";
import fsBoundaries from "../scripts/eslint/fs-boundaries.mjs";

const config = [{ plugins: { fs: fsBoundaries }, languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } }, rules: { "fs/page-links": "error" } }];
const problems = (code) => new Linter().verify(code, config).map((found) => found.messageId ?? found.message);

test("a file download uses a plain anchor, so opening a page does not fetch it", () => {
  assert.deepEqual(problems('const a = <Link href="/api/pdf/quote/1">PDF</Link>;'), ["download"]);
  assert.deepEqual(problems("const a = <Link href={`/api/pdf/quote/${id}`}>PDF</Link>;"), ["download"]);
  assert.deepEqual(problems("const a = <a href={`/api/pdf/quote/${id}`}>PDF</a>;"), []);
  assert.deepEqual(problems('const a = <Link href="/quotes">Quotes</Link>;'), []);
});

test("a workflow register is linked by its own page, not by the record-only task redirect", () => {
  assert.deepEqual(problems('const a = <Link href="/tasks/execution/downtime">Downtime</Link>;'), ["register"]);
  assert.deepEqual(problems('const a = <Link href="/tasks/execution/new">New</Link>;'), []);
  assert.deepEqual(problems("const a = <Link href={`/tasks/execution/downtime/${id}`}>One</Link>;"), []);
});

test("the rule is switched on for pages and components", async () => {
  const lint = new ESLint();
  for (const file of ["app/(dashboard)/orders/page.tsx", "components/modules/orders/partial-progress.tsx"]) {
    assert.deepEqual((await lint.calculateConfigForFile(file)).rules["fs/page-links"], [2]);
  }
});
