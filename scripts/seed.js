// Build the sample archive from the open-source translations in data/raw/.
//
//   npm run seed            -> rebuild data/archive.db and data/store from scratch
//
// Each .po file is split into reference files the way a localization team keeps
// them: glossaries (approved term pairs), UI-string sheets grouped by source file,
// and bilingual script excerpts per scenario. English source versions are
// generated too, giving 5 languages (EN/JA/FR/ES/DE). Everything is imported
// through the same Archive service the web app uses, as one Git commit.
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parsePo, isTranslated } from '../src/po.js';
import { Archive } from '../src/archive.js';
import { SOURCES, LANGS } from './fetch-sources.js';

const DB = process.env.LOC_DB ?? 'data/archive.db';
const STORE = process.env.LOC_STORE ?? 'data/store';
const LANG_NAMES = { en: 'English', ja: 'Japanese', fr: 'French', es: 'Spanish', de: 'German' };
const CHUNK = { glossary: 60, ui_strings: 50, script_excerpt: 40 };
const MIN_GROUP = 8;           // smaller groups are merged into their parent folder
const RESTRICTED_CAMPAIGN = 'The South Guard'; // simulates confidential pre-release material

export const DEMO_USERS = [
  { username: 'admin', displayName: 'Archive Admin', password: 'admin-demo-2026', role: 'admin' },
  { username: 'editor', displayName: 'Localization Editor', password: 'editor-demo-2026', role: 'editor' },
  { username: 'vendor', displayName: 'Vendor Translator', password: 'vendor-demo-2026', role: 'viewer' },
];

// ------------------------------------------------------------------ helpers
const words = (s) => s.trim().split(/\s+/).length;
const isTerm = (s) => words(s) <= 4 && s.length <= 40 && !/[.!?:;,…]$/.test(s.trim()) && !/[\n{}<>%$]/.test(s);
const pretty = (s) => s.replace(/\.[a-z]+$/i, '').replace(/^\d+[a-z]?_/, (m) => `${m.slice(0, -1)} `).replace(/_/g, ' ');
const csvCell = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const keyOf = (e) => `${e.ctx ?? ''}\u0004${e.id}`;

// Wesnoth marks variants inside msgid, e.g. "female^cures". Move that marker to the context.
function splitVariantPrefix(e) {
  const m = /^([a-z_]+(?:\+[a-z_]+)*)\^(.+)$/s.exec(e.id); // "female^x", "race+female^x"
  return m ? { ...e, ctx: e.ctx ? `${e.ctx}; ${m[1]}` : m[1], id: m[2] } : e;
}

function refPath(e) {
  if (e.refs.length) return e.refs[0].replace(/:\d+$/, '');
  const m = e.comments.map((c) => /I18N:\s*(\S+)/.exec(c)?.[1]).find(Boolean);
  return m ? m.replace(/^(\.\.\/)+/, '') : 'unreferenced';
}

/** Decide which reference file (group) a source string belongs to. */
function classify(src, e) {
  const path = refPath(e);
  const parts = path.split('/');
  if (src.kind === 'script_excerpt') {
    if (words(e.id) < 4) return null; // menu labels and names are not dialogue
    const file = parts.at(-1);
    const where = parts.includes('scenarios') ? pretty(file) : `${pretty(parts.at(-2) ?? '')} ${pretty(file)}`.trim();
    return { type: 'script_excerpt', key: `${src.domain}:${path}`, parent: `${src.domain}:campaign`, title: `${src.campaign} — ${where}`, parentTitle: `${src.campaign} — Misc. dialogue` };
  }
  if (src.kind === 'glossary') {
    if (!isTerm(e.id)) return null;
    let section;
    if (src.domain === 'wesnoth-help') section = pretty(parts.at(-1));
    else if (parts[1] === 'core' && parts[2] === 'units') section = `Units — ${pretty(parts[3] ?? 'Misc')}`;
    else if (parts[1] === 'campaigns') section = `Campaign units — ${pretty(parts[2])}`;
    else section = pretty(parts.at(-1));
    const title = `${src.domain === 'wesnoth-help' ? 'Game terms' : 'Unit names'}: ${section}`;
    return { type: 'glossary', key: `${src.domain}:${section}`, parent: `${src.domain}:all`, title, parentTitle: src.domain === 'wesnoth-help' ? 'Game terms: Misc.' : 'Unit names: Misc.' };
  }
  // ui_strings domains. SuperTuxKart content names (karts, tracks) become a glossary.
  if (src.game === 'supertuxkart' && path.startsWith('stk-assets/')) {
    if (!isTerm(e.id)) return null;
    const cat = pretty(parts[1] ?? 'content');
    return { type: 'glossary', key: `stk:${cat}`, parent: 'stk:content', title: `SuperTuxKart names: ${cat}`, parentTitle: 'SuperTuxKart names: Misc.' };
  }
  const dir = parts.slice(0, -1).join('/') || 'root';
  const label = src.domain === 'stk' ? 'SuperTuxKart' : src.domain === 'wesnoth-editor' ? 'Wesnoth editor' : 'Wesnoth';
  return { type: 'ui_strings', key: `${src.domain}:${path}`, parent: `${src.domain}:${dir}`, title: `${label} UI: ${parts.at(-1)}`, parentTitle: `${label} UI: ${dir}/*` };
}

