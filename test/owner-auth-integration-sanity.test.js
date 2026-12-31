import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

test('server and owner hash generator have valid JavaScript syntax', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const generator = await readFile(new URL('../scripts/create-owner-password-hash.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', new URL('../server.js', import.meta.url).pathname]));
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', new URL('../scripts/create-owner-password-hash.js', import.meta.url).pathname]));
});

test('dashboard inline script has valid JavaScript syntax', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1, 'expected one inline dashboard script');
  assert.doesNotThrow(() => new vm.Script(scripts[0][1], { filename: 'dashboard-inline.js' }));
});

test('dashboard contains owner login and logout controls without changing preview copy', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="owner-login-form"/);
  assert.match(html, /id="owner-logout"/);
  assert.match(html, /<main class="shell hidden">/);
  assert.match(html, /<nav class="bottom hidden"/);
  assert.match(html, /Enable Automation \(Preview\)/);
});
