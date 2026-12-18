// Phase 18 (§53): renders the canonical KPI dictionary (lib/kpi/dictionary.ts) as docs/final-development/17_KPI_DICTIONARY.md.
// tests/phase18-kpi-unit.test.mjs requires the committed document to equal this output.
//   node --experimental-strip-types scripts/kpi/dictionary-doc.mjs --write
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DEPARTMENTS = { sales: "Sales", foundry: "Foundry", production: "Production", quality: "Quality", maintenance: "Maintenance", inventory: "Inventory", finance: "Finance", logistics: "Logistics" };
const ENGINES = {
  kpi_values: "private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace)",
  p18: "private.p18_kpi_values (public.kpi_command)",
  workspace: "public.get_kpi_workspace",
  record: "Computed per record on its page",
};
const cell = (value) => String(value).replaceAll("|", "\\|").replace(/\s+/g, " ").trim();

export function renderKpiDictionaryMarkdown(entries) {
  const lines = [
    "# 17 — KPI dictionary", "",
    "Generated from `lib/kpi/dictionary.ts` by `scripts/kpi/dictionary-doc.mjs`. Do not edit by hand.", "",
    "Each KPI is defined once. Where it is computed is its engine; a figure measured on less of its population than its",
    "minimum coverage is reported as not reliable, never as a number. Money figures are shown to owner, admin and accounts only.", "",
  ];
  for (const [department, title] of Object.entries(DEPARTMENTS)) {
    const rows = entries.filter((e) => e.department === department);
    if (!rows.length) continue;
    lines.push(`## ${title}`, "");
    for (const e of rows) {
      lines.push(`### ${e.label} (\`${e.key}\`)`, "",
        "| Field | Value |", "| --- | --- |",
        `| Definition | ${cell(e.definition)} |`,
        `| Formula | ${cell(e.formula)} |`,
        `| Unit | ${cell(e.unit)} (${e.better === "neutral" ? "no better direction" : `${e.better} is better`}) |`,
        `| Source records | ${cell(e.sources.join(", "))} |`,
        `| Inclusion | ${cell(e.inclusion)} |`,
        `| Exclusion | ${cell(e.exclusion)} |`,
        `| Time basis | ${cell(e.timeBasis)} |`,
        `| Business owner | ${cell(e.owner)} |`,
        `| Required evidence | ${cell(e.evidence)} |`,
        `| Missing data | ${cell(e.missingData)}${e.minCoverage ? ` (minimum coverage ${e.minCoverage} %)` : ""} |`,
        `| Calculation version | ${cell(e.version)} |`,
        `| Department | ${title}${e.financial ? " (money: owner, admin, accounts)" : ""} |`,
        `| Computed by | ${cell(ENGINES[e.engine])} |`,
        `| Drill-down | \`${e.href}\` |`, "");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { KPI_DICTIONARY } = await import("../../lib/kpi/dictionary.ts");
  const doc = renderKpiDictionaryMarkdown(KPI_DICTIONARY);
  if (process.argv.includes("--write")) writeFileSync(new URL("../../docs/final-development/17_KPI_DICTIONARY.md", import.meta.url), doc, "utf8");
  else process.stdout.write(doc);
}
