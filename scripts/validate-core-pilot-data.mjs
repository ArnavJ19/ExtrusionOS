import { readFileSync, statSync } from "node:fs";
import { validateCorePilotData } from "./lib/core-pilot-data.mjs";

const [path, ...unexpected] = process.argv.slice(2);
if (!path || unexpected.length) {
  console.error("Usage: node scripts/validate-core-pilot-data.mjs <opening-data.json>");
  process.exitCode = 1;
} else {
  try {
    const input = statSync(path);
    if (!input.isFile() || input.size > 8 * 1024 * 1024) throw new Error("Use a JSON file of at most 8 MB");
    const data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    const { issues, counts } = validateCorePilotData(data);
    if (issues.length) {
      issues.forEach(({ path, message }) => console.error(`${path || "document"}: ${message}`));
      console.error(`Opening data rejected with ${issues.length} validation issues`);
      process.exitCode = 1;
    } else {
      console.log(`Opening data checks passed for ${Object.keys(counts).length} record groups`);
      Object.entries(counts).forEach(([group, count]) => console.log(`${group}: ${count}`));
    }
  } catch {
    console.error("Opening data could not be read as JSON. Provide a readable file of at most 8 MB.");
    process.exitCode = 1;
  }
}
