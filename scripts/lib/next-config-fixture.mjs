// Loads the real next.config.ts, so a test checks the settings Next.js receives and not how the file is written.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";

export async function loadNextConfig() {
  const root = resolve(import.meta.dirname, "../.."), file = join(root, "next.config.ts");
  const { outputFiles } = await build({ entryPoints: [file], bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", "__dirname", "__filename", outputFiles[0].text)(loaded, loaded.exports, createRequire(file), root, file);
  return loaded.exports.default ?? loaded.exports;
}
