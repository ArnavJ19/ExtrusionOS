import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const sources = ["app", "components"].flatMap((root) =>
  readdirSync(root, { recursive: true }).map(String).filter((file) => file.endsWith(".tsx"))
    .map((file) => { const full = path.join(root, file); return [full.replaceAll("\\", "/"), readFileSync(full, "utf8")]; }));

// The door and window configurator is still being developed separately, and its links are corrected there.
const configurator = /^app\/(?:\(dashboard\)\/systems-configurator|portal\/configurator)\//;

test("file downloads use a plain anchor so they are not prefetched when a page opens", () => {
  const bad = sources.filter(([file, text]) => !configurator.test(file) && /<Link\b[^>]*?\shref=(?:"|\{\s*[`"])\/api\//.test(text)).map(([file]) => file);
  assert.deepEqual(bad, []);
});

test("workflow lists are linked by their own page, not by the record-only task redirect", () => {
  const bad = sources.filter(([, text]) => /href=["`]\/tasks\/(?:operations|assurance|lifecycle|improvement|execution|commercial)\/(?!new\b)[a-z-]+["`]/.test(text)).map(([file]) => file);
  assert.deepEqual(bad, []);
});

test("shared layout rules do not name the underline utility as a class selector", () => {
  // Tailwind expands it with the hover variant and emits a rule browsers reject.
  assert.doesNotMatch(readFileSync("app/globals.css", "utf8"), /\ba\.underline\b/);
});
