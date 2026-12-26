import assert from "node:assert/strict"; import fs from "node:fs"; import path from "node:path"; import test from "node:test";
import { loadNextConfig } from "../scripts/lib/next-config-fixture.mjs";

// A PDF made on the server reads its fonts from public/fonts/pdf. A deployed function has only the files that next.config.ts
// names for its route, so a route that is left out works on a computer and fails after deployment.
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => x.isDirectory() ? files(`${dir}/${x.name}`) : /\.tsx?$/.test(x.name) ? [`${dir}/${x.name}`] : []);
const resolve = (from, spec) => { const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(from), spec) : null; return base && [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((x) => fs.existsSync(x) && fs.statSync(x).isFile()); };
const seen = new Map();
/** Does this module load the font files, itself or through what it imports (type-only imports aside)? */
function loadsFonts(file, trail = new Set()) {
  if (seen.has(file)) return seen.get(file); if (file === "lib/pdf/font-loader-node.ts") return true; if (trail.has(file)) return false; trail.add(file);
  const text = fs.readFileSync(file, "utf8"), specs = [...text.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;"']*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm)].map((m) => m[1] ?? m[2]);
  const found = specs.some((s) => { const f = resolve(file, s); return f ? loadsFonts(f, trail) : false; }); if (found) seen.set(file, true); return found;
}
const routeOf = (file) => "/" + file.replace(/^app\//, "").split("/").slice(0, -1).filter((x) => !/^\(.*\)$/.test(x)).join("/");
const matches = (pattern, route) => pattern.endsWith("/**/*") ? route.startsWith(pattern.slice(0, -4)) || route === pattern.slice(0, -5) : pattern === route;

test("every API route that prints a PDF is deployed together with the PDF fonts", async () => {
  const { outputFileTracingIncludes } = await loadNextConfig();
  const patterns = Object.entries(outputFileTracingIncludes).filter(([, included]) => included.some((x) => x.includes("public/fonts/pdf"))).map(([route]) => route); assert.ok(patterns.length >= 7);
  const routes = files("app/api").filter((f) => f.endsWith("/route.ts") && loadsFonts(f)).map(routeOf); assert.ok(routes.length > 15, `${routes.length} PDF routes found`); assert.ok(routes.includes("/api/ims/papers/[id]"));
  assert.deepEqual(routes.filter((r) => !patterns.some((p) => matches(p, r))), []);
});
