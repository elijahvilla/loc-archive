// loc-archive browser client (no framework).
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Search snippets mark hits with \u0002 ... \u0003; escape first, then turn markers into <mark>.
const highlight = (s) => esc(s).replace(/\u0002/g, '<mark>').replace(/\u0003/g, '</mark>');

let me = null;
let meta = null;
let page = { offset: 0, limit: 20, total: 0 };
let qaLoaded = false;
const LANGS = ['ja', 'fr', 'es', 'de'];

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
  });
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Please sign in'); }
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('application/json') && !path.includes('/content') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error ?? data ?? res.statusText);
  return data;
}

// ----------------------------------------------------------------- views
// Clear everything the previous user saw, so a shared computer never shows
// one user's results, admin tables or open documents to the next user.
function resetUi() {
  $('#search-form').reset();
  for (const id of ['#results', '#users', '#audit', '#stats', '#term-results']) $(id).innerHTML = '';
  $('#qa-report').innerHTML = '<p class="muted">Loading…</p>';
  $('#term-form').reset();
  qaLoaded = false;
  for (const id of ['#result-meta', '#fixity-result']) $(id).textContent = '';
  $('#term-meta').textContent = 'Every approved translation of the term across all glossaries, by language.';
  $('#upload-msg').textContent = '';
  $('#detail').innerHTML = '<p class="muted">Select a result to see its metadata, version history and content.</p>';
  delete $('#detail').dataset.id;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === 'search');
  for (const p of document.querySelectorAll('.tabpanel')) p.hidden = p.id !== 'tab-search';
  page.offset = 0;
}

function showLogin() {
  resetUi();
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
}

async function showApp() {
  resetUi();
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#who').innerHTML = `${esc(me.display_name)} <span class="role">${esc(me.role)}</span>`;
  for (const t of document.querySelectorAll('[data-perm]')) t.hidden = !me.permissions.includes(t.dataset.perm);
  meta = await api('/api/meta');
  fillSelects();
  await loadStats();
  await runSearch();
}

function fillSelects() {
  const opts = (rows, key, label) => rows.map((r) => `<option value="${esc(r[key])}">${esc(label(r))}</option>`).join('');
  const lang = opts(meta.languages, 'code', (r) => `${r.name} (${r.code})`);
  const type = opts(meta.types, 'code', (r) => r.name);
  const game = opts(meta.games, 'slug', (r) => r.name);
  const sf = $('#search-form');
  sf.language.innerHTML = `<option value="">All languages</option>${lang}`;
  sf.type.innerHTML = `<option value="">All types</option>${type}`;
  sf.game.innerHTML = `<option value="">All games</option>${game}`;
  const uf = $('#upload-form');
  uf.language.innerHTML = lang;
  uf.type.innerHTML = type;
  uf.game.innerHTML = game;
  uf.game.value = 'general';
}

