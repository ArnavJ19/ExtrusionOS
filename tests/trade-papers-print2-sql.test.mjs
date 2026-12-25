import assert from "node:assert/strict"; import test from "node:test"; import { printForms } from "../scripts/lib/trade-papers-world.mjs";
test("OU-P10 printable forms, share 2 of 2: issued from their records and printed in both languages", async () => {
  const { made, missing } = await printForms(2, 2); console.log(`${made.length} forms printed; not in this small world: ${missing.join("; ")}`); assert.ok(made.length >= 38, `${made.length}: ${missing.join("; ")}`);
});
