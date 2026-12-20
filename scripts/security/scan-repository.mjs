#!/usr/bin/env node
// Phase 15 §47: secret scan of the tracked tree and of every commit reachable in this clone, plus an inventory of
// artifacts that should not be kept in the repository. Output is a JSON summary: kinds, paths, commits and
// fingerprints only. No credential value is ever printed or written.
//
//   node scripts/security/scan-repository.mjs [--history] [--out report.json]
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { classifyArtifact, scanText } from "./secret-patterns.mjs";

const args = process.argv.slice(2);
const withHistory = args.includes("--history");
const outIndex = args.indexOf("--out");
const out = outIndex >= 0 ? args[outIndex + 1] : null;
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|zip|gz|wasm|mp4|mov|xlsx|docx|pptx)$/i;
const SKIP = /^(?:node_modules|\.next|coverage)\//;

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 30 });
const files = git("ls-files", "-z").split("\0").filter(Boolean);

const tree = [];
const artifacts = [];
for (const path of files) {
  if (SKIP.test(path)) continue;
  let bytes = 0;
  try { bytes = statSync(path).size; } catch { continue; }
  const artifact = classifyArtifact(path, bytes);
  if (artifact) artifacts.push({ path, bytes, ...artifact });
  if (BINARY.test(path) || bytes > 2 * 1024 * 1024) continue;
  let text;
  try { text = readFileSync(path, "utf8"); } catch { continue; }
  for (const f of scanText(text)) tree.push({ path, ...f });
}

const history = [];
let commits = 0;
if (withHistory) {
  // Added lines of every commit on every ref; binary diffs are omitted by git.
  const child = spawn("git", ["log", "--all", "-p", "--no-color", "--no-ext-diff", "--format=@@COMMIT %H", "--diff-filter=AM", "-U0"], { stdio: ["ignore", "pipe", "inherit"] });
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let commit = null; let path = null;
  for await (const line of rl) {
    if (line.startsWith("@@COMMIT ")) { commit = line.slice(9, 21); commits += 1; continue; }
    if (line.startsWith("+++ b/")) { path = line.slice(6); continue; }
    if (!line.startsWith("+") || line.startsWith("+++") || !path || BINARY.test(path) || SKIP.test(path)) continue;
    for (const f of scanText(line.slice(1))) history.push({ commit, path, kind: f.kind, severity: f.severity, fingerprint: f.fingerprint });
  }
  await new Promise((resolve) => child.on("close", resolve));
}

// The same value reached in many commits is one credential: group by fingerprint.
const grouped = Object.values(history.reduce((acc, f) => {
  const key = `${f.kind}:${f.fingerprint}`;
  acc[key] ??= { kind: f.kind, severity: f.severity, fingerprint: f.fingerprint, commits: new Set(), paths: new Set() };
  acc[key].commits.add(f.commit); acc[key].paths.add(f.path);
  return acc;
}, {})).map((g) => ({ ...g, commits: g.commits.size, first_commits: [...g.commits].slice(0, 3), paths: [...g.paths].slice(0, 5) }));

const report = {
  scanned_at: new Date().toISOString(),
  tracked_files: files.length,
  commits_scanned: commits,
  tree_findings: tree,
  history_credentials: grouped,
  artifacts: Object.values(artifacts.reduce((acc, a) => {
    const top = a.path.split("/").slice(0, a.kind === "evidence_bundle" || a.kind === "audit_output" ? 2 : 3).join("/");
    const key = `${a.kind}:${top}`;
    acc[key] ??= { kind: a.kind, action: a.action, location: top, files: 0, bytes: 0 };
    acc[key].files += 1; acc[key].bytes += a.bytes;
    return acc;
  }, {})),
};
const json = JSON.stringify(report, null, 2);
if (out) writeFileSync(out, json); else console.log(json);
const severe = [...tree, ...grouped].filter((f) => f.severity === "critical").length;
console.error(`Scanned ${files.length} tracked files${withHistory ? ` and ${commits} commits` : ""}: ${tree.length} tree finding(s), ${grouped.length} distinct history value(s), ${severe} critical.`);
