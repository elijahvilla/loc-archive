import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Archive } from '../src/archive.js';
import { parsePo, isTranslated } from '../src/po.js';

let dir, archive, admin, editor, viewer, restrictedId, glossaryId;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'loc-archive-test-'));
  archive = new Archive({ dbPath: join(dir, 'test.db'), storeDir: join(dir, 'store') });
  admin = archive.createUser({ username: 'a', displayName: 'Admin', password: 'pw-a', role: 'admin' });
  editor = archive.createUser({ username: 'e', displayName: 'Editor', password: 'pw-e', role: 'editor' });
  viewer = archive.createUser({ username: 'v', displayName: 'Vendor', password: 'pw-v', role: 'viewer' });

  const { ids } = archive.importBatch([
    { title: 'Unit names (JA)', language: 'ja', type: 'glossary', game: 'wesnoth', ext: 'csv',
      content: 'term_en,term_ja\nSpearman,槍兵\nCastle,城\nElvish Fighter,エルフの戦士\n' },
    { title: 'Castle scene (FR)', language: 'fr', type: 'script_excerpt', game: 'wesnoth', ext: 'md',
      content: '**EN:** Defend the castle!\n**FR:** Défendez le château !\n' },
    { title: 'Unreleased chapter (EN)', language: 'en', type: 'script_excerpt', game: 'wesnoth', ext: 'md',
      classification: 'restricted', tags: ['pre-release-sim'], content: 'Secret dragon ending.\n' },
  ], admin, 'test import');
  [glossaryId, , restrictedId] = ids;
});

after(() => {
  archive.close();
  rmSync(dir, { recursive: true, force: true });
});

test('po parser handles context, plurals, multiline and fuzzy entries', () => {
  const entries = parsePo([
    'msgid ""', 'msgstr ""', '"Language: fr\\n"', '',
    '#: src/menu.cpp:10', 'msgctxt "menu"', 'msgid "Open"', 'msgstr "Ouvrir"', '',
    '#, fuzzy', 'msgid "Close"', 'msgstr "Fermer"', '',
    'msgid ""', '"Line one "', '"line two"', 'msgstr "Ligne un ligne deux"', '',
    'msgid "%d unit"', 'msgid_plural "%d units"', 'msgstr[0] "%d unité"', 'msgstr[1] "%d unités"',
  ].join('\n'));
  const ok = entries.filter(isTranslated);
  assert.deepEqual(ok.map((e) => e.id), ['Open', 'Line one line two', '%d unit']);
  assert.equal(ok[0].ctx, 'menu');
  assert.deepEqual(ok[0].refs, ['src/menu.cpp:10']);
  assert.equal(ok[2].str, '%d unité');
});

test('full-text search ranks matches and supports accents and Japanese', () => {
  assert.equal(archive.search({ q: 'castle' }, editor).total, 2);
  assert.equal(archive.search({ q: 'chateau' }, editor).total, 1, 'remove_diacritics matches château');
  const ja = archive.search({ q: 'エルフ' }, editor); // 3+ chars: FTS5 trigram MATCH
  assert.equal(ja.results[0].asset_id, glossaryId);
  const shortJa = archive.search({ q: '城' }, editor); // 1 char: LIKE fallback
  assert.equal(shortJa.total, 1);
  assert.match(shortJa.results[0].snippet, /\u0002城\u0003/);
});

test('filters narrow by language and type', () => {
  assert.equal(archive.search({ q: 'castle', language: 'fr' }, editor).total, 1);
  assert.equal(archive.search({ type: 'glossary' }, editor).total, 1);
});

test('viewers cannot see or open restricted material', () => {
  assert.equal(archive.search({ q: 'dragon' }, editor).total, 1);
  assert.equal(archive.search({ q: 'dragon' }, viewer).total, 0);
  assert.throws(() => archive.getAsset(restrictedId, viewer), { status: 404 });
  assert.throws(() => archive.createAsset({ title: 'x', language: 'en', type: 'glossary', ext: 'csv', content: 'a' }, viewer), { status: 403 });
  const denied = archive.auditLog().filter((r) => r.action === 'denied' && r.username === 'v');
  assert.ok(denied.length >= 2, 'denied attempts are audited');
});

test('new versions are Git commits with history, diff and fixity', () => {
  const before = archive.getAsset(glossaryId, editor);
  const v2 = archive.addVersion(glossaryId, { content: 'term_en,term_ja\nSpearman,槍兵\nCastle,城塞\nElvish Fighter,エルフの戦士\n', note: 'Castle term approved' }, editor);
  assert.equal(v2.current_version, 2);
  assert.notEqual(v2.versions[0].commit_hash, before.versions[0].commit_hash);
  assert.equal(archive.content(glossaryId, 1, editor).buf.toString(), 'term_en,term_ja\nSpearman,槍兵\nCastle,城\nElvish Fighter,エルフの戦士\n');
  assert.ok(archive.content(glossaryId, 2, editor).fixityOk);
  assert.match(archive.diff(glossaryId, 1, 2, editor), /-Castle,城\n\+Castle,城塞/);
  assert.equal(archive.search({ q: '城塞' }, editor).total, 1, 'search index follows the latest version');
  assert.throws(() => archive.addVersion(glossaryId, { content: archive.content(glossaryId, 2, editor).buf }, editor), { status: 409 });
});

test('authentication uses salted hashes and records logins', () => {
  assert.equal(archive.authenticate('v', 'wrong'), null);
  assert.equal(archive.authenticate('v', 'pw-v').role, 'viewer');
  const row = archive.db.prepare("SELECT password_hash FROM user WHERE username = 'v'").get();
  assert.match(row.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
});
