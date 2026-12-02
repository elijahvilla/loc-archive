// HTTP-level tests: sessions, permissions, headers, rate limiting, uploads.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Archive } from '../src/archive.js';
import { createApp } from '../src/server.js';

let dir, archive, server, base, restrictedId;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'loc-archive-api-'));
  archive = new Archive({ dbPath: join(dir, 'api.db'), storeDir: join(dir, 'store') });
  const admin = archive.createUser({ username: 'admin', displayName: 'Admin', password: 'admin-pw', role: 'admin' });
  archive.createUser({ username: 'editor', displayName: 'Editor', password: 'editor-pw', role: 'editor' });
  archive.createUser({ username: 'vendor', displayName: 'Vendor', password: 'vendor-pw', role: 'viewer' });
  const { ids } = archive.importBatch([
    { title: 'Open glossary', language: 'fr', type: 'glossary', ext: 'csv', content: 'term_en,term_fr\nCastle,Château\n' },
    { title: 'Secret sequel script', language: 'en', type: 'script_excerpt', ext: 'md', classification: 'restricted', content: 'Unannounced plot\n' },
  ], admin, 'fixture');
  restrictedId = ids[1];
  server = createApp(archive).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  archive.close();
  rmSync(dir, { recursive: true, force: true });
});

async function login(username, password) {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
  });
  return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const call = (cookie, path, opts = {}) => fetch(`${base}${path}`, {
  ...opts, headers: { cookie, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
});

test('API requires a session', async () => {
  assert.equal((await fetch(`${base}/api/search?q=castle`)).status, 401);
});

test('session cookie is HttpOnly + SameSite=Strict; security headers are set', async () => {
  const { res } = await login('vendor', 'vendor-pw');
  const sc = res.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Strict/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('vendor cannot see restricted content or call editor/admin endpoints', async () => {
  const { cookie } = await login('vendor', 'vendor-pw');
  const s = await (await call(cookie, '/api/search?q=plot')).json();
  assert.equal(s.total, 0);
  assert.equal((await call(cookie, `/api/assets/${restrictedId}`)).status, 404);
  assert.equal((await call(cookie, `/api/assets/${restrictedId}/content`)).status, 404);
  assert.equal((await call(cookie, '/api/assets', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await call(cookie, '/api/users')).status, 403);
  assert.equal((await call(cookie, '/api/admin/fixity', { method: 'POST' })).status, 403);
});

test('editor uploads, versions, restores and downloads with fixity header', async () => {
  const { cookie } = await login('editor', 'editor-pw');
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const up = await call(cookie, '/api/assets', {
    method: 'POST',
    body: JSON.stringify({ title: 'Guía de estilo', language: 'es', type: 'style_guide', filename: 'guia.md', contentBase64: b64('# v1 ¿Tú?\n') }),
  });
  assert.equal(up.status, 201);
  const a = await up.json();
  assert.equal(a.store_path, 'general/es/style_guide/guia-de-estilo.md');

  const v2 = await call(cookie, `/api/assets/${a.asset_id}/versions`, { method: 'POST', body: JSON.stringify({ contentBase64: b64('# v2 ¿Usted?\n'), note: 'formal' }) });
  assert.equal(v2.status, 201);
  const r = await call(cookie, `/api/assets/${a.asset_id}/restore`, { method: 'POST', body: JSON.stringify({ version: 1 }) });
  assert.equal((await r.json()).current_version, 3);

  const dl = await call(cookie, `/api/assets/${a.asset_id}/content?download=1`);
  assert.equal(await dl.text(), '# v1 ¿Tú?\n');
  assert.equal(dl.headers.get('x-fixity'), 'ok');
  assert.match(dl.headers.get('content-disposition'), /guia-de-estilo\.md/);

  const bad = await call(cookie, '/api/assets', { method: 'POST', body: JSON.stringify({ title: 'x', language: 'es', type: 'glossary', filename: 'run.exe', contentBase64: b64('MZ') }) });
  assert.equal(bad.status, 400);
});

test('editor cannot reclassify; admin can', async () => {
  const e = await login('editor', 'editor-pw');
  const denied = await call(e.cookie, `/api/assets/${restrictedId}`, { method: 'PATCH', body: JSON.stringify({ classification: 'public' }) });
  assert.equal(denied.status, 403);
  const a = await login('admin', 'admin-pw');
  const ok = await call(a.cookie, `/api/assets/${restrictedId}`, { method: 'PATCH', body: JSON.stringify({ classification: 'internal' }) });
  assert.equal((await ok.json()).classification, 'internal');
});

test('term lookup and QA report endpoints', async () => {
  const { cookie } = await login('vendor', 'vendor-pw');
  const t = await (await call(cookie, '/api/terms?q=castle')).json();
  assert.equal(t.terms[0].translations.fr[0].target, 'Château');
  const r = await (await call(cookie, '/api/terms/report')).json();
  assert.equal(r.termPairs, 1);
});

test('admin fixity check endpoint', async () => {
  const { cookie } = await login('admin', 'admin-pw');
  const r = await (await call(cookie, '/api/admin/fixity', { method: 'POST' })).json();
  assert.equal(r.ok, true);
});

test('repeated failed sign-ins are rate limited', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('editor', 'wrong')).res.status, 401);
  const blocked = await login('editor', 'editor-pw'); // even the right password is refused now
  assert.equal(blocked.res.status, 429);
  assert.ok(Number(blocked.res.headers.get('retry-after')) > 0);
  assert.equal((await login('vendor', 'vendor-pw')).res.status, 200, 'other accounts are unaffected');
});

test('logout ends the session', async () => {
  const { cookie } = await login('vendor', 'vendor-pw');
  assert.equal((await call(cookie, '/api/me')).status, 200);
  await call(cookie, '/api/logout', { method: 'POST' });
  assert.equal((await call(cookie, '/api/me')).status, 401);
});
