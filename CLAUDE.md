# loc-archive

Prototype localization reference archive (glossaries, style guides, script excerpts, UI strings) plus a platform evaluation recommending SharePoint Online. Owner: Elijah Villa. Read README.md for the full picture; this file is the quick start for an AI session.

## Commands
Requires Node 22.13+ (built-in `node:sqlite`) and Git. No other runtime dependencies besides Express.
```
npm install
npm run fetch    # download 36 Wesnoth/SuperTuxKart .po files into data/raw (needs network)
npm run seed     # WIPES and rebuilds data/archive.db + data/store (1,499 files, one commit)
npm start        # http://localhost:3000  (binds 127.0.0.1 only)
npm test         # 22 tests (node:test), must stay green
npm run verify   # fixity check, exit 1 on problems
npm run backup   # snapshot; `npm run backup -- --restore <dir>` to restore
npm run bench    # FTS5 vs LIKE timings
```
PowerShell import (server must be running): `.\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -Password editor-demo-2026`
Demo logins: admin / admin-demo-2026, editor / editor-demo-2026, vendor / vendor-demo-2026 (role viewer).

## Architecture
- `src/archive.js`: the service. Every read/write goes through it: permissions, audit log, search, versions, restore, terms, fixity.
- `src/store.js`: Git-backed file store in `data/store` (its own repo, separate from this one). One commit per upload. `readMany` uses `git cat-file --batch`.
- `src/server.js`: Express JSON API, in-memory sessions, login rate limit, CSP/security headers, `no-store` on /api.
- `src/db.js` + `schema.sql`: schema is applied on every open (idempotent `IF NOT EXISTS` / `INSERT OR IGNORE`), and the reference data (languages, types, roles, permissions) lives there.
- `public/`: vanilla JS UI, no build step. All HTML goes through `esc()`; snippets use \u0002/\u0003 markers turned into `<mark>` after escaping.
- `scripts/seed.js`: turns .po files into reference files. `scripts/Import-Assets.ps1` must stay Windows PowerShell 5.1 compatible.

## Rules that matter
- **DB and Git stay consistent:** version rows are written with `commit_hash = 'pending'` inside a transaction that commits only after `git commit` succeeds; on failure, roll back and `store.discard()`. Keep that pattern for any new write.
- **Restricted assets are invisible, not just locked:** viewers get 404 (never 403) and they're excluded from search, terms, and stats. Any new read path must filter on `visibleClasses(user)`.
- Permission checks that should be audited must run *outside* `tx()`, or the "denied" audit row is rolled back.
- `data/` is git-ignored (generated; upstream translations are GPL and not redistributed).
- **Docs quote measured numbers** (README, docs/traceability.md, docs/requirements.md). If a change affects counts, timings, or QA results, rerun seed/bench/verify and update the docs with the real output. Never write a number that wasn't measured.
- Windows: use `127.0.0.1`, not `localhost` (IPv6 `::1` mismatch). In GitHub Actions on Windows, a server started in one step is killed when the step ends.

## Docs
- `docs/requirements.md`: personas, 15 weighted requirements, scoring (SharePoint 89.4 / Alfresco 73.4 / ResourceSpace 61.2), recommendation
- `docs/traceability.md`: requirement → feature → evidence → SharePoint setting
- `docs/DATA_DICTIONARY.md`: every table and column. Update it when the schema changes.

## Git
Commits use the GitHub noreply email (repo-local config). The repo is private; don't change its visibility unless Elijah asks.