async function loadStats() {
  const s = await api('/api/stats');
  const n = (rows, k) => rows.find((r) => r.key === k)?.n ?? 0;
  const tiles = [
    [s.assets.toLocaleString(), 'files you can see'],
    [s.byLanguage.length, 'languages'],
    [n(s.byType, 'glossary'), 'glossaries'],
    [n(s.byType, 'style_guide'), 'style guides'],
    [n(s.byType, 'script_excerpt'), 'script excerpts'],
    [n(s.byType, 'ui_strings'), 'UI string sheets'],
    [s.versions.toLocaleString(), 'versions'],
    [s.commits, 'Git commits'],
  ];
  $('#stats').innerHTML = tiles.map(([v, l]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
}

// ---------------------------------------------------------------- search
async function runSearch(resetOffset = false) {
  if (resetOffset) page.offset = 0;
  const params = new URLSearchParams(new FormData($('#search-form')));
  params.set('limit', page.limit);
  params.set('offset', page.offset);
  const t0 = performance.now();
  const { total, results } = await api(`/api/search?${params}`);
  page.total = total;
  const ms = (performance.now() - t0).toFixed(0);
  $('#result-meta').textContent = total
    ? `${total.toLocaleString()} results · showing ${page.offset + 1}–${page.offset + results.length} · ${ms} ms`
    : 'No results';
  $('#results').innerHTML = results.map((r) => `
    <li data-id="${r.asset_id}">
      <div class="title">${esc(r.title)}</div>
      <div class="snippet">${highlight(r.snippet)}</div>
      <div class="chips">
        <span class="chip">${esc(r.language)}</span>
        <span class="chip">${esc(r.type_name)}</span>
        <span class="chip">${esc(r.game_name ?? '')}</span>
        <span class="chip">v${r.current_version}</span>
        ${r.classification === 'restricted' ? '<span class="chip restricted">restricted</span>' : ''}
      </div>
    </li>`).join('');
  $('#prev').disabled = page.offset === 0;
  $('#next').disabled = page.offset + page.limit >= total;
}

// ---------------------------------------------------------------- detail
async function showDetail(id) {
  for (const li of document.querySelectorAll('#results li')) li.classList.toggle('active', li.dataset.id === String(id));
  const a = await api(`/api/assets/${id}`);
  const canVersion = me.permissions.includes('asset.version');
  const canEdit = me.permissions.includes('asset.edit');
  const canClassify = me.permissions.includes('asset.classify');
  const classOpts = ['public', 'internal', 'restricted']
    .map((c) => `<option ${c === a.classification ? 'selected' : ''}>${c}</option>`).join('');
  $('#detail').innerHTML = `
    <h2>${esc(a.title)}</h2>
    <div class="chips">${a.classification === 'restricted' ? '<span class="chip restricted">restricted · pre-release</span>' : `<span class="chip">${esc(a.classification)}</span>`}
      ${a.tags.map((t) => `<span class="chip">#${esc(t)}</span>`).join('')}</div>
    <dl>
      <dt>Language</dt><dd>${esc(a.language_name)} (${esc(a.language)})</dd>
      <dt>Type</dt><dd>${esc(a.type_name)}</dd>
      <dt>Game</dt><dd>${esc(a.game_name)}${a.game_license ? ` · ${esc(a.game_license)}` : ''}</dd>
      <dt>Store path</dt><dd><code>${esc(a.store_path)}</code></dd>
      <dt>Source</dt><dd><code>${esc(a.source_ref ?? '')}</code></dd>
      <dt>Updated</dt><dd>${esc(a.updated_at)}</dd>
    </dl>
    ${canEdit ? `
      <details class="edit"><summary>Edit metadata</summary>
        <form id="meta-form">
          <label class="wide">Title <input name="title" value="${esc(a.title)}" required></label>
          <label>Tags <input name="tags" value="${esc(a.tags.join(', '))}"></label>
          <label>Classification <select name="classification" ${canClassify ? '' : 'disabled title="Only admins can reclassify"'}>${classOpts}</select></label>
          <button type="submit" class="small">Save metadata</button>
          <span id="meta-msg" class="small wide"></span>
        </form>
      </details>` : ''}
    <h3>Version history</h3>
    <table>
      <tr><th>Ver.</th><th>Commit</th><th>Author</th><th>Date</th><th>Note</th><th></th></tr>
      ${a.versions.map((v) => `<tr>
        <td>v${v.version_no}</td><td><code title="${esc(v.commit_hash)}">${esc(v.commit_hash.slice(0, 10))}</code></td>
        <td>${esc(v.author)}</td><td>${esc(v.created_at.slice(0, 10))}</td><td>${esc(v.note ?? '')}</td>
        <td><button class="link" data-view="${v.version_no}">view</button>${v.version_no > 1 ? `<button class="link" data-diff="${v.version_no}">diff</button>` : ''}${canVersion && v.version_no !== a.current_version ? `<button class="link" data-restore="${v.version_no}">restore</button>` : ''}</td>
      </tr>`).join('')}
    </table>
    ${canVersion ? `
      <form id="version-form" class="row">
        <input type="file" name="file" accept=".${esc(a.file_ext)}" required>
        <input name="note" placeholder="What changed?">
        <button type="submit">Upload new version</button>
        <span id="version-msg" class="small"></span>
      </form>` : ''}
    <div class="row"><b id="content-label">Current version (v${a.current_version})</b>
      <a href="/api/assets/${a.asset_id}/content?download=1">download</a></div>
    <pre id="content" class="content">Loading…</pre>`;
  $('#detail').dataset.id = a.asset_id;
  await showContent(a.asset_id, a.current_version);
}

async function showContent(id, version) {
  const text = await api(`/api/assets/${id}/content?version=${version}`);
  $('#content-label').textContent = `Version ${version}`;
  $('#content').className = 'content';
  $('#content').textContent = text;
}

async function showDiff(id, version) {
  const text = await api(`/api/assets/${id}/diff?from=${version - 1}&to=${version}`);
  $('#content-label').textContent = `Changes v${version - 1} → v${version}`;
  $('#content').className = 'content diff';
  $('#content').innerHTML = esc(text).split('\n').map((l) =>
    l.startsWith('+') && !l.startsWith('+++') ? `<span class="add">${l}</span>`
      : l.startsWith('-') && !l.startsWith('---') ? `<span class="del">${l}</span>` : l).join('\n');
}

const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = reject;
  r.readAsDataURL(file);
});

// ---------------------------------------------------------------- admin
async function loadAdmin() {
  const [users, audit] = await Promise.all([api('/api/users'), me.permissions.includes('audit.read') ? api('/api/audit') : []]);
  const roleOpts = (cur) => meta.roles.map((r) => `<option ${r.code === cur ? 'selected' : ''}>${esc(r.code)}</option>`).join('');
  $('#users').innerHTML = `<tr><th>User</th><th>Name</th><th>Role</th></tr>${users.map((u) => `
    <tr><td>${esc(u.username)}</td><td>${esc(u.display_name)}</td>
    <td><select data-user="${u.user_id}" ${u.user_id === me.user_id ? 'disabled' : ''}>${roleOpts(u.role)}</select></td></tr>`).join('')}`;
  $('#audit').innerHTML = `<tr><th>When (UTC)</th><th>User</th><th>Action</th><th>Asset</th><th>Detail</th></tr>${audit.map((r) => `
    <tr><td>${esc(r.at.replace('T', ' ').slice(0, 19))}</td><td>${esc(r.username ?? '—')}</td><td>${esc(r.action)}</td>
    <td>${esc(r.asset_id ?? '')}</td><td>${esc(r.detail ?? '')}</td></tr>`).join('')}`;
}

// ---------------------------------------------------------------- events
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    me = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: f.get('username'), password: f.get('password') }) });
    $('#login-error').textContent = '';
    e.target.reset();
    await showApp();
  } catch (err) { $('#login-error').textContent = err.message; }
});

$('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); me = null; showLogin(); });

$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(true); });
for (const s of document.querySelectorAll('#search-form select')) s.addEventListener('change', () => runSearch(true));
$('#prev').addEventListener('click', () => { page.offset = Math.max(0, page.offset - page.limit); runSearch(); });
$('#next').addEventListener('click', () => { page.offset += page.limit; runSearch(); });
$('#results').addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (li) showDetail(li.dataset.id); });

$('#detail').addEventListener('click', (e) => {
  const id = $('#detail').dataset.id;
  if (e.target.dataset.view) showContent(id, Number(e.target.dataset.view));
  if (e.target.dataset.diff) showDiff(id, Number(e.target.dataset.diff));
  if (e.target.dataset.restore) {
    const v = Number(e.target.dataset.restore);
    if (!confirm(`Restore v${v}? Its content becomes a new version; no history is lost.`)) return;
    api(`/api/assets/${id}/restore`, { method: 'POST', body: JSON.stringify({ version: v }) })
      .then(() => Promise.all([showDetail(id), loadStats()]))
      .catch((err) => alert(err.message));
  }
});
$('#detail').addEventListener('submit', async (e) => {
  const id = $('#detail').dataset.id;
  if (e.target.id === 'meta-form') {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { title: f.get('title'), tags: String(f.get('tags') ?? '').split(',') };
    if (f.has('classification')) body.classification = f.get('classification');
    try {
      await api(`/api/assets/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      await showDetail(id);
      await runSearch();
    } catch (err) { $('#meta-msg').textContent = err.message; }
    return;
  }
  if (e.target.id !== 'version-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api(`/api/assets/${id}/versions`, { method: 'POST', body: JSON.stringify({ contentBase64: await fileToBase64(f.get('file')), note: f.get('note') }) });
    await showDetail(id);
    await loadStats();
  } catch (err) { $('#version-msg').textContent = err.message; }
});

