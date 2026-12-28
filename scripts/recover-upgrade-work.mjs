// Mechanical three-way recovery of the existing upgrade checkout. Dry-run unless --apply.
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = 'C:/Users/arnav/OneDrive/Desktop/ExtrusionOS';
const source = join(root, '.worktrees/eos-calc');
const target = join(root, '.worktrees/codex-v1');
const backup = 'C:/Users/arnav/.codex/visualizations/2026/10/22/01a16507-8c06-76f0-bd13-0c1d613c46a6/upgrade-recovery';
const base = '8b4a63d';
const gitExecutable = process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
const git = (cwd, args, optional = false) => {
  const r = spawnSync(gitExecutable, args, { cwd, encoding: null, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0 && !optional) throw new Error(r.error?.message ?? r.stderr?.toString());
  return r.status === 0 ? r.stdout : null;
};
const textPaths = (cwd, args) => git(cwd, args).toString().split('\0').filter(Boolean);
const candidates = new Map();
const exclude = /^(?:\.codebase-memory\/|node_modules\/|\.next\/|tsconfig\.tsbuildinfo$|next-env\.d\.ts$|scripts\/\.q\.mjs$)/;
for (const path of new Set([
  ...textPaths(source, ['diff', '--name-only', '-z', base]),
  ...textPaths(source, ['ls-files', '--others', '--exclude-standard', '-z'])
])) {
  if (!exclude.test(path) && existsSync(join(source, path))) candidates.set(path, { cwd: source, path });
}
// The root's later replay fixes supersede the older source checkout's historical migrations.
for (const [path] of candidates) if (path.startsWith('supabase/migrations/') && path < 'supabase/migrations/20261022200000') candidates.delete(path);
const migrationChanges = git(root, ['diff', '--name-status', '-z', '--find-renames', base, '--', 'supabase/migrations', 'supabase/migration-archive']).toString().split('\0').filter(Boolean);
const removals = [];
for (let index = 0; index < migrationChanges.length;) {
  const status = migrationChanges[index++], oldPath = migrationChanges[index++];
  if (status.startsWith('R')) {
    const path = migrationChanges[index++];
    candidates.set(path, { cwd: root, path, basePath: oldPath }); removals.push(oldPath);
  } else if (status === 'D') removals.push(oldPath);
  else candidates.set(oldPath, { cwd: root, path: oldPath });
}
for (const path of textPaths(root, ['diff', '--name-only', '-z', base, '--', 'scripts', 'tests/migration-chain-replay.test.mjs', 'docs/archive/2026/reports/MIGRATION_CHAIN_REPLAY_2026-10-22.md'])) {
  if (existsSync(join(root, path))) candidates.set(path, { cwd: root, path });
}
const temp = mkdtempSync(join(tmpdir(), 'eos-recover-'));
const changes = [], conflicts = [];
const normalize = value => value && !value.includes(0) ? Buffer.from(value.toString().replace(/\r\n/g, '\n')) : value;
for (const [path, item] of candidates) {
  const incoming = normalize(readFileSync(join(item.cwd, item.path)));
  const original = normalize(git(item.cwd, ['show', `${base}:${item.basePath ?? path}`], true));
  const previous = existsSync(join(target, path)) ? normalize(readFileSync(join(target, path))) : null;
  if (previous?.equals(incoming)) continue;
  let result = incoming;
  if (previous && original && !previous.equals(original) && !incoming.equals(original)) {
    if (incoming.includes(0) || previous.includes(0)) { conflicts.push(path); continue; }
    const files = ['local', 'base', 'incoming'].map(name => join(temp, name));
    [previous, original, incoming].forEach((content, i) => writeFileSync(files[i], content));
    const merged = spawnSync(gitExecutable, ['merge-file', '-p', ...files], { encoding: null, maxBuffer: 20 * 1024 * 1024 });
    if (merged.status !== 0) { conflicts.push(path); continue; }
    result = merged.stdout;
  } else if (previous && !original) { conflicts.push(path); continue; }
  else if (previous && original && incoming.equals(original)) continue;
  changes.push({ path, previous, result });
}
for (const path of removals) {
  if (!existsSync(join(target, path))) continue;
  const previous = normalize(readFileSync(join(target, path)));
  const original = normalize(git(root, ['show', `${base}:${path}`], true));
  if (!original || !previous.equals(original)) conflicts.push(path);
}
console.log(JSON.stringify({ files: changes.length, migrationRemovals: removals.length, conflicts }, null, 2));
if (process.argv.includes('--apply')) {
  if (conflicts.length) throw new Error('Resolve recovery conflicts before applying');
  mkdirSync(backup, { recursive: true });
  for (const change of changes) {
    if (change.previous) { mkdirSync(dirname(join(backup, change.path)), { recursive: true }); writeFileSync(join(backup, change.path), change.previous); }
    mkdirSync(dirname(join(target, change.path)), { recursive: true }); writeFileSync(join(target, change.path), change.result);
  }
  for (const path of removals) {
    const full = join(target, path);
    if (existsSync(full)) { mkdirSync(dirname(join(backup, path)), { recursive: true }); writeFileSync(join(backup, path), readFileSync(full)); unlinkSync(full); }
  }
  writeFileSync(join(backup, 'manifest.json'), JSON.stringify({ base, source, target, files: changes.map(c => c.path), migrationRemovals: removals }, null, 2));
  console.log('Recovered into codex/v1; previous files preserved in ' + backup);
}
