import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const dist = resolve(process.env.NEXT_DIST_DIR || ".next");
const budgetKiB = 400;
const routes = ["orders", "orders/database", "scan", "ai/factory-assistant", "report-builder", "systems-configurator/new"];
const common = JSON.parse(readFileSync(resolve(dist, "build-manifest.json"), "utf8"));
const sizes = new Map();
let overBudget = false;

for (const route of routes) {
  const reference = readFileSync(resolve(dist, `server/app/(dashboard)/${route}/page_client-reference-manifest.js`), "utf8");
  const entry = `globalThis.__RSC_MANIFEST["/(dashboard)/${route}/page"]`;
  const position = reference.indexOf(entry);
  const assignment = position === -1 ? -1 : reference.indexOf("=", position + entry.length);
  if (assignment === -1) throw new Error(`Missing client references for /${route}`);
  const manifest = JSON.parse(reference.slice(assignment + 1).trim().replace(/;$/, ""));
  const files = new Set([
    ...(common.rootMainFiles ?? []), ...(common.polyfillFiles ?? []),
    ...Object.values(manifest.clientModules).flatMap(({ chunks }) => chunks ?? []),
  ].map((chunk) => decodeURIComponent(chunk.replace(/^\/?_next\//, "").split("?")[0]))
    .filter((file) => file.startsWith("static/") && file.endsWith(".js") && !file.includes("\\") && !file.split("/").includes("..")));
  if (!files.size) throw new Error(`No client assets found for /${route}`);
  let bytes = 0;
  for (const file of files) {
    if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(resolve(dist, file))).length);
    bytes += sizes.get(file);
  }
  const within = bytes <= budgetKiB * 1024;
  console.log(`/${route} | ${(bytes / 1024).toFixed(1)} KiB gzip | ${files.size} JavaScript files | ${within ? "pass" : "fail"}`);
  overBudget ||= !within;
}

if (overBudget) {
  console.error(`First-load JavaScript budget exceeded (${budgetKiB} KiB gzip per route).`);
  process.exitCode = 1;
}
