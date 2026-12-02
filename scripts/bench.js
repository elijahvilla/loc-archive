// Compare FTS5 (trigram) MATCH against a LIKE '%term%' table scan on the seeded archive.
//   npm run bench
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.LOC_DB ?? 'data/archive.db', { readOnly: true });
const TERMS = ['castle', 'Konrad', 'Schwert', 'château', 'invoquer', 'エルフ', 'ドラゴン', 'Gnu', 'multiplayer', 'escudo'];
const RUNS = 30;

const fts = db.prepare("SELECT COUNT(*) AS n FROM asset_fts WHERE asset_fts MATCH ?");
const ftsRanked = db.prepare("SELECT rowid FROM asset_fts WHERE asset_fts MATCH ? ORDER BY bm25(asset_fts) LIMIT 20");
const like = db.prepare("SELECT COUNT(*) AS n FROM asset_fts WHERE body LIKE ? OR title LIKE ?");

const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
function time(fn) {
  fn(); // warm-up
  const xs = [];
  for (let i = 0; i < RUNS; i++) { const t = performance.now(); fn(); xs.push(performance.now() - t); }
  return median(xs);
}

const { files, bytes } = db.prepare('SELECT COUNT(*) AS files, SUM(length(body)) AS bytes FROM asset_fts').get();
console.log(`Corpus: ${files} files, ${(bytes / 1e6).toFixed(1)} MB of indexed text. Median of ${RUNS} runs.\n`);
console.log('term'.padEnd(14), 'hits'.padStart(6), 'FTS5 ms'.padStart(9), 'FTS5 top20'.padStart(11), 'LIKE ms'.padStart(9), 'speed-up'.padStart(9));

const rows = [];
for (const t of TERMS) {
  const q = `"${t}"`;
  const hits = fts.get(q).n;
  const likeHits = like.get(`%${t}%`, `%${t}%`).n;
  const a = time(() => fts.get(q));
  const r = time(() => ftsRanked.all(q));
  const b = time(() => like.get(`%${t}%`, `%${t}%`));
  rows.push({ t, a, b });
  console.log(t.padEnd(14), String(hits).padStart(6), a.toFixed(2).padStart(9), r.toFixed(2).padStart(11), b.toFixed(2).padStart(9), `${(b / a).toFixed(0)}x`.padStart(9),
    hits !== likeHits ? `  (LIKE found ${likeHits}: LIKE is case-sensitive for non-ASCII and has no accent folding)` : '');
}
const avg = (k) => rows.reduce((s, r) => s + r[k], 0) / rows.length;
console.log(`\nAverage: FTS5 ${avg('a').toFixed(2)} ms vs LIKE ${avg('b').toFixed(2)} ms (${(avg('b') / avg('a')).toFixed(0)}x faster)`);
