// Archive service: metadata in SQLite, bytes in the Git store, search in FTS5.
// The database and the Git store are kept consistent: version rows are written
// inside a transaction that only commits after the Git commit succeeds.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { openDb, tx } from './db.js';
import { GitStore } from './store.js';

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
    this.db.prepare('INSERT INTO asset_fts (rowid, title, body, tags) VALUES (?, ?, ?, ?)')
      .run(id, n.title, extractText(n.ext, n.content.toString('utf8')), n.tags.join(' '));
    return id;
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
        this.db.prepare('UPDATE asset_fts SET body = ? WHERE rowid = ?').run(extractText(a.file_ext, buf.toString('utf8')), a.asset_id);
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
