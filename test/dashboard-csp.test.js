import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('dashboard loads JavaScript externally for the strict script-src policy', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<script src="app.js" defer></script>'));
  assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.ok(html.includes('<link rel="stylesheet" href="app.css">'));
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /initializeOwnerAccess\(\)/);
  assert.doesNotMatch(appJs, /\.style\./);
  const css = await readFile(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.ok(css.length > 1000);
});
