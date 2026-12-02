// Download open-source game translation files (.po) into data/raw/.
// Sources are pinned to the current upstream commit and recorded in
// data/raw/SOURCES.json so the seed data is reproducible.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LANGS = ['ja', 'fr', 'es', 'de'];

const REPOS = {
  wesnoth: { repo: 'wesnoth/wesnoth', path: (domain, lang) => `po/${domain}/${lang}.po` },
  supertuxkart: { repo: 'supertuxkart/stk-code', path: (_domain, lang) => `data/po/${lang}.po` },
};

// domain -> how its strings are used when generating reference files
export const SOURCES = [
  { game: 'wesnoth', domain: 'wesnoth-lib', kind: 'ui_strings' },
  { game: 'wesnoth', domain: 'wesnoth-editor', kind: 'ui_strings' },
  { game: 'wesnoth', domain: 'wesnoth-units', kind: 'glossary' },
  { game: 'wesnoth', domain: 'wesnoth-help', kind: 'glossary' },
  { game: 'wesnoth', domain: 'wesnoth-tutorial', kind: 'script_excerpt', campaign: 'Tutorial' },
  { game: 'wesnoth', domain: 'wesnoth-httt', kind: 'script_excerpt', campaign: 'Heir to the Throne' },
  { game: 'wesnoth', domain: 'wesnoth-tsg', kind: 'script_excerpt', campaign: 'The South Guard' },
  { game: 'wesnoth', domain: 'wesnoth-sota', kind: 'script_excerpt', campaign: 'Secrets of the Ancients' },
  { game: 'supertuxkart', domain: 'stk', kind: 'ui_strings' },
];

async function headSha(repo) {
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/master`, {
    headers: { Accept: 'application/vnd.github.sha', 'User-Agent': 'loc-archive-fetch' },
  });
  if (!res.ok) throw new Error(`Could not resolve ${repo} master: HTTP ${res.status}`);
  return (await res.text()).trim();
}

async function main() {
  const shas = {};
  for (const [game, { repo }] of Object.entries(REPOS)) shas[game] = await headSha(repo);

  const manifest = { fetched_at: new Date().toISOString(), repos: {}, files: [] };
  for (const [game, { repo }] of Object.entries(REPOS)) manifest.repos[game] = { repo, commit: shas[game] };

  for (const src of SOURCES) {
    const { repo, path } = REPOS[src.game];
    for (const lang of LANGS) {
      const url = `https://raw.githubusercontent.com/${repo}/${shas[src.game]}/${path(src.domain, lang)}`;
      const res = await fetch(url);
      if (!res.ok) { console.warn(`skip ${src.domain}/${lang}: HTTP ${res.status}`); continue; }
      const text = await res.text();
      const dir = join('data', 'raw', src.domain);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${lang}.po`), text);
      manifest.files.push({ domain: src.domain, lang, url, bytes: Buffer.byteLength(text) });
      console.log(`${src.domain}/${lang}.po  ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
    }
  }
  writeFileSync(join('data', 'raw', 'SOURCES.json'), JSON.stringify(manifest, null, 2));
  console.log(`\n${manifest.files.length} files saved to data/raw (manifest: data/raw/SOURCES.json)`);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('fetch-sources.js')) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
