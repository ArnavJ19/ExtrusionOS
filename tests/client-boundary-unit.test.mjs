import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findClientValueUses, readSources } from "../scripts/lib/client-boundary.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const client = `"use client";\nexport const day = (v: string) => v;\nexport const FORMS = { a: { title: "A" } };\nexport const box = "p-5";\nexport type Row = { id: string };\nexport function Form(props: object) { return null; }\n`;
const uses = (page, extra = {}) => findClientValueUses({ "components/form.tsx": client, "app/page.tsx": page, ...extra }).map((u) => `${u.file}:${u.line} ${u.name}`);

test("no server file calls, indexes or prints an export of a client module", () => {
  const sources = readSources(root);
  assert.ok(Object.keys(sources).length > 1000, "the scan reached the application sources");
  assert.deepEqual(findClientValueUses(sources).map((u) => `${u.file}:${u.line} uses ${u.name} from ${u.from}: ${u.code}`), [],
    "Move the shared helper or table to a module without \"use client\" and import it on both sides");
});

test("a call, a lookup, a template string and a table map are all found", () => {
  const from = `from "@/components/form";\n`;
  assert.deepEqual(uses(`import { day } ${from}export default () => <p>{day("x")}</p>;`), ["app/page.tsx:2 day"]);
  assert.deepEqual(uses(`import { FORMS as T } ${from}export default ({ k }) => <p>{T[k].title}</p>;`), ["app/page.tsx:2 T"]);
  assert.deepEqual(uses(`import { box } ${from}export default () => <p className={\`\${box} m-1\`} />;`), ["app/page.tsx:2 box"]);
  assert.deepEqual(uses(`import { FORMS } ${from}const MAP = { FORMS };\nexport default () => null;`), ["app/page.tsx:2 FORMS"]);
  assert.deepEqual(uses(`import * as form ${from}export default () => <p>{form.day("x")}</p>;`), ["app/page.tsx:2 form"]);
});

test("the fault is found through a shared module, a re-export and a server action", () => {
  assert.deepEqual(uses(`import { Part } from "@/components/part";\nexport default () => <Part />;`,
    { "components/part.tsx": `import { day } from "./form";\nexport const Part = () => <p>{day("x")}</p>;` }), ["components/part.tsx:2 day"]);
  assert.deepEqual(uses(`import { day } from "@/components";\nexport default () => day("x");`, { "components/index.ts": `export * from "./form";` }), ["app/page.tsx:2 day"]);
  assert.deepEqual(uses("export default () => null;", { "lib/save.ts": `"use server";\nimport { day } from "@/components/form";\nexport async function save() { return day("x"); }` }), ["lib/save.ts:3 day"]);
});

test("components, whole props, types, local names and client callers are left alone", () => {
  assert.deepEqual(uses(`import { Form, box, type Row } from "@/components/form";\nexport default ({ rows }: { rows: Row[] }) => <Form className={box}>{rows.map((r) => <p key={r.id} />)}</Form>;`), []);
  assert.deepEqual(uses(`import { box } from "@/components/form";\nexport default ({ all }) => <p className={box}>{all.map((box) => box.id)}</p>;`), []);
  assert.deepEqual(uses(`import { Panel } from "@/components/panel";\nexport default () => <Panel />;`,
    { "components/panel.tsx": `"use client";\nimport { day } from "./form";\nexport const Panel = () => <p>{day("x")}</p>;` }), []);
});
