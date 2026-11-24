import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = join(root, 'docs/evidence/FS_BATCH_3');
const originalBackup = join(evidence, 'preserved-images');
const manifestPath = join(evidence, 'initial-state.json');
mkdirSync(evidence, { recursive: true });
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (path === evidence) return [];
    return entry.isDirectory() ? walk(path) : /\.(png|jpe?g|webp)$/i.test(entry.name) ? [path] : [];
  });
}
const [mode, ...args] = process.argv.slice(2);
const backup = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).backup_directory ?? originalBackup : originalBackup;
if (mode === 'capture') {
  if (existsSync(manifestPath)) throw Error('Initial evidence already exists; never overwrite the baseline');
  const images = walk(join(root, 'docs/evidence')).map(file => {
    const path = relative(root, file);
    const saved = join(backup, path);
    mkdirSync(resolve(saved, '..'), { recursive: true });
    copyFileSync(file, saved);
    return { path, sha256: hash(file) };
  });
  const git = command => {
    const executable = process.env.FS_GIT_EXE ?? (process.platform === 'win32' && existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git');
    const result = spawnSync(executable, command, { cwd: root, encoding: 'utf8', windowsHide: true });
    return result.stdout ?? `UNAVAILABLE: ${result.error?.code ?? result.status}; see FS_BATCH_3_PLAN.md for inspected Git state`;
  };
  writeFileSync(manifestPath, JSON.stringify({ head: git(['rev-parse', 'HEAD']).trim(), status: git(['status', '--porcelain=v1']), images }, null, 2));
  console.log(`Captured ${images.length} pre-existing evidence images and Git state`);
} else if (mode === 'relocate-backup') {
  const target = resolve(args[0] ?? '');
  const allowedRoot = resolve('C:/Users/arnav/.codex/visualizations/2026/11/17/01a1e9b8-0afe-7ec2-914c-3d5abdb96f11');
  if (resolve(backup) !== resolve(evidence, 'preserved-images') || !target.startsWith(allowedRoot + sep) || existsSync(target)) throw Error('Backup move must remain within the named task artifact directory');
  mkdirSync(resolve(target, '..'), { recursive: true });
  renameSync(backup, target);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.backup_directory = target;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log('Moved preserved images to the task artifact directory; original hashes retained');
} else if (mode === 'restore-images') {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let restored = 0;
  for (const image of manifest.images) {
    const source = join(backup, image.path), target = join(root, image.path);
    if (hash(source) !== image.sha256) throw Error(`Backup differs: ${image.path}`);
    if (!existsSync(target) || hash(target) !== image.sha256) {
      if (existsSync(target)) {
        const generated = join(resolve(backup, '..'), 'regenerated-images', image.path);
        mkdirSync(resolve(generated, '..'), { recursive: true });
        copyFileSync(target, generated);
      }
      copyFileSync(source, target); restored++;
    }
  }
  console.log(`Verified ${manifest.images.length} original evidence hashes; restored ${restored} test-generated changes`);
} else if (mode === 'run') {
  const [label, executable, ...parameters] = args;
  if (!/^[a-z0-9-]+$/.test(label ?? '')) throw Error('Invalid evidence label');
  const log = join(evidence, `${label}.log`), started = Date.now();
  writeFileSync(log, `COMMAND: ${executable} ${parameters.join(' ')}\n`);
  console.log(`${label}: running; docs/evidence/FS_BATCH_3/${label}.log`);
  let tail = '';
  const result = await new Promise(resolveRun => {
    const child = spawn(executable, parameters, { cwd: root, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const append = bytes => { const value = bytes.toString(); appendFileSync(log, value); tail = (tail + value).slice(-5000); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    child.on('error', error => { append(Buffer.from(String(error))); resolveRun({ status: null, error: error.message }); });
    child.on('close', (status, signal) => resolveRun({ status, signal }));
  });
  appendFileSync(log, `\nEXIT_CODE=${result.status}\n`);
  writeFileSync(join(evidence, `${label}.json`), JSON.stringify({ command: [executable, ...parameters], ...result, duration_ms: Date.now() - started }, null, 2));
  console.log(`${label}: exit ${result.status}`);
  console.log(tail.split(/\r?\n/).slice(-14).join('\n'));
  process.exitCode = result.status ?? 1;
} else throw Error('Expected capture, restore-images or run');
