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

test('dashboard contains customer login, registration, legacy claim and logout controls', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="customer-login-form"/);
  assert.match(html, /id="customer-email"/);
  assert.match(html, /id="customer-password"/);
  assert.match(html, /id="claim-legacy-workspace"/);
  assert.match(html, /id="owner-logout"/);
  assert.match(html, /<main class="shell hidden">/);
  assert.match(html, /<nav class="bottom hidden"/);
  assert.match(html, /Enable Automation/);
});

test('customer and legacy-owner password fields have accessible show/hide controls', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  for (const id of ['customer-password-toggle', 'owner-password-toggle']) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*type="button"'));
    assert.match(html, new RegExp('id="' + id + '"[^>]*aria-label="Show password"'));
  }
  assert.match(script, /function setPasswordVisibility\(inputId,buttonId,visible\)/);
  assert.match(script, /button\.setAttribute\('aria-pressed',String\(visible\)\)/);
  assert.match(script, /function clearLoginPasswords\(\)/);
  assert.match(script, /function setAuthMode\(mode\)\{\s*clearLoginPasswords\(\);/);
});

test('verification resend is offered only in customer login and calls the generic resend endpoint', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="resend-verification"/);
  assert.match(script, /\$\('resend-verification'\)\.classList\.toggle\('hidden',owner\|\|register\|\|reset\)/);
  assert.match(script, /\$\('forgot-password'\)\.classList\.toggle\('hidden',owner\|\|register\|\|reset\)/);
  assert.match(script, /\/api\/customer\/verification\/resend/);
  assert.match(script, /If the account is awaiting verification/);
});

test('web password reset uses a dedicated form and does not prompt for credentials', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="customer-password-label"/);
  assert.match(script, /const owner=mode==='owner',register=mode==='register',reset=mode==='reset'/);
  assert.match(script, /pendingPasswordResetToken=resetToken/);
  assert.match(script, /if\(authMode==='reset'\)/);
  assert.match(script, /\/api\/customer\/password-reset\/complete/);
  assert.match(script, /setAuthMode\('reset'\)/);
  assert.doesNotMatch(script, /window\.prompt\('Enter a new password/);
  const initializeStart = script.indexOf('async function initializeOwnerAccess()');
  const customerStatusCheck = script.indexOf("apiFetch('/api/customer/status'", initializeStart);
  const resetPriorityCheck = script.indexOf('if(pendingPasswordResetToken)', initializeStart);
  assert.ok(resetPriorityCheck > initializeStart && resetPriorityCheck < customerStatusCheck,
    'a reset link must keep its form visible even when a customer session already exists');
});

test('public policy pages describe customer accounts, email, AI, retention and deletion', async () => {
  const privacy = await readFile(new URL('../public/privacy.html', import.meta.url), 'utf8');
  const terms = await readFile(new URL('../public/terms.html', import.meta.url), 'utf8');
  const deletion = await readFile(new URL('../public/data-deletion.html', import.meta.url), 'utf8');
  assert.match(privacy, /password-derived hash/);
  assert.match(privacy, /verification and password-reset messages/i);
  assert.match(privacy, /AI provider/);
  assert.match(privacy, /inbox records.*do not currently have an automatic application-level history limit/i);
  assert.match(terms, /Automated sending is disabled by default/i);
  assert.match(terms, /private workspace/);
  assert.match(deletion, /registered DM Pilot email address/i);
  assert.match(deletion, /Disconnecting Instagram.*does not by itself delete historical inbox records/i);
});

test('disabling legacy owner login also disables existing owner sessions and workspace claims', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /if \(ownerPasswordHash && req\.session\.ownerAuthenticated === true\)/);
  assert.match(server, /if \(!ownerPasswordHash \|\| req\.session\.ownerAuthenticated !== true\)/);
  assert.match(server, /authenticated: Boolean\(ownerPasswordHash\) && req\.session\.ownerAuthenticated === true/);
});

test('workspace middleware is mounted before protected API and Meta OAuth routes', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const ownerLogin = server.indexOf("app.post('/api/owner/login'");
  const apiGuard = server.indexOf("app.use('/api', limitHttpRequests, requireWorkspaceAuth)");
  const authGuard = server.indexOf("app.use('/auth', limitHttpRequests, requireWorkspaceAuth)");
  const apiStatus = server.indexOf("app.get('/api/status'");
  const metaStart = server.indexOf("app.get('/auth/meta'");
  assert.ok(ownerLogin >= 0 && ownerLogin < apiGuard, 'legacy owner login must remain reachable before API protection');
  assert.ok(apiGuard >= 0 && apiGuard < apiStatus, 'all application APIs must use workspace authentication');
  assert.ok(authGuard >= 0 && authGuard < metaStart, 'Meta OAuth must require authenticated workspace context');
  assert.ok(server.includes("app.get('/auth/meta', limitHttpRequests, requireSameOrigin, async"), 'Meta OAuth initiation must reject cross-origin requests');
  assert.ok(server.includes("app.get('/webhook'"), 'Meta webhook verification must remain public');
  assert.ok(server.includes("app.post('/webhook'"), 'Meta webhook delivery must remain public');
});
