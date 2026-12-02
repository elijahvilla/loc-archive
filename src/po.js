// Minimal gettext .po parser: enough for msgctxt / msgid / msgid_plural /
// msgstr / msgstr[n], reference (#:), flag (#,) and extracted (#.) comments.

const ESCAPES = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
const unescape = (s) => s.replace(/\\(.)/g, (_, c) => ESCAPES[c] ?? c);

export function parsePo(text) {
  const raw = [];
  let e = null;
  let field = null;

  const flush = () => {
    if (e && e.msgid !== undefined) raw.push(e);
    e = null;
    field = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') { flush(); continue; }
    if (line.startsWith('#~')) continue; // obsolete entry
    // A new keyword after a msgstr means a new entry even without a blank line.
    if (e && field?.startsWith('msgstr') && /^(#|msgctxt|msgid )/.test(line)) flush();
    e ??= { refs: [], flags: [], comments: [] };

    if (line.startsWith('#:')) { e.refs.push(...line.slice(2).trim().split(/\s+/).filter(Boolean)); continue; }
    if (line.startsWith('#,')) { e.flags.push(...line.slice(2).split(',').map((s) => s.trim()).filter(Boolean)); continue; }
    if (line.startsWith('#.')) { e.comments.push(line.slice(2).trim()); continue; }
    if (line.startsWith('#')) continue;

    const m = line.match(/^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)\s+"(.*)"$/);
    if (m) { field = m[1]; e[field] = unescape(m[2]); continue; }
    if (line.startsWith('"') && line.endsWith('"') && field) { e[field] += unescape(line.slice(1, -1)); }
  }
  flush();

  return raw.map((x) => ({
    ctx: x.msgctxt ?? null,
    id: x.msgid,
    plural: x.msgid_plural ?? null,
    str: x.msgstr ?? x['msgstr[0]'] ?? '',
    refs: x.refs,
    flags: x.flags,
    comments: x.comments,
  }));
}

/** True for a real, finished translation (skips the header and fuzzy entries). */
export const isTranslated = (e) => e.id !== '' && e.str.trim() !== '' && !e.flags.includes('fuzzy');
