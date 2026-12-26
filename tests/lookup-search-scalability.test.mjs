import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { getModuleConfig } = require("../components/modules/operations/module-config.ts");

const repoRoot = process.cwd();
const moduleConfig = readFileSync(join(repoRoot, "components/modules/operations/module-config.ts"), "utf8");
const quotesClient = readFileSync(join(repoRoot, "components/modules/quotes-client.tsx"), "utf8");
const inventoryPage = readFileSync(join(repoRoot, "app/(dashboard)/inventory/page.tsx"), "utf8");
const dealerInventoryClient = readFileSync(join(repoRoot, "components/modules/dealer-inventory-entry-client.tsx"), "utf8");

test("shared lookups search the fields staff know", () => {
  const customerLookup = getModuleConfig("orders").fields.find((field) => field.name === "customer_id").lookup;
  for (const field of ["customer_name", "company_name", "gst_number", "city", "phone"]) assert.ok(customerLookup.searchFields.includes(field));
  for (const field of ["city", "phone"]) assert.ok(customerLookup.select.split(",").map((value) => value.trim()).includes(field));
  assert.match(moduleConfig, /searchFields: \["profile_code", "profile_name", "alloy", "temper"\]/);
  assert.match(moduleConfig, /searchFields: \["die_number", "rack_location"\]/);
});

test("quotation customer, profile, and die libraries are searched instead of fully downloaded", () => {
  assert.match(quotesClient, /from\("customers"\)[\s\S]*?\.limit\(40\)/);
  assert.match(quotesClient, /from\("aluminium_profiles"\)[\s\S]*?\.limit\(40\)/);
  assert.match(quotesClient, /from\("dies"\)[\s\S]*?\.limit\(40\)/);
  assert.match(quotesClient, /function searchProfiles\(query/);
  assert.match(quotesClient, /function searchDies\(query/);
  assert.match(quotesClient, /\.in\("id", profileIds\)/);
  assert.match(quotesClient, /\.in\("id", dieIds\)/);
  assert.match(quotesClient, /disabled={!item\.profile_id}/);
});

test("dealer inventory profile entry cannot hide profiles beyond a fixed 500-row list", () => {
  assert.doesNotMatch(inventoryPage, /aluminium_profiles[\s\S]*?\.limit\(500\)/);
  assert.match(inventoryPage, /<DealerInventoryEntryClient companyId={context\.companyId}/);
  assert.match(dealerInventoryClient, /profileSummaries\(supabase, companyId\)/);
  assert.match(dealerInventoryClient, /\.or\(`profile_code\.ilike/);
  assert.match(dealerInventoryClient, /\.limit\(30\)/);
  assert.match(dealerInventoryClient, /onSearchChange={setProfileSearch}/);
});
