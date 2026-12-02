// Restore, metadata editing, terminology QA, fixity and CSV parsing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Archive } from '../src/archive.js';
import { parseCsv } from '../src/csv.js';

let dir, archive, admin, editor, viewer, frGloss, deGloss, styleGuide;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'loc-archive-features-'));
  archive = new Archive({ dbPath: join(dir, 'test.db'), storeDir: join(dir, 'store') });
  admin = archive.createUser({ username: 'a', displayName: 'Admin', password: 'pw', role: 'admin' });
  editor = archive.createUser({ username: 'e', displayName: 'Editor', password: 'pw', role: 'editor' });
  viewer = archive.createUser({ username: 'v', displayName: 'Vendor', password: 'pw', role: 'viewer' });
  const { ids } = archive.importBatch([
    { title: 'Units FR', language: 'fr', type: 'glossary', game: 'wesnoth', ext: 'csv',
      content: 'term_en,term_fr,context,source_ref\nDragon,Dragon,,a\nAssassin,Assassin,,b\nAssassin,Assassine,female,b\n"Fire, Drake",Dracan de feu,,c\n' },
    { title: 'Units FR (old campaign)', language: 'fr', type: 'glossary', game: 'wesnoth', ext: 'csv',
      content: 'term_en,term_fr,context,source_ref\nDragon,Dragonne,,x\n' },
    { title: 'Attacks DE', language: 'de', type: 'glossary', game: 'wesnoth', ext: 'csv',
      content: 'term_en,term_de,context,source_ref\nfalcon,Falkenangriff,,y\nFalcon,Falke,,z\nDragon,Drache,,z\n' },
    { title: 'Source glossary EN', language: 'en', type: 'glossary', game: 'wesnoth', ext: 'csv',
      content: 'term_en,context,source_ref\nDragon,,a\n' },
    { title: 'Style guide FR', language: 'fr', type: 'style_guide', ext: 'md', content: '# v1\nUse vous.\n' },
  ], admin, 'fixture');
  [frGloss, , deGloss, , styleGuide] = ids;
});

after(() => {
  archive.close();
  rmSync(dir, { recursive: true, force: true });
});

test('CSV parser handles quotes, embedded commas, CRLF and BOM', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
  assert.deepEqual(parseCsv('a\n"multi\nline"\n'), [['a'], ['multi\nline']]);
});

test('term lookup groups approved translations by language', () => {
  const { terms } = archive.terms({ q: 'dragon' }, viewer);
  const dragon = terms.find((t) => t.source === 'Dragon' && t.context === '');
  assert.deepEqual(dragon.translations.fr.map((x) => x.target).sort(), ['Dragon', 'Dragonne']);
  assert.equal(dragon.translations.de[0].target, 'Drache');
  assert.equal(dragon.translations.ja, undefined);
  assert.equal(dragon.conflict, true);
  assert.ok(archive.terms({ q: 'Fire, Drake' }, viewer).terms.length, 'quoted CSV terms are indexed');
});

test('QA report separates conflicts, ambiguity, context variants and gaps', () => {
  const r = archive.termReport({}, viewer);
  assert.deepEqual(r.conflicts.map((c) => [c.source_term, c.lang, c.targets.sort()]), [['Dragon', 'fr', ['Dragon', 'Dragonne']]]);
  assert.deepEqual(r.ambiguous.map((c) => [c.term, c.lang]), [['falcon', 'de']]);
  assert.deepEqual(r.contextVariants.map((c) => [c.source_term, c.lang]), [['Assassin', 'fr']]);
  // "falcon"/"Falcon" exist only in DE, "Assassin"/"Fire, Drake" only in FR -> gaps in the other language
  assert.equal(r.gapsByLanguage.de, 3); // Assassin, Assassin (female), Fire, Drake
  assert.equal(r.gapsByLanguage.fr, 2); // falcon, Falcon
  assert.equal(r.gapsByLanguage.ja, undefined, 'languages with no glossary at all are not counted as gaps of a term');
});

test('a new glossary version re-indexes its terms', () => {
  archive.addVersion(deGloss, { content: 'term_en,term_de\nfalcon,Falkenangriff\nFalcon,Falke\nDragon,Drache\nCastle,Burg\n', note: 'add Castle' }, editor);
  assert.equal(archive.terms({ q: 'castle' }, viewer).terms[0].translations.de[0].target, 'Burg');
});

test('restore creates a new version and keeps history', () => {
  archive.addVersion(styleGuide, { content: '# v2\nUse tu.\n', note: 'wrong register' }, editor);
  const restored = archive.restoreVersion(styleGuide, 1, editor);
  assert.equal(restored.current_version, 3);
  assert.equal(restored.versions[0].note, 'Restored from v1');
  assert.equal(archive.content(styleGuide, 3, editor).buf.toString(), '# v1\nUse vous.\n');
  assert.equal(archive.content(styleGuide, 2, editor).buf.toString(), '# v2\nUse tu.\n', 'v2 is still in history');
  assert.throws(() => archive.restoreVersion(styleGuide, 3, editor), { status: 409 });
  assert.throws(() => archive.restoreVersion(styleGuide, 1, viewer), { status: 403 });
});

test('editors edit titles and tags; only admins reclassify', () => {
  const a = archive.updateMetadata(frGloss, { title: 'Unit names FR', tags: 'units, Approved ,units' }, editor);
  assert.equal(a.title, 'Unit names FR');
  assert.deepEqual(a.tags, ['approved', 'units']);
  assert.equal(archive.search({ q: 'Unit names' }, viewer).results[0].asset_id, frGloss, 'search index follows new title');

  assert.throws(() => archive.updateMetadata(frGloss, { classification: 'restricted' }, editor), { status: 403 });
  assert.ok(archive.auditLog().some((r) => r.action === 'denied' && r.detail === 'asset.classify'), 'denied reclassify is audited');
  archive.updateMetadata(frGloss, { classification: 'restricted' }, admin);
  assert.throws(() => archive.getAsset(frGloss, viewer), { status: 404 });
  assert.ok(!archive.terms({ q: 'dragon' }, viewer).terms.some((t) => t.translations.fr?.some((x) => x.target === 'Dragon')),
    'terms from restricted glossaries are hidden from viewers too');
  const log = archive.auditLog().find((r) => r.action === 'metadata_change' && r.detail.includes('classification'));
  assert.match(log.detail, /internal -> restricted/);
});

test('fixity check passes, then catches a tampered file', () => {
  const ok = archive.verifyFixity(admin);
  assert.equal(ok.ok, true);
  assert.equal(ok.versions_checked, 8); // 5 imported + DE v2 + style guide v2 and v3
  assert.throws(() => archive.verifyFixity(viewer), { status: 403 });

  // Simulate bit rot: corrupt the stored Git object for the DE glossary v2.
  const a = archive.getAsset(deGloss, admin);
  const blob = archive.store.git(['rev-parse', `${a.versions[0].commit_hash}:${a.store_path}`]).trim();
  const objFile = join(dir, 'store', '.git', 'objects', blob.slice(0, 2), blob.slice(2));
  chmodSync(objFile, 0o644); // Git stores objects read-only
  writeFileSync(objFile, Buffer.from('not a zlib stream'));
  const bad = archive.verifyFixity(admin);
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p) => p.asset_id === deGloss && p.version_no === 2), JSON.stringify(bad.problems));
  assert.ok(!bad.problems.some((p) => p.asset_id === deGloss && p.version_no === 1), 'undamaged versions still pass');
  assert.notEqual(bad.git_fsck, 'ok');
});
