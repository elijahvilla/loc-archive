// Archive service: metadata in SQLite, bytes in the Git store, search in FTS5.
// The database and the Git store are kept consistent: version rows are written
// inside a transaction that only commits after the Git commit succeeds.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { openDb, tx } from './db.js';
import { GitStore } from './store.js';
import { parseCsv } from './csv.js';

export const ALLOWED_EXT = new Set(['csv', 'json', 'md', 'txt', 'po']);
const CLASSIFICATIONS = new Set(['public', 'internal', 'restricted']);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function slugify(s) {
  return String(s)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'untitled';
}

/** Searchable text for a file: JSON is reduced to its string values. */
export function extractText(ext, content) {
  if (ext !== 'json') return content;
  try {
    const vals = [];
    JSON.parse(content, (_k, v) => { if (typeof v === 'string') vals.push(v); return v; });
    return vals.join('\n');
  } catch {
    return content;
  }
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const toBuffer = (c) => (Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8'));

export class Archive {
  constructor({ dbPath, storeDir }) {
    this.db = openDb(dbPath);
    this.store = new GitStore(storeDir);
    this.store.init();
  }

  close() { this.db.close(); }

  // ------------------------------------------------------------ lookups
  #lookup(table, keyCol, value, label) {
    const row = this.db.prepare(`SELECT * FROM ${table} WHERE ${keyCol} = ?`).get(value);
    if (!row) throw new HttpError(400, `Unknown ${label}: ${value}`);
    return row;
  }

  meta() {
    return {
      languages: this.db.prepare('SELECT code, name, native_name FROM language ORDER BY language_id').all(),
      types: this.db.prepare('SELECT code, name, description FROM asset_type ORDER BY asset_type_id').all(),
      games: this.db.prepare('SELECT slug, name, license FROM game ORDER BY game_id').all(),
      roles: this.db.prepare('SELECT code, name, description FROM role ORDER BY role_id').all(),
    };
  }

  // ------------------------------------------------------------- users
  createUser({ username, displayName, password, role }) {
    const r = this.#lookup('role', 'code', role, 'role');
    const info = this.db.prepare(
      'INSERT INTO user (username, display_name, password_hash, role_id) VALUES (?, ?, ?, ?)',
    ).run(username, displayName, hashPassword(password), r.role_id);
    return this.getUser(Number(info.lastInsertRowid));
  }

  getUser(userId) {
    const u = this.db.prepare(
      `SELECT u.user_id, u.username, u.display_name, u.active, r.code AS role
       FROM user u JOIN role r ON r.role_id = u.role_id WHERE u.user_id = ?`,
    ).get(userId);
    if (!u) return null;
    u.permissions = this.db.prepare(
      `SELECT p.code FROM role_permission rp JOIN permission p ON p.permission_id = rp.permission_id
       JOIN user u ON u.role_id = rp.role_id WHERE u.user_id = ?`,
    ).all(userId).map((r) => r.code);
    return u;
  }

  authenticate(username, password) {
    const row = this.db.prepare('SELECT user_id, password_hash, active FROM user WHERE username = ?').get(username);
    if (!row || !row.active || !verifyPassword(password, row.password_hash)) {
      this.audit(null, 'login_failed', null, username);
      return null;
    }
    this.audit(row.user_id, 'login', null, null);
    return this.getUser(row.user_id);
  }

  listUsers() {
    return this.db.prepare(
      `SELECT u.user_id, u.username, u.display_name, u.active, r.code AS role, u.created_at
       FROM user u JOIN role r ON r.role_id = u.role_id ORDER BY u.user_id`,
    ).all();
  }

  setRole(actor, userId, role) {
    const r = this.#lookup('role', 'code', role, 'role');
    const info = this.db.prepare('UPDATE user SET role_id = ? WHERE user_id = ?').run(r.role_id, userId);
    if (!info.changes) throw new HttpError(404, 'User not found');
    this.audit(actor.user_id, 'role_change', null, `user ${userId} -> ${role}`);
    return this.getUser(userId);
  }

  // ------------------------------------------------------------- audit
  audit(userId, action, assetId, detail) {
    this.db.prepare('INSERT INTO audit_log (user_id, action, asset_id, detail) VALUES (?, ?, ?, ?)')
      .run(userId ?? null, action, assetId ?? null, detail ?? null);
  }

  auditLog(limit = 200) {
    return this.db.prepare(
      `SELECT a.audit_id, a.at, a.action, a.asset_id, a.detail, u.username
       FROM audit_log a LEFT JOIN user u ON u.user_id = a.user_id
       ORDER BY a.audit_id DESC LIMIT ?`,
    ).all(limit);
  }

  // -------------------------------------------------- access control
  visibleClasses(user) {
    if (!user.permissions.includes('asset.read')) return [];
    return user.permissions.includes('asset.read_restricted')
      ? ['public', 'internal', 'restricted']
      : ['public', 'internal'];
  }

  #requirePerm(user, perm) {
    if (!user.permissions.includes(perm)) {
      this.audit(user.user_id, 'denied', null, perm);
      throw new HttpError(403, `Your role (${user.role}) cannot ${perm}`);
    }
  }

  // ----------------------------------------------------------- writes
  #uniquePath(base, ext, taken) {
    let p = `${base}.${ext}`;
    for (let i = 2; taken.has(p) || this.db.prepare('SELECT 1 FROM asset WHERE store_path = ?').get(p); i++) {
      p = `${base}-${i}.${ext}`;
    }
    taken.add(p);
    return p;
  }

  #normalizeItem(item, taken) {
    const title = String(item.title ?? '').trim();
    if (!title) throw new HttpError(400, 'title is required');
    const ext = String(item.ext ?? '').toLowerCase().replace(/^\./, '');
    if (!ALLOWED_EXT.has(ext)) throw new HttpError(400, `File type .${ext} is not allowed (${[...ALLOWED_EXT].join(', ')})`);
    const classification = item.classification ?? 'internal';
    if (!CLASSIFICATIONS.has(classification)) throw new HttpError(400, `Unknown classification: ${classification}`);
    const lang = this.#lookup('language', 'code', item.language, 'language');
    const type = this.#lookup('asset_type', 'code', item.type, 'asset type');
    const game = this.#lookup('game', 'slug', item.game ?? 'general', 'game');
    const content = toBuffer(item.content);
    if (!content.length) throw new HttpError(400, 'File is empty');
    // Normalized store layout: <game>/<language>/<type>/<title-slug>.<ext>
    const path = this.#uniquePath(`${game.slug}/${lang.code}/${type.code}/${slugify(title)}`, ext, taken);
    const tags = [...new Set((item.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
    return { title, ext, classification, lang, type, game, content, path, tags, sourceRef: item.sourceRef ?? null };
  }

  #insertAsset(n, user, note) {
    const info = this.db.prepare(
      `INSERT INTO asset (title, language_id, asset_type_id, game_id, classification, store_path, file_ext, source_ref, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(n.title, n.lang.language_id, n.type.asset_type_id, n.game.game_id, n.classification, n.path, n.ext, n.sourceRef, user.user_id);
    const id = Number(info.lastInsertRowid);
    this.db.prepare(
      `INSERT INTO asset_version (asset_id, version_no, commit_hash, size_bytes, sha256, note, created_by)
       VALUES (?, 1, 'pending', ?, ?, ?, ?)`,
    ).run(id, n.content.length, sha256(n.content), note, user.user_id);
    for (const t of n.tags) {
      this.db.prepare('INSERT OR IGNORE INTO tag (name) VALUES (?)').run(t);
      this.db.prepare('INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) SELECT ?, tag_id FROM tag WHERE name = ?').run(id, t);
    }
    const text = n.content.toString('utf8');
    this.db.prepare('INSERT INTO asset_fts (rowid, title, body, tags) VALUES (?, ?, ?, ?)')
      .run(id, n.title, extractText(n.ext, text), n.tags.join(' '));
    this.#indexTerms(id, n.type.code, n.ext, n.lang, text);
    return id;
  }

  /**
   * Rebuild the glossary_term rows for one asset. Only target-language CSV
   * glossaries with a term_en column and a term_<lang> column are indexed.
   * Returns the number of term pairs indexed.
   */
  #indexTerms(assetId, typeCode, ext, lang, text) {
    this.db.prepare('DELETE FROM glossary_term WHERE asset_id = ?').run(assetId);
    if (typeCode !== 'glossary' || ext !== 'csv' || lang.code === 'en') return 0;
    const [header, ...rows] = parseCsv(text);
    if (!header) return 0;
    const cols = header.map((h) => h.trim().toLowerCase());
    const src = cols.indexOf('term_en');
    const tgt = cols.indexOf(`term_${lang.code}`);
    const ctx = cols.indexOf('context');
    if (src < 0 || tgt < 0) return 0;
    const ins = this.db.prepare(
      'INSERT INTO glossary_term (asset_id, language_id, source_term, target_term, context) VALUES (?, ?, ?, ?, ?)',
    );
    let n = 0;
    for (const r of rows) {
      const s = r[src]?.trim();
      const t = r[tgt]?.trim();
      if (!s || !t) continue;
      ins.run(assetId, lang.language_id, s, t, ctx >= 0 ? (r[ctx] ?? '').trim() : '');
      n++;
    }
    return n;
  }

  /**
   * Import many files as one Git commit (used by the seed script and bulk imports).
   * Returns { ids, commit }.
   */
  importBatch(items, user, message) {
    this.#requirePerm(user, 'asset.upload');
    const taken = new Set();
    const normalized = items.map((it) => this.#normalizeItem(it, taken));
    try {
      return tx(this.db, () => {
        const ids = normalized.map((n) => this.#insertAsset(n, user, message));
        for (const n of normalized) this.store.write(n.path, n.content);
        const commit = this.store.commit(message, user);
        this.db.prepare("UPDATE asset_version SET commit_hash = ? WHERE commit_hash = 'pending'").run(commit);
        this.audit(user.user_id, 'bulk_import', null, `${ids.length} assets in ${commit.slice(0, 10)}`);
        return { ids, commit };
      });
    } catch (err) {
      this.store.discard();
      throw err;
    }
  }

  createAsset(item, user) {
    this.#requirePerm(user, 'asset.upload');
    const n = this.#normalizeItem(item, new Set());
    try {
      return tx(this.db, () => {
        const id = this.#insertAsset(n, user, item.note ?? 'Initial upload');
        this.store.write(n.path, n.content);
        const commit = this.store.commit(`Add ${n.path}: ${n.title}`, user, n.path);
        this.db.prepare("UPDATE asset_version SET commit_hash = ? WHERE commit_hash = 'pending'").run(commit);
        this.audit(user.user_id, 'upload', id, n.path);
        return this.getAsset(id, user);
      });
    } catch (err) {
      this.store.discard();
      throw err;
    }
  }

  addVersion(assetId, { content, note }, user) {
    this.#requirePerm(user, 'asset.version');
    const a = this.#visibleAsset(assetId, user);
    const buf = toBuffer(content);
    if (!buf.length) throw new HttpError(400, 'File is empty');
    const next = a.current_version + 1;
    try {
      return tx(this.db, () => {
        this.db.prepare(
          `INSERT INTO asset_version (asset_id, version_no, commit_hash, size_bytes, sha256, note, created_by)
           VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
        ).run(a.asset_id, next, buf.length, sha256(buf), note ?? null, user.user_id);
        this.db.prepare("UPDATE asset SET current_version = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE asset_id = ?")
          .run(next, a.asset_id);
        const text = buf.toString('utf8');
        this.db.prepare('UPDATE asset_fts SET body = ? WHERE rowid = ?').run(extractText(a.file_ext, text), a.asset_id);
        const typeCode = this.db.prepare('SELECT code FROM asset_type WHERE asset_type_id = ?').get(a.asset_type_id).code;
        const lang = this.db.prepare('SELECT language_id, code FROM language WHERE language_id = ?').get(a.language_id);
        this.#indexTerms(a.asset_id, typeCode, a.file_ext, lang, text);
        this.store.write(a.store_path, buf);
        const commit = this.store.commit(`Update ${a.store_path} to v${next}${note ? `: ${note}` : ''}`, user, a.store_path);
        this.db.prepare("UPDATE asset_version SET commit_hash = ? WHERE commit_hash = 'pending'").run(commit);
        this.audit(user.user_id, 'new_version', a.asset_id, `v${next}`);
        return this.getAsset(a.asset_id, user);
      });
    } catch (err) {
      this.store.discard();
      throw err;
    }
  }

  /**
   * Restore an earlier version by committing its bytes as a new version.
   * History is never rewritten: v1 → v2 → v3 (restored from v1).
   */
  restoreVersion(assetId, versionNo, user) {
    this.#requirePerm(user, 'asset.version');
    const a = this.#visibleAsset(assetId, user);
    if (versionNo === a.current_version) throw new HttpError(409, `v${versionNo} is already the current version`);
    const { buf } = this.content(assetId, versionNo, user);
    const restored = this.addVersion(assetId, { content: buf, note: `Restored from v${versionNo}` }, user);
    this.audit(user.user_id, 'restore', a.asset_id, `v${versionNo} -> v${restored.current_version}`);
    return restored;
  }

  /**
   * Edit title and tags (asset.edit) or classification (asset.classify).
   * The store path stays the same, so links and Git history stay valid.
   */
  updateMetadata(assetId, { title, tags, classification } = {}, user) {
    this.#requirePerm(user, 'asset.edit');
    const a = this.#visibleAsset(assetId, user);
    // Check outside the transaction so the "denied" audit entry isn't rolled back.
    if (classification !== undefined && classification !== a.classification) this.#requirePerm(user, 'asset.classify');
    const changes = [];
    return tx(this.db, () => {
      if (title !== undefined) {
        const t = String(title).trim();
        if (!t) throw new HttpError(400, 'title cannot be empty');
        if (t !== a.title) {
          this.db.prepare('UPDATE asset SET title = ? WHERE asset_id = ?').run(t, a.asset_id);
          this.db.prepare('UPDATE asset_fts SET title = ? WHERE rowid = ?').run(t, a.asset_id);
          changes.push(`title: "${a.title}" -> "${t}"`);
        }
      }
      if (tags !== undefined) {
        const list = [...new Set((Array.isArray(tags) ? tags : String(tags).split(','))
          .map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
        this.db.prepare('DELETE FROM asset_tag WHERE asset_id = ?').run(a.asset_id);
        for (const t of list) {
          this.db.prepare('INSERT OR IGNORE INTO tag (name) VALUES (?)').run(t);
          this.db.prepare('INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) SELECT ?, tag_id FROM tag WHERE name = ?').run(a.asset_id, t);
        }
        this.db.prepare('UPDATE asset_fts SET tags = ? WHERE rowid = ?').run(list.join(' '), a.asset_id);
        changes.push(`tags: ${list.join(', ') || '(none)'}`);
      }
      if (classification !== undefined && classification !== a.classification) {
        if (!CLASSIFICATIONS.has(classification)) throw new HttpError(400, `Unknown classification: ${classification}`);
        this.db.prepare('UPDATE asset SET classification = ? WHERE asset_id = ?').run(classification, a.asset_id);
        changes.push(`classification: ${a.classification} -> ${classification}`);
      }
      if (changes.length) {
        this.db.prepare("UPDATE asset SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE asset_id = ?").run(a.asset_id);
        this.audit(user.user_id, 'metadata_change', a.asset_id, changes.join('; '));
      }
      return this.getAsset(a.asset_id, user);
    });
  }

  // ------------------------------------------------------------ terms
  #visibleSql(user) {
    const classes = this.visibleClasses(user);
    return { sql: `a.classification IN (${classes.map(() => '?').join(',') || "''"})`, params: classes };
  }

  /**
   * Cross-language term lookup: every approved translation of matching English
   * source terms, grouped by term, then language. Exact matches come first.
   */
  terms({ q = '', language, limit = 50 } = {}, user) {
    const term = String(q).trim();
    if (!term) return { query: term, terms: [] };
    const vis = this.#visibleSql(user);
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const params = [...vis.params, like];
    let langSql = '';
    if (language) { langSql = 'AND l.code = ?'; params.push(language); }
    const rows = this.db.prepare(
      `SELECT gt.source_term, gt.context, l.code AS language, gt.target_term,
              a.asset_id, a.title, a.classification
       FROM glossary_term gt
       JOIN asset a ON a.asset_id = gt.asset_id
       JOIN language l ON l.language_id = gt.language_id
       WHERE ${vis.sql} AND gt.source_term LIKE ? ESCAPE '\\' ${langSql}
       ORDER BY (gt.source_term = ? COLLATE NOCASE) DESC, length(gt.source_term), gt.source_term, l.language_id
       LIMIT 2000`,
    ).all(...params, term);

    const groups = new Map();
    for (const r of rows) {
      const key = `${r.source_term}\u0004${r.context}`;
      if (!groups.has(key)) {
        if (groups.size >= Math.min(Number(limit) || 50, 200)) continue;
        groups.set(key, { source: r.source_term, context: r.context, translations: {} });
      }
      const g = groups.get(key);
      const list = (g.translations[r.language] ??= []);
      const existing = list.find((t) => t.target === r.target_term);
      if (existing) existing.assets.push({ asset_id: r.asset_id, title: r.title });
      else list.push({ target: r.target_term, assets: [{ asset_id: r.asset_id, title: r.title }] });
    }
    const terms = [...groups.values()].map((g) => ({
      ...g,
      conflict: Object.values(g.translations).some((list) => list.length > 1),
    }));
    return { query: term, terms };
  }

  /**
   * Terminology QA report over every visible glossary.
   *
   *  - conflicts:       same English term AND same context, more than one approved
   *                     translation in a language. Real inconsistencies to fix.
   *  - ambiguous:       English terms that differ only in capitalization
   *                     ("falcon" the attack vs "Falcon" the unit) and are translated
   *                     differently. Usually two meanings, so they need context notes.
   *  - contextVariants: one term with several translations that each carry a
   *                     different context (e.g. "female" forms). Expected; reported
   *                     so reviewers can confirm the context is recorded.
   *  - coverageGaps:    terms approved in some target languages but missing in others.
   */
  termReport({ language, limit = 50 } = {}, user) {
    const vis = this.#visibleSql(user);
    const cap = Math.min(Number(limit) || 50, 1000);
    const cte = `WITH t AS (
        SELECT gt.source_term, gt.context, gt.target_term, gt.asset_id, l.code AS lang, l.language_id
        FROM glossary_term gt
        JOIN asset a ON a.asset_id = gt.asset_id
        JOIN language l ON l.language_id = gt.language_id
        WHERE ${vis.sql})`;
    const langFilter = language ? 'WHERE lang = ?' : '';
    const p = (...extra) => [...vis.params, ...(language ? [language] : []), ...extra];
    const all = (sql, ...extra) => this.db.prepare(`${cte} ${sql}`).all(...p(...extra));
    const parse = (rows, ...cols) => rows.map((r) => {
      for (const c of cols) r[c] = JSON.parse(r[c]);
      return r;
    });

    const totals = this.db.prepare(
      `${cte} SELECT COUNT(*) AS pairs, COUNT(DISTINCT source_term) AS terms, COUNT(DISTINCT asset_id) AS glossaries FROM t ${langFilter}`,
    ).get(...p());

    const conflicts = parse(all(
      `SELECT source_term, context, lang, json_group_array(DISTINCT target_term) AS targets,
              json_group_array(DISTINCT asset_id) AS asset_ids
       FROM t ${langFilter} GROUP BY source_term, context, lang
       HAVING COUNT(DISTINCT target_term) > 1 ORDER BY source_term, lang`,
    ), 'targets', 'asset_ids');

    const ambiguous = parse(all(
      `SELECT lower(source_term) AS term, context, lang,
              json_group_array(DISTINCT source_term) AS sources,
              json_group_array(DISTINCT target_term) AS targets,
              json_group_array(DISTINCT asset_id) AS asset_ids
       FROM t ${langFilter} GROUP BY lower(source_term), context, lang
       HAVING COUNT(DISTINCT source_term) > 1 AND COUNT(DISTINCT target_term) > 1
       ORDER BY term, lang`,
    ), 'sources', 'targets', 'asset_ids');

    const contextVariants = parse(all(
      `SELECT source_term, lang, json_group_array(DISTINCT context) AS contexts,
              json_group_array(DISTINCT target_term) AS targets
       FROM t ${langFilter} GROUP BY source_term, lang
       HAVING COUNT(DISTINCT context) > 1 AND COUNT(DISTINCT target_term) > 1
       ORDER BY source_term, lang`,
    ), 'contexts', 'targets');

    // A gap: the term (with its context) has an approved translation in at least
    // one target language but not in this one.
    const gapRows = this.db.prepare(
      `${cte}, keys AS (SELECT DISTINCT source_term, context FROM t),
       -- only languages that have at least one glossary are in scope
       langs AS (SELECT DISTINCT language_id, lang AS code FROM t WHERE lang <> 'en' ${language ? 'AND lang = ?' : ''})
       SELECT k.source_term, k.context, g.code AS lang
       FROM keys k CROSS JOIN langs g
       WHERE NOT EXISTS (SELECT 1 FROM t WHERE t.source_term = k.source_term AND t.context = k.context AND t.language_id = g.language_id)
       ORDER BY g.code, k.source_term`,
    ).all(...vis.params, ...(language ? [language] : []));
    const gapsByLanguage = {};
    for (const g of gapRows) gapsByLanguage[g.lang] = (gapsByLanguage[g.lang] ?? 0) + 1;

    return {
      termPairs: totals.pairs,
      sourceTerms: totals.terms,
      glossaries: totals.glossaries,
      counts: {
        conflicts: conflicts.length,
        ambiguous: ambiguous.length,
        contextVariants: contextVariants.length,
        coverageGaps: gapRows.length,
      },
      gapsByLanguage,
      conflicts: conflicts.slice(0, cap),
      ambiguous: ambiguous.slice(0, cap),
      contextVariants: contextVariants.slice(0, cap),
      coverageGaps: gapRows.slice(0, cap),
    };
  }

  // ------------------------------------------------------- preservation
  /**
   * Fixity check: re-read every stored version from Git and compare its SHA-256
   * with the checksum recorded at upload. Also checks the search index and
   * version counters, and runs `git fsck` on the store.
   */
  verifyFixity(user) {
    if (user) this.#requirePerm(user, 'audit.read');
    const t0 = performance.now();
    const versions = this.db.prepare(
      `SELECT v.asset_id, v.version_no, v.commit_hash, v.sha256, a.store_path
       FROM asset_version v JOIN asset a ON a.asset_id = v.asset_id ORDER BY v.asset_id, v.version_no`,
    ).all();
    const problems = [];
    // One `git cat-file --batch` process reads every version, instead of one process per file.
    const specs = versions.map((v) => `${v.commit_hash}:${v.store_path}`);
    let blobs;
    try {
      blobs = this.store.readMany(specs);
    } catch {
      // A corrupt object can make the batch reader abort; fall back to one read
      // per version so the report says exactly which versions are damaged.
      blobs = specs.map((s) => {
        const i = s.indexOf(':');
        try { return this.store.show(s.slice(0, i), s.slice(i + 1)); } catch { return null; }
      });
    }
    versions.forEach((v, i) => {
      const buf = blobs[i];
      if (!buf) problems.push({ asset_id: v.asset_id, version_no: v.version_no, problem: 'unreadable or missing in store' });
      else if (sha256(buf) !== v.sha256) problems.push({ asset_id: v.asset_id, version_no: v.version_no, problem: 'checksum mismatch' });
    });
    const missingIndex = this.db.prepare(
      'SELECT a.asset_id FROM asset a LEFT JOIN asset_fts f ON f.rowid = a.asset_id WHERE f.rowid IS NULL',
    ).all();
    for (const r of missingIndex) problems.push({ asset_id: r.asset_id, problem: 'missing from search index' });
    const badCounter = this.db.prepare(
      `SELECT a.asset_id FROM asset a
       WHERE a.current_version <> (SELECT MAX(version_no) FROM asset_version v WHERE v.asset_id = a.asset_id)`,
    ).all();
    for (const r of badCounter) problems.push({ asset_id: r.asset_id, problem: 'current_version out of sync' });
    if (!versions.length) problems.push({ problem: 'archive is empty: no stored versions to verify' });
    let fsck = 'ok';
    try { this.store.git(['fsck', '--no-progress', '--no-dangling']); } catch (err) { fsck = String(err.stderr || err.message).trim(); }
    if (fsck !== 'ok') problems.push({ problem: `git fsck: ${fsck}` });

    const report = {
      checked_at: new Date().toISOString(),
      versions_checked: versions.length,
      assets: this.db.prepare('SELECT COUNT(*) AS n FROM asset').get().n,
      problems,
      ok: problems.length === 0,
      git_fsck: fsck,
      seconds: Number(((performance.now() - t0) / 1000).toFixed(1)),
    };
    this.audit(user?.user_id ?? null, 'fixity_check', null,
      `${report.versions_checked} versions, ${problems.length} problems`);
    return report;
  }

  // ------------------------------------------------------------ reads
  #visibleAsset(assetId, user) {
    const a = this.db.prepare('SELECT * FROM asset WHERE asset_id = ?').get(assetId);
    // Hidden and missing assets both return 404, so restricted titles don't leak.
    if (!a || !this.visibleClasses(user).includes(a.classification)) {
      if (a) this.audit(user.user_id, 'denied', a.asset_id, 'read');
      throw new HttpError(404, 'Asset not found');
    }
    return a;
  }

  getAsset(assetId, user) {
    this.#visibleAsset(assetId, user);
    const a = this.db.prepare(
      `SELECT a.asset_id, a.title, a.classification, a.store_path, a.file_ext, a.source_ref,
              a.current_version, a.created_at, a.updated_at,
              l.code AS language, l.name AS language_name, t.code AS type, t.name AS type_name,
              g.slug AS game, g.name AS game_name, g.license AS game_license
       FROM asset a JOIN language l ON l.language_id = a.language_id
       JOIN asset_type t ON t.asset_type_id = a.asset_type_id
       LEFT JOIN game g ON g.game_id = a.game_id WHERE a.asset_id = ?`,
    ).get(assetId);
    a.tags = this.db.prepare(
      'SELECT t.name FROM asset_tag at JOIN tag t ON t.tag_id = at.tag_id WHERE at.asset_id = ? ORDER BY t.name',
    ).all(assetId).map((r) => r.name);
    a.versions = this.db.prepare(
      `SELECT v.version_no, v.commit_hash, v.size_bytes, v.sha256, v.note, v.created_at, u.display_name AS author
       FROM asset_version v LEFT JOIN user u ON u.user_id = v.created_by
       WHERE v.asset_id = ? ORDER BY v.version_no DESC`,
    ).all(assetId);
    if (a.classification === 'restricted') this.audit(user.user_id, 'view_restricted', assetId, null);
    return a;
  }

  content(assetId, versionNo, user) {
    const a = this.#visibleAsset(assetId, user);
    const v = this.db.prepare('SELECT * FROM asset_version WHERE asset_id = ? AND version_no = ?')
      .get(a.asset_id, versionNo ?? a.current_version);
    if (!v) throw new HttpError(404, 'Version not found');
    const buf = this.store.show(v.commit_hash, a.store_path);
    return { buf, ext: a.file_ext, path: a.store_path, version: v.version_no, fixityOk: sha256(buf) === v.sha256 };
  }

  diff(assetId, fromNo, toNo, user) {
    const a = this.#visibleAsset(assetId, user);
    const get = (n) => this.db.prepare('SELECT commit_hash FROM asset_version WHERE asset_id = ? AND version_no = ?').get(a.asset_id, n);
    const from = get(fromNo);
    const to = get(toNo);
    if (!from || !to) throw new HttpError(404, 'Version not found');
    return this.store.diff(from.commit_hash, to.commit_hash, a.store_path);
  }

  /**
   * Search with optional filters. Terms of 3+ characters use the FTS5 trigram
   * index (ranked by bm25); 1-2 character terms (common in Japanese) fall back to
   * LIKE on the indexed text, because trigram MATCH needs at least 3 characters.
   */
  search({ q = '', language, type, game, classification, limit = 25, offset = 0 } = {}, user) {
    const classes = this.visibleClasses(user);
    if (!classes.length) return { total: 0, results: [] };
    const where = [`a.classification IN (${classes.map(() => '?').join(',')})`];
    const params = [...classes];
    if (language) { where.push('l.code = ?'); params.push(language); }
    if (type) { where.push('t.code = ?'); params.push(type); }
    if (game) { where.push('g.slug = ?'); params.push(game); }
    if (classification) { where.push('a.classification = ?'); params.push(classification); }

    const terms = String(q).trim().split(/\s+/).filter(Boolean);
    const long = terms.filter((t) => [...t].length >= 3);
    const short = terms.filter((t) => [...t].length < 3);
    const ftsParams = [];
    if (long.length) {
      where.push('asset_fts MATCH ?');
      ftsParams.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' '));
    }
    for (const t of short) {
      where.push("(asset_fts.title LIKE ? ESCAPE '\\' OR asset_fts.body LIKE ? ESCAPE '\\')");
      const like = `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      ftsParams.push(like, like);
    }

    const from = `asset a
      JOIN asset_fts ON asset_fts.rowid = a.asset_id
      JOIN language l ON l.language_id = a.language_id
      JOIN asset_type t ON t.asset_type_id = a.asset_type_id
      LEFT JOIN game g ON g.game_id = a.game_id`;
    const whereSql = where.join(' AND ');
    // Filter params come before the FTS params in the WHERE clause order.
    const allParams = [...params, ...ftsParams];

    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${whereSql}`).get(...allParams).n;
    const snippet = long.length
      ? "snippet(asset_fts, 1, char(2), char(3), '…', 48)"
      : 'substr(asset_fts.body, 1, 160)';
    const order = long.length ? 'bm25(asset_fts, 10.0, 1.0, 5.0)' : 'a.title';
    const rows = this.db.prepare(
      `SELECT a.asset_id, a.title, a.classification, a.current_version, a.updated_at,
              l.code AS language, t.code AS type, t.name AS type_name, g.slug AS game, g.name AS game_name,
              asset_fts.tags AS tags, ${snippet} AS snippet, asset_fts.body AS _body
       FROM ${from} WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).all(...allParams, Math.min(Number(limit) || 25, 100), Number(offset) || 0);

    for (const r of rows) {
      if (!long.length && short.length) r.snippet = likeSnippet(r._body, short[0]);
      delete r._body;
    }
    return { total, results: rows };
  }

  stats(user) {
    const classes = this.visibleClasses(user);
    const inList = classes.map(() => '?').join(',') || "''";
    const by = (col, join) => this.db.prepare(
      `SELECT ${col} AS key, COUNT(*) AS n FROM asset a ${join} WHERE a.classification IN (${inList}) GROUP BY ${col} ORDER BY n DESC`,
    ).all(...classes);
    return {
      assets: by("'all'", '')[0]?.n ?? 0,
      byLanguage: by('l.code', 'JOIN language l ON l.language_id = a.language_id'),
      byType: by('t.code', 'JOIN asset_type t ON t.asset_type_id = a.asset_type_id'),
      byGame: by('g.slug', 'LEFT JOIN game g ON g.game_id = a.game_id'),
      versions: this.db.prepare('SELECT COUNT(*) AS n FROM asset_version').get().n,
      commits: this.store.commitCount(),
    };
  }
}

function likeSnippet(body, term) {
  const i = body.toLowerCase().indexOf(term.toLowerCase());
  if (i < 0) return body.slice(0, 160);
  const start = Math.max(0, i - 60);
  return `${start ? '…' : ''}${body.slice(start, i)}\u0002${body.slice(i, i + term.length)}\u0003${body.slice(i + term.length, i + term.length + 80)}…`;
}