$('#upload-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const file = f.get('file');
  try {
    const a = await api('/api/assets', {
      method: 'POST',
      body: JSON.stringify({
        title: f.get('title'), language: f.get('language'), type: f.get('type'), game: f.get('game'),
        classification: f.get('classification'), tags: String(f.get('tags')).split(','), filename: file.name,
        contentBase64: await fileToBase64(file),
      }),
    });
    $('#upload-msg').textContent = `Uploaded as asset #${a.asset_id} (${a.store_path}), commit ${a.versions[0].commit_hash.slice(0, 10)}.`;
    e.target.reset();
    fillSelects();
    await loadStats();
  } catch (err) { $('#upload-msg').textContent = `Upload failed: ${err.message}`; }
});

$('#users').addEventListener('change', async (e) => {
  const id = e.target.dataset.user;
  if (!id) return;
  try { await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ role: e.target.value }) }); }
  catch (err) { alert(err.message); }
  await loadAdmin();
});

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t === tab);
    for (const p of document.querySelectorAll('.tabpanel')) p.hidden = p.id !== `tab-${tab.dataset.tab}`;
    if (tab.dataset.tab === 'admin') loadAdmin();
    if (tab.dataset.tab === 'terms' && !qaLoaded) loadQa();
  });
}

// ----------------------------------------------------------------- terms
const assetLinks = (assets) => assets.slice(0, 3)
  .map((x) => `<button class="link" data-asset="${x.asset_id}" title="${esc(x.title)}">#${x.asset_id}</button>`).join('')
  + (assets.length > 3 ? ` <span class="muted small">+${assets.length - 3}</span>` : '');

