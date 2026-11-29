import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { localDatabase, postgres, sql } from "./lib/database-contracts-postgres.mjs";

const source = localDatabase();
if (sql("select count(*) from public.companies", source) !== "0") {
  throw new Error("Use a fresh migration replay with no tenants for the baseline rehearsal.");
}

const target = new URL(source);
const scratchName = `eos_baseline_${randomBytes(6).toString("hex")}`;
target.pathname = `/${scratchName}`;
const dump = url => postgres("pg_dump", ["--no-owner", "--dbname", localDatabase(url)])
  .replace(/^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=\d+\);\r?\n/gm, "");
function topLevel(expression, separator) {
  let parentheses = 0;
  let brackets = 0;
  let quoted = "";
  let start = 0;
  const parts = [];
  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    if (quoted) {
      if (char === quoted && expression[i + 1] === quoted) i++;
      else if (char === quoted) quoted = "";
      continue;
    }
    if (char === '"' || char === "'") quoted = char;
    if (char === "(") parentheses++;
    if (char === ")") parentheses--;
    if (char === "[") brackets++;
    if (char === "]") brackets--;
    if (parentheses === 0 && brackets === 0 && expression.startsWith(separator, i)) {
      parts.push(expression.slice(start, i));
      i += separator.length - 1;
      start = i + 1;
    }
  }
  return [...parts, expression.slice(start)];
}

function booleanTree(expression) {
  const value = expression.trim();
  for (const connective of [" OR ", " AND "]) {
    const terms = topLevel(value, connective);
    if (terms.length > 1) {
      return { connective, terms: terms.map(booleanTree).flatMap(part => part.connective === connective ? part.terms : [part]) };
    }
  }
  // pg_dump may retain nested groups of the same Boolean operator on the first dump.
  if (value.startsWith("(") && value.endsWith(")") && topLevel(value, ")").length === 2) {
    return booleanTree(value.slice(1, -1));
  }
  return { value };
}

function normalizePolicy(line) {
  const expression = / (?:USING|WITH CHECK) (?=\()/.exec(line);
  if (!expression) return line;
  const offset = expression.index + expression[0].length;
  const predicate = topLevel(line.slice(offset), ")")[0] + ")";
  return line.slice(0, offset) + JSON.stringify(booleanTree(predicate)) + normalizePolicy(line.slice(offset + predicate.length));
}

const normalize = value => value.replaceAll("\r\n", "\n").replace(/^\\(?:un)?restrict .+\n/gm, "")
  .replace(/^(.*\bCHECK\s+)(\(.*\))(\s*(?:NO INHERIT|NOT VALID)?[,;]?)$/gm,
    (line, before, predicate, after) => line.startsWith("CREATE POLICY") ? line : before + JSON.stringify(booleanTree(predicate)) + after)
  .replace(/^CREATE POLICY .+$/gm, normalizePolicy);
const hash = value => createHash("sha256").update(normalize(value)).digest("hex");
const baseline = dump(source);
sql(`create database ${scratchName} template template0`, source);
try {
  sql(baseline, target.href);
  const restored = dump(target.href);
  if (hash(restored) !== hash(baseline)) {
    const originalLines = normalize(baseline).split("\n");
    const restoredLines = normalize(restored).split("\n");
    const difference = originalLines.findIndex((line, i) => line !== restoredLines[i]);
    throw new Error(`The restored baseline differs at dump line ${difference + 1}.\nOriginal: ${originalLines[difference]?.slice(0, 240)}\nRestored: ${restoredLines[difference]?.slice(0, 240)}`);
  }
  const outputIndex = process.argv.indexOf("--write-baseline");
  if (outputIndex >= 0) {
    const outputPath = process.argv[outputIndex + 1];
    if (!outputPath) throw new Error("--write-baseline requires a destination path.");
    writeFileSync(outputPath, baseline, { flag: "wx" });
  }
  console.log("Squashed baseline restored and matched the full replay, including seed data and grants.");
} finally {
  sql(`drop database ${scratchName}`, source);
}
