import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

export const testLayers = ["unit", "database", "browser"];
const sourceDirectories = [["tests", ".test.mjs"], ["lib/systems-configurator/__tests__", ".test.ts"]];
const relativeImport = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\(\s*)["']([^"']+)["']/g;

export function collectTestLayers(root) {
  const groups = Object.fromEntries(testLayers.map(layer => [layer, []]));
  const sources = new Map();
  function imports(file) {
    if (!sources.has(file)) {
      const text = readFileSync(file, "utf8");
      sources.set(file, [...text.matchAll(relativeImport)].map(match => match[1]));
    }
    return sources.get(file);
  }
  function findRuntimeFiles(file, seen = new Set()) {
    if (seen.has(file)) return [];
    seen.add(file);
    return imports(file).flatMap(target => {
      if (!target.startsWith(".")) return [target];
      const next = resolve(dirname(file), target);
      const location = relative(root, next).replaceAll("\\", "/");
      // Test helpers can bring in a browser or database indirectly.
      return /^(tests\/|scripts\/).+\.(mjs|js|ts)$/.test(location) && existsSync(next)
        ? findRuntimeFiles(next, seen) : [];
    });
  }
  for (const [folder, suffix] of sourceDirectories) {
    const entries = readdirSync(resolve(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
      const file = `${folder}/${entry.name}`;
      const runtime = findRuntimeFiles(resolve(root, file));
      if (/(?:^|[-.])(?:browser|e2e)(?:[-.]|$)/.test(entry.name) || runtime.some(name => /^(?:@playwright\/|playwright|puppeteer)/.test(name))) {
        groups.browser.push(file);
      } else if (/(?:^|[-.])(?:sql|postgres)(?:[-.]|$)/.test(entry.name) || runtime.some(name => name.startsWith("@electric-sql/pglite"))) {
        groups.database.push(file);
      } else {
        groups.unit.push(file);
      }
    }
  }
  return groups;
}