$('#term-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q');
  const { terms } = await api(`/api/terms?${new URLSearchParams({ q })}`);
  $('#term-meta').textContent = terms.length
    ? `${terms.length} matching term${terms.length === 1 ? '' : 's'}${terms.length >= 50 ? ' (first 50)' : ''}. Exact matches first.`
    : `No approved glossary terms match "${q}".`;
  $('#term-results').innerHTML = terms.map((t) => `
    <div class="term">
      <h3>${esc(t.source)} ${t.context ? `<span class="chip">context: ${esc(t.context)}</span>` : ''}
        ${t.conflict ? '<span class="chip warn">conflicting translations</span>' : ''}</h3>
      <table>${LANGS.map((l) => {
        const list = t.translations[l];
        return `<tr><td>${l.toUpperCase()}</td><td>${list
          ? list.map((x) => `${esc(x.target)} ${assetLinks(x.assets)}`).join('<br>')
          : '<span class="chip warn">missing</span>'}</td></tr>`;
      }).join('')}</table>
    </div>`).join('');
});

async function loadQa() {
  qaLoaded = true;
  const r = await api('/api/terms/report?limit=8');
  const tile = (n, label, cls) => `<div class="stat"><b>${n.toLocaleString()}</b><span>${label}</span></div>${cls ?? ''}`;
  const list = (rows, fn) => rows.length ? `<table>${rows.map(fn).join('')}</table>` : '<p class="muted">None.</p>';
  $('#qa-report').innerHTML = `
    <div class="qa">
      <p>${r.termPairs.toLocaleString()} approved term pairs for ${r.sourceTerms.toLocaleString()} English terms across ${r.glossaries} glossaries.</p>
      <div class="qa-tiles">
        ${tile(r.counts.conflicts, 'conflicts')}${tile(r.counts.ambiguous, 'ambiguous terms')}
        ${tile(r.counts.contextVariants, 'context variants')}${tile(r.counts.coverageGaps, 'coverage gaps')}
      </div>
      <h3>Conflicts ${r.counts.conflicts ? '<span class="chip warn">fix</span>' : '<span class="chip ok">none</span>'}</h3>
      <p class="muted">Same English term and context, more than one approved translation.</p>
      ${list(r.conflicts, (c) => `<tr><td>${esc(c.source_term)}</td><td>${esc(c.lang)}</td><td>${c.targets.map(esc).join(' / ')}</td></tr>`)}
      <h3>Ambiguous terms <span class="chip warn">add context</span></h3>
      <p class="muted">Terms that differ only in capitalization and are translated differently, usually two meanings.</p>
      ${list(r.ambiguous, (c) => `<tr><td>${c.sources.map(esc).join(' / ')}</td><td>${esc(c.lang)}</td><td>${c.targets.map(esc).join(' / ')}</td></tr>`)}
      <h3>Coverage gaps</h3>
      <p class="muted">Approved in some languages but missing here: ${Object.entries(r.gapsByLanguage).map(([l, n]) => `${l.toUpperCase()} ${n}`).join(' · ') || 'none'}.</p>
      ${list(r.coverageGaps, (g) => `<tr><td>${esc(g.source_term)}</td><td>${esc(g.context)}</td><td><span class="chip warn">no ${esc(g.lang.toUpperCase())}</span></td></tr>`)}
      <h3>Context variants <span class="chip ok">expected</span></h3>
      <p class="muted">One term, several translations, each tagged with its own context (for example female forms).</p>
      ${list(r.contextVariants, (c) => `<tr><td>${esc(c.source_term)}</td><td>${esc(c.lang)}</td><td>${c.targets.map(esc).join(' / ')}</td><td class="muted">${c.contexts.map((x) => esc(x || 'default')).join(' / ')}</td></tr>`)}
    </div>`;
}

// Jump from a term to the glossary that holds it.
$('#term-results').addEventListener('click', (e) => {
  const id = e.target.dataset.asset;
  if (!id) return;
  $('.tab[data-tab="search"]').click();
  showDetail(id);
});

$('#run-fixity').addEventListener('click', async () => {
  $('#fixity-result').textContent = 'Checking…';
  try {
    const r = await api('/api/admin/fixity', { method: 'POST' });
    $('#fixity-result').textContent = r.ok
      ? `OK: ${r.versions_checked.toLocaleString()} versions match their SHA-256; git fsck ${r.git_fsck} (${r.seconds} s)`
      : `${r.problems.length} problem(s): ${r.problems.slice(0, 3).map((p) => p.problem).join('; ')}`;
    await loadAdmin();
  } catch (err) { $('#fixity-result').textContent = err.message; }
});

// Boot: reuse an existing session if there is one.
api('/api/me').then((u) => { me = u; return showApp(); }).catch(() => showLogin());
