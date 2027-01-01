import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('dashboard loads JavaScript externally for the strict script-src policy', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script\s+src=["']\/app\.js["']\s+defer><\/script>/i);
  assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.match(html, /<link rel="stylesheet" href="\/app\.css">/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /initializeOwnerAccess\(\)/);
  assert.doesNotMatch(appJs, /\\.style\\./);
  const css = await readFile(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.ok(css.length > 1000);
});
