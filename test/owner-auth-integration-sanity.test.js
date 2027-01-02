import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

test('server and owner hash generator have valid JavaScript syntax', async () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', new URL('../server.js', import.meta.url).pathname]));
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', new URL('../scripts/create-owner-password-hash.js', import.meta.url).pathname]));
});

test('external dashboard script has valid JavaScript syntax', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<script src="app.js" defer></script>'));
  assert.equal((html.match(/<script/g) || []).length, 1, 'dashboard should load only its external script');
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'app.js' }));
});

test('dashboard contains owner login and logout controls without changing preview copy', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="owner-login-form"/);
  assert.match(html, /id="owner-logout"/);
  assert.match(html, /<main class="shell hidden">/);
  assert.match(html, /<nav class="bottom hidden"/);
  assert.match(html, /Enable Automation/);
});

test('owner middleware is mounted before protected API and Meta OAuth routes', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const ownerLogin = server.indexOf("app.post('/api/owner/login'");
  const apiGuard = server.indexOf("app.use('/api', requireOwnerAuth)");
  const authGuard = server.indexOf("app.use('/auth', requireOwnerAuth)");
  const apiStatus = server.indexOf("app.get('/api/status'");
  const metaStart = server.indexOf("app.get('/auth/meta'");
  assert.ok(ownerLogin >= 0 && ownerLogin < apiGuard, 'owner login must remain reachable before API protection');
  assert.ok(apiGuard >= 0 && apiGuard < apiStatus, 'all application APIs must be protected');
  assert.ok(authGuard >= 0 && authGuard < metaStart, 'Meta OAuth must require owner authentication');
  assert.ok(server.includes("app.get('/auth/meta', requireSameOrigin, async"), 'Meta OAuth initiation must reject cross-origin requests');
  assert.ok(server.includes("app.get('/webhook'"), 'Meta webhook verification must remain public');
  assert.ok(server.includes("app.post('/webhook'"), 'Meta webhook delivery must remain public');
});
