import express from 'express';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Archive, HttpError } from './archive.js';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const CONTENT_TYPES = { csv: 'text/csv', json: 'application/json', md: 'text/markdown', txt: 'text/plain', po: 'text/plain' };

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

export function createApp(archive) {
  const app = express();
  const sessions = new Map(); // sid -> { userId, expires }
  const loginFailures = new Map(); // "ip|username" -> { count, first }

  // Drop expired sessions and stale failure counters every 10 minutes.
  setInterval(() => {
    const now = Date.now();
    for (const [sid, s] of sessions) if (s.expires < now) sessions.delete(sid);
    for (const [k, f] of loginFailures) if (now - f.first > LOGIN_WINDOW_MS) loginFailures.delete(k);
  }, 10 * 60 * 1000).unref();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Confidential content must not linger in shared browser caches.
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '10mb' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  const sidFrom = (req) => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];

  function auth(req, _res, next) {
    const sid = sidFrom(req);
    const s = sid && sessions.get(sid);
    if (!s || s.expires < Date.now()) {
      if (sid) sessions.delete(sid);
      throw new HttpError(401, 'Please sign in');
    }
    const user = archive.getUser(s.userId);
    if (!user?.active) throw new HttpError(401, 'Please sign in');
    req.user = user;
    next();
  }

  const need = (perm) => (req, _res, next) => {
    if (!req.user.permissions.includes(perm)) {
      archive.audit(req.user.user_id, 'denied', null, perm);
      throw new HttpError(403, `Your role (${req.user.role}) cannot ${perm}`);
    }
    next();
  };

  const decode = (b64) => {
    if (typeof b64 !== 'string' || !b64) throw new HttpError(400, 'contentBase64 is required');
    return Buffer.from(b64, 'base64');
  };

  // ---------------------------------------------------------------- auth
  app.post('/api/login', (req, res) => {
    const { username, password } = req.body ?? {};
    const key = `${req.ip}|${String(username ?? '').toLowerCase()}`;
    const f = loginFailures.get(key);
    if (f && f.count >= LOGIN_MAX_FAILURES && Date.now() - f.first < LOGIN_WINDOW_MS) {
      const mins = Math.ceil((LOGIN_WINDOW_MS - (Date.now() - f.first)) / 60000);
      res.setHeader('Retry-After', String(mins * 60));
      throw new HttpError(429, `Too many failed sign-ins. Try again in ${mins} min.`);
    }
    const user = archive.authenticate(String(username ?? ''), String(password ?? ''));
    if (!user) {
      if (!f || Date.now() - f.first >= LOGIN_WINDOW_MS) loginFailures.set(key, { count: 1, first: Date.now() });
      else f.count++;
      throw new HttpError(401, 'Wrong username or password');
    }
    loginFailures.delete(key);
    const sid = randomBytes(32).toString('hex');
    sessions.set(sid, { userId: user.user_id, expires: Date.now() + SESSION_TTL_MS });
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`);
    res.json(user);
  });

  app.post('/api/logout', (req, res) => {
    const sid = sidFrom(req);
    if (sid) sessions.delete(sid);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  app.get('/api/me', auth, (req, res) => res.json(req.user));
  app.get('/api/meta', auth, (_req, res) => res.json(archive.meta()));
  app.get('/api/stats', auth, (req, res) => res.json(archive.stats(req.user)));

  // -------------------------------------------------------------- assets
  app.get('/api/search', auth, (req, res) => {
    const { q, language, type, game, classification, limit, offset } = req.query;
    res.json(archive.search({ q, language, type, game, classification, limit, offset }, req.user));
  });

  app.get('/api/assets/:id', auth, (req, res) => res.json(archive.getAsset(Number(req.params.id), req.user)));

  app.get('/api/assets/:id/content', auth, (req, res) => {
    const version = req.query.version ? Number(req.query.version) : undefined;
    const c = archive.content(Number(req.params.id), version, req.user);
    res.setHeader('Content-Type', `${CONTENT_TYPES[c.ext] ?? 'text/plain'}; charset=utf-8`);
    res.setHeader('X-Fixity', c.fixityOk ? 'ok' : 'MISMATCH');
    if (req.query.download) {
      res.setHeader('Content-Disposition', `attachment; filename="${c.path.split('/').pop()}"`);
    }
    res.send(c.buf);
  });

  app.get('/api/assets/:id/diff', auth, (req, res) => {
    res.type('text/plain').send(archive.diff(Number(req.params.id), Number(req.query.from), Number(req.query.to), req.user));
  });

  // Body: { title, language, type, game?, classification?, tags?[], filename, contentBase64 }
  app.post('/api/assets', auth, need('asset.upload'), (req, res) => {
    const b = req.body ?? {};
    const ext = String(b.filename ?? '').split('.').pop();
    const asset = archive.createAsset({
      title: b.title, language: b.language, type: b.type, game: b.game,
      classification: b.classification, tags: b.tags, ext, sourceRef: b.sourceRef ?? b.filename,
      content: decode(b.contentBase64), note: b.note,
    }, req.user);
    res.status(201).json(asset);
  });

  // Body: { contentBase64, note? }
  app.post('/api/assets/:id/versions', auth, need('asset.version'), (req, res) => {
    const b = req.body ?? {};
    res.status(201).json(archive.addVersion(Number(req.params.id), { content: decode(b.contentBase64), note: b.note }, req.user));
  });

  // Body: { version }
  app.post('/api/assets/:id/restore', auth, need('asset.version'), (req, res) => {
    res.status(201).json(archive.restoreVersion(Number(req.params.id), Number(req.body?.version), req.user));
  });

  // Body: any of { title, tags, classification }
  app.patch('/api/assets/:id', auth, need('asset.edit'), (req, res) => {
    const { title, tags, classification } = req.body ?? {};
    res.json(archive.updateMetadata(Number(req.params.id), { title, tags, classification }, req.user));
  });

  // ---------------------------------------------------------------- terms
  app.get('/api/terms', auth, (req, res) => {
    res.json(archive.terms({ q: req.query.q, language: req.query.language, limit: req.query.limit }, req.user));
  });
  app.get("/api/terms/report", auth, (req, res) => {
    res.json(archive.termReport({ language: req.query.language, limit: req.query.limit }, req.user));
  });

  // --------------------------------------------------------------- admin
  app.post('/api/admin/fixity', auth, need('audit.read'), (req, res) => res.json(archive.verifyFixity(req.user)));
  app.get('/api/users', auth, need('user.manage'), (_req, res) => res.json(archive.listUsers()));
  app.patch('/api/users/:id', auth, need('user.manage'), (req, res) => {
    res.json(archive.setRole(req.user, Number(req.params.id), req.body?.role));
  });
  app.get('/api/audit', auth, need('audit.read'), (_req, res) => res.json(archive.auditLog()));

  // -------------------------------------------------------------- errors
  app.use((err, _req, res, _next) => {
    const status = err.status ?? (err.type === 'entity.too.large' ? 413 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Internal error' : err.message });
  });

  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const archive = new Archive({
    dbPath: process.env.LOC_DB ?? 'data/archive.db',
    storeDir: process.env.LOC_STORE ?? 'data/store',
  });
  const port = Number(process.env.PORT ?? 3000);
  createApp(archive).listen(port, '127.0.0.1', () => {
    console.log(`loc-archive running at http://localhost:${port}`);
  });
}
