import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { chromium } from '@playwright/test';
import * as businessWorkflows from '../lib/navigation/business-workflows.ts';

const source = fs.readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function readConfig(directory, realpathSync = fs.realpathSync) {
  const dependencies = {
    'node:fs': { realpathSync },
    'node:path': path,
    './lib/navigation/business-workflows': businessWorkflows,
  };
  const exports = {};
  new Function('require', 'exports', '__dirname', compiled)(name => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw Error(`Unexpected config dependency ${name}`);
  }, exports, directory);
  return exports.default;
}

test('Turbopack includes the repository only when the worktree uses its dependency directory', () => {
  const repository = path.resolve('synthetic-checkout');
  const worktree = path.join(repository, '.worktrees', 'development');
  const shared = path.join(repository, 'node_modules');
  const worktreeModules = path.join(worktree, 'node_modules');
  assert.equal(readConfig(repository, value => value).turbopack.root, repository);
  assert.equal(readConfig(worktree, value => value).turbopack.root, worktree);
  assert.equal(readConfig(worktree, value => value === worktreeModules ? shared : value).turbopack.root, repository);
});

test('scanner documents allow consented camera capture and deny microphone capture', async () => {
  const rules = await readConfig(process.cwd()).headers();
  const dispatch = '/dispatches/00000000-0000-4000-8000-000000000001';
  const origin = 'https://camera-policy.invalid';
  const executablePath = process.env.CHROME_PATH ?? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(fs.existsSync);
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const page = await context.newPage();
    await page.route(`${origin}/**`, route => {
      const pathname = new URL(route.request().url()).pathname;
      const pattern = pathname === dispatch + '/load' ? '/dispatches/:id/load' : pathname;
      const headers = Object.fromEntries(rules.filter(rule => rule.source === '/(.*)' || rule.source === pattern)
        .flatMap(rule => rule.headers.map(header => [header.key, header.value])));
      return route.fulfill({ headers, contentType: 'text/html', body: '<!doctype html><title>Camera policy test</title>' });
    });
    for (const route of ['/scan', '/mobile/scan', dispatch + '/load']) {
      const response = await page.goto(origin + route);
      assert.equal(response.headers()['permissions-policy'], 'camera=(self), microphone=(), geolocation=()');
      const capture = constraints => page.evaluate(async options => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(options);
          const count = stream.getTracks().length;
          stream.getTracks().forEach(track => track.stop());
          return count;
        } catch (error) { return error.name; }
      }, constraints);
      assert.equal(await capture({ video: true }), 1);
      assert.equal(await capture({ audio: true }), 'NotAllowedError');
    }
  } finally { await browser.close(); }
});
