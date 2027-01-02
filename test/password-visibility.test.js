import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('web customer and owner password fields expose accessible show/hide controls', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  for (const [inputId, buttonId] of [
    ['customer-password', 'customer-password-toggle'],
    ['owner-password', 'owner-password-toggle']
  ]) {
    assert.match(html, new RegExp(`id="${inputId}"[^>]*type="password"`));
    assert.match(html, new RegExp(`id="${buttonId}"[^>]*aria-label="Show password"`));
    assert.match(script, new RegExp(`setPasswordVisibility\\('${inputId}','${buttonId}'`));
    assert.match(script, new RegExp(`\\$\\('${buttonId}'\\)\\.addEventListener\\('click'`));
  }

  assert.match(script, /aria-label',visible\?'Hide password':'Show password'/);
  assert.match(script, /aria-pressed',String\(visible\)/);
  assert.match(script, /function clearLoginPasswords\(\)[\s\S]*setPasswordVisibility\('customer-password','customer-password-toggle',false\)/);
  assert.match(script, /function clearLoginPasswords\(\)[\s\S]*setPasswordVisibility\('owner-password','owner-password-toggle',false\)/);
});

test('native Android password visibility resets when password is cleared or auth mode changes', async () => {
  const source = await readFile(
    new URL('../android-native/app/src/main/java/com/dmpilot/app/MainActivity.kt', import.meta.url),
    'utf8'
  );

  assert.match(source, /remember\(mode\)\s*\{\s*mutableStateOf\(false\)\s*\}/);
  assert.match(source, /LaunchedEffect\(password\)\s*\{\s*if\s*\(password\.isEmpty\(\)\)\s*passwordVisible\s*=\s*false\s*\}/);
  assert.match(source, /visualTransformation\s*=\s*if\s*\(passwordVisible\)\s*VisualTransformation\.None\s*else\s*PasswordVisualTransformation\(\)/);
  assert.match(source, /contentDescription\s*=\s*if\s*\(passwordVisible\)\s*"Hide password"\s*else\s*"Show password"/);
  assert.match(source, /onMode\s*=\s*\{\s*authMode\s*=\s*it;\s*error\s*=\s*null;\s*password\s*=\s*""\s*\}/);
});
