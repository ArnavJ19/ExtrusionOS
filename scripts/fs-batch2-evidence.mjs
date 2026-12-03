import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const target = process.env.FS_BATCH2_ARTIFACT_DIR;
if (!target || !resolve(target).includes(`${join('.codex', 'visualizations')}`)) throw Error('An explicit visualization artifact directory is required');
const evidence = join(root, 'docs', 'evidence');
const manifestFile = join(target, 'original-evidence.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function images(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? images(join(dir, entry.name)) : /\.(png|jpg|jpeg|webp)$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
mkdirSync(target, { recursive: true });
if (process.argv[2] === 'snapshot') {
  if (existsSync(manifestFile)) throw Error('Refusing to replace the original evidence snapshot');
  const manifest = images(evidence).map(path => {
    const name = relative(evidence, path), backup = join(target, 'original-evidence', name);
    mkdirSync(resolve(backup, '..'), { recursive: true });
    copyFileSync(path, backup);
    return { name, sha256: hash(readFileSync(path)) };
  });
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  console.log(`Preserved ${manifest.length} original evidence images`);
} else if (process.argv[2] === 'restore') {
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  let restored = 0;
  for (const entry of manifest) {
    const original = join(target, 'original-evidence', entry.name), path = join(evidence, entry.name);
    if (hash(readFileSync(original)) !== entry.sha256) throw Error(`Invalid backup: ${entry.name}`);
    if (!existsSync(path) || hash(readFileSync(path)) !== entry.sha256) {
      if (existsSync(path)) {
        const generated = join(target, 'regenerated-evidence', entry.name);
        mkdirSync(resolve(generated, '..'), { recursive: true });
        copyFileSync(path, generated);
      }
      copyFileSync(original, path);
      restored++;
    }
    if (hash(readFileSync(path)) !== entry.sha256) throw Error(`Restore failed: ${entry.name}`);
  }
  console.log(`Verified ${manifest.length} original images; restored ${restored} regenerated images`);
} else throw Error('Use snapshot or restore');