// ------------------------------------------------------------------ renderers
function renderGlossary(lang, items, meta) {
  if (lang === 'en') {
    return ['term_en,context,source_ref', ...items.map((i) => [i.id, i.ctx ?? '', i.ref].map(csvCell).join(','))].join('\n') + '\n';
  }
  return [`term_en,term_${lang},context,source_ref`, ...items.map((i) => [i.id, i.str, i.ctx ?? '', i.ref].map(csvCell).join(','))].join('\n') + '\n';
}

function renderUi(lang, items, meta) {
  return JSON.stringify({
    game: meta.gameName,
    source_file: meta.sourceRef,
    language: lang,
    strings: items.map((i) => ({ context: i.ctx ?? undefined, source: i.id, ...(lang === 'en' ? {} : { target: i.str }) })),
  }, null, 2) + '\n';
}

function renderScript(lang, items, meta) {
  const head = [
    `# ${meta.title}`,
    '',
    `- **Language:** ${LANG_NAMES[lang]} (${lang})${lang === 'en' ? ' — source text' : ''}`,
    `- **Game:** ${meta.gameName}`,
    `- **Upstream source:** \`${meta.sourceRef}\``,
    `- **License:** ${meta.license}`,
  ];
  const body = items.map((i, n) => {
    const lines = [`## Line ${n + 1}`, '', `**EN:** ${i.id.replace(/\n+/g, ' ')}`];
    if (lang !== 'en') lines.push('', `**${lang.toUpperCase()}:** ${i.str.replace(/\n+/g, ' ')}`);
    return lines.join('\n');
  });
  return [head.join('\n'), ...body].join('\n\n') + '\n';
}

const RENDER = {
  glossary: { ext: 'csv', fn: renderGlossary },
  ui_strings: { ext: 'json', fn: renderUi },
  script_excerpt: { ext: 'md', fn: renderScript },
};

