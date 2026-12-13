// First-load JavaScript budget for the routes staff open most often.
//
// AUD-006: the previous version sliced the client reference manifest as text and
// broke whenever Next.js changed its formatting. The manifest is now evaluated in
// an isolated VM context (it only assigns globalThis.__RSC_MANIFEST), so any
// valid JavaScript formatting works. Failures name the route and the file that
// was missing instead of throwing a bare JSON error.
//
// Polyfills are emitted with `nomodule` and are only downloaded by browsers without ES
// module support, so they are reported separately and kept out of the budget total. This
// matches Next.js's own "First Load JS" figure.
//
// Usage: node scripts/check-first-load-budget.mjs [--json] [route ...]
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import vm from "node:vm";

const dist = resolve(process.env.NEXT_DIST_DIR || ".next");
const budgetKiB = Number(process.env.FIRST_LOAD_BUDGET_KIB || 400);
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const requested = args.filter(arg => !arg.startsWith("--"));
const routes = requested.length ? requested : ["orders", "orders/database", "scan", "ai/factory-assistant", "report-builder", "systems-configurator/new"];

function fail(message) {
  console.error(`First-load budget check could not run: ${message}`);
  process.exit(2);
}

if (!existsSync(resolve(dist, "build-manifest.json"))) fail(`${dist}/build-manifest.json is missing. Run \`npm run build\` first.`);
const common = JSON.parse(readFileSync(resolve(dist, "build-manifest.json"), "utf8"));

/** Evaluates a page_client-reference-manifest.js file and returns the entry for one page key. */
export function readClientReferenceManifest(source, pageKey) {
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { timeout: 2000, filename: "page_client-reference-manifest.js" });
  const manifests = sandbox.__RSC_MANIFEST ?? {};
  return manifests[pageKey] ?? Object.values(manifests)[0] ?? null;
}

function clientChunks(manifest) {
  const modules = manifest?.clientModules ?? {};
  const chunks = Object.values(modules).flatMap(entry => entry?.chunks ?? []);
  // Next.js also lists per-entry JS for the route; include it when present.
  for (const files of Object.values(manifest?.entryJSFiles ?? {})) chunks.push(...files);
  return chunks;
}

const sizes = new Map();
const results = [];
function staticJs(chunks) {
  return chunks.map(chunk => decodeURIComponent(String(chunk).replace(/^\/?_next\//, "").split("?")[0]))
    .filter(name => name.startsWith("static/") && name.endsWith(".js") && !name.includes("\\") && !name.split("/").includes(".."));
}
function gzipSize(name) {
  const path = resolve(dist, name);
  if (!existsSync(path)) fail(`the build references ${name}, which it did not emit`);
  if (!sizes.has(name)) sizes.set(name, gzipSync(readFileSync(path)).length);
  return sizes.get(name);
}
const polyfillKiB = Number((staticJs(common.polyfillFiles ?? []).reduce((total, name) => total + gzipSize(name), 0) / 1024).toFixed(1));
for (const route of routes) {
  const pageKey = `/(dashboard)/${route}/page`;
  const file = resolve(dist, `server/app/(dashboard)/${route}/page_client-reference-manifest.js`);
  if (!existsSync(file)) fail(`no client reference manifest for /${route} at ${file}`);
  let manifest;
  try {
    manifest = readClientReferenceManifest(readFileSync(file, "utf8"), pageKey);
  } catch (error) {
    fail(`the client reference manifest for /${route} did not evaluate: ${error.message}`);
  }
  if (!manifest) fail(`the client reference manifest for /${route} has no entries`);
  const files = new Set(staticJs([...(common.rootMainFiles ?? []), ...clientChunks(manifest)]));
  if (!files.size) fail(`no client JavaScript found for /${route}`);
  let bytes = 0;
  for (const name of files) bytes += gzipSize(name);
  results.push({ route: `/${route}`, gzip_kib: Number((bytes / 1024).toFixed(1)), files: files.size, within_budget: bytes <= budgetKiB * 1024 });
}

if (asJson) console.log(JSON.stringify({ budget_kib: budgetKiB, legacy_polyfills_kib: polyfillKiB, results }, null, 2));
else console.log(`Legacy-browser polyfills (nomodule, not in totals): ${polyfillKiB.toFixed(1)} KiB gzip`);
if (!asJson) for (const r of results) console.log(`${r.route} | ${r.gzip_kib.toFixed(1)} KiB gzip | ${r.files} JavaScript files | ${r.within_budget ? "pass" : "fail"}`);
if (results.some(r => !r.within_budget)) {
  console.error(`First-load JavaScript budget exceeded (${budgetKiB} KiB gzip per route).`);
  process.exitCode = 1;
}