// ------------------------------------------------------------------ build
export function buildItems(rawDir = 'data/raw') {
  const games = { wesnoth: { name: 'Battle for Wesnoth', license: 'GPL-2.0-or-later' }, supertuxkart: { name: 'SuperTuxKart', license: 'GPL-3.0-or-later' } };
  const items = [];

  for (const src of SOURCES) {
    // 1. Parse every language, keyed by (context, source string).
    const perLang = {};
    for (const lang of LANGS) {
      const file = join(rawDir, src.domain, `${lang}.po`);
      if (!existsSync(file)) continue;
      perLang[lang] = new Map(parsePo(readFileSync(file, 'utf8')).filter(isTranslated).map(splitVariantPrefix).map((e) => [keyOf(e), e]));
    }
    // 2. Union of source strings in upstream order, each assigned to a group.
    const order = new Map();
    for (const m of Object.values(perLang)) for (const [k, e] of m) if (!order.has(k)) order.set(k, e);
    const groups = new Map();
    const assigned = [];
    for (const [k, e] of order) {
      const g = classify(src, e);
      if (!g) continue;
      assigned.push([k, e, g]);
      groups.set(g.key, (groups.get(g.key) ?? 0) + 1);
    }
    // 3. Merge tiny groups into their parent so files are worth opening.
    const final = new Map();
    for (const [k, e, g] of assigned) {
      const small = groups.get(g.key) < MIN_GROUP;
      const key = small ? g.parent : g.key;
      if (!final.has(key)) final.set(key, { ...g, key, title: small ? g.parentTitle : g.title, sourceRef: small ? `${src.domain} (several files)` : refPath(e), keys: [] });
      final.get(key).keys.push([k, e]);
    }
    // 4. Chunk and render each group for EN plus each target language.
    for (const g of final.values()) {
      const { ext, fn } = RENDER[g.type];
      const size = CHUNK[g.type];
      const parts = Math.ceil(g.keys.length / size);
      for (let p = 0; p < parts; p++) {
        const slice = g.keys.slice(p * size, (p + 1) * size);
        const partTitle = parts > 1 ? `${g.title} (part ${p + 1} of ${parts})` : g.title;
        const restricted = src.campaign === RESTRICTED_CAMPAIGN;
        for (const lang of ['en', ...LANGS]) {
          const rows = slice
            .map(([k, e]) => {
              const t = lang === 'en' ? e : perLang[lang]?.get(k);
              return t ? { id: e.id, str: t.str, ctx: e.ctx, ref: refPath(e) } : null;
            })
            .filter(Boolean);
          if (rows.length < (lang === 'en' ? 1 : Math.ceil(slice.length / 2))) continue; // skip mostly-untranslated chunks
          const meta = { title: `${partTitle} (${lang.toUpperCase()})`, gameName: games[src.game].name, license: games[src.game].license, sourceRef: g.sourceRef };
          const tags = [src.game, src.domain, g.type, ...(src.campaign ? [src.campaign] : []), ...(restricted ? ['pre-release-sim'] : [])];
          items.push({
            title: meta.title,
            language: lang,
            type: g.type,
            game: src.game,
            classification: restricted ? 'restricted' : 'internal',
            tags,
            ext,
            sourceRef: g.sourceRef,
            content: fn(lang, rows, meta),
          });
        }
      }
    }
  }
  return items;
}

async function main() {
  if (!existsSync('data/raw/SOURCES.json')) {
    console.error('No source files found. Run `npm run fetch` first.');
    process.exit(1);
  }
  rmSync(DB, { force: true });
  rmSync(`${DB}-wal`, { force: true });
  rmSync(`${DB}-shm`, { force: true });
  rmSync(STORE, { recursive: true, force: true });

  const t0 = performance.now();
  const archive = new Archive({ dbPath: DB, storeDir: STORE });
  const users = DEMO_USERS.map((u) => archive.createUser(u));
  const admin = users[0];

  const items = buildItems();
  const { ids, commit } = archive.importBatch(items, admin, `Seed import: ${items.length} reference files from Wesnoth and SuperTuxKart translations`);
  const stats = archive.stats(admin);
  archive.close();

  console.log(`Imported ${ids.length} assets in one commit ${commit.slice(0, 10)} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  console.log('By language:', stats.byLanguage.map((r) => `${r.key}=${r.n}`).join('  '));
  console.log('By type:    ', stats.byType.map((r) => `${r.key}=${r.n}`).join('  '));
  console.log('By game:    ', stats.byGame.map((r) => `${r.key}=${r.n}`).join('  '));
  console.log('Restricted (simulated pre-release):', items.filter((i) => i.classification === 'restricted').length);
  const archive2 = new Archive({ dbPath: DB, storeDir: STORE });
  const report = archive2.termReport({ limit: 1 }, archive2.getUser(admin.user_id));
  archive2.close();
  console.log(`Glossary index: ${report.termPairs} term pairs for ${report.sourceTerms} English terms. QA: ${report.counts.conflicts} conflicts, ${report.counts.ambiguous} ambiguous, ${report.counts.contextVariants} context variants, ${report.counts.coverageGaps} coverage gaps ${JSON.stringify(report.gapsByLanguage)}`);
  console.log('\nDemo logins:');
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(7)} ${u.username} / ${u.password}`);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/seed.js')) main();
