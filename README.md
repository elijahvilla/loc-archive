# loc-archive

[![CI](https://github.com/elijahvilla/loc-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/elijahvilla/loc-archive/actions/workflows/ci.yml)

A prototype archive for a game localization team's reference material: glossaries, style guides, script excerpts and UI-string sheets. It has a normalized metadata schema, full-text search in five languages, Git-backed version history and role-based access.

Localization teams pile up years of files like `Style Guide - Japanese (FINAL v2).md` in shared drives. Translators can't find the approved term, nobody knows which version is current, and pre-release scripts sit in folders anyone can open. This project tackles that in two parts. [docs/requirements.md](docs/requirements.md) scores SharePoint Online, ResourceSpace and Alfresco against 15 weighted requirements and recommends SharePoint Online. The working prototype tests the schema, search, versioning and permission decisions before any platform gets configured. Every requirement traces to a feature, a test and a SharePoint setting in [docs/traceability.md](docs/traceability.md).

![Search in Japanese](docs/screenshots/01-search-japanese.png)

## What it does

It searches 1,504 reference files across English, Japanese, French, Spanish and German, with filters and highlighted snippets. Each upload is a Git commit, so history, diffs and restores come from Git. Viewers (vendor translators) never see restricted pre-release files, not even their titles. Editors can upload and restore. Admins can reclassify files, manage roles and read the audit log. Each version gets a SHA-256 checksum, and a fixity check catches corrupted storage. A PowerShell script bulk-imports messy Windows folders and works out language and type from the file names.

The data is real open-source game translations from [Battle for Wesnoth](https://github.com/wesnoth/wesnoth) and [SuperTuxKart](https://github.com/supertuxkart/stk-code), pinned to upstream commits and rebuilt by script, plus one hand-written style guide per language in `samples/incoming/`.

## How it's built

```
   Browser UI (public/)        PowerShell bulk import
            └──────────┬──────────────┘
                       ▼
          Express server (src/server.js)
                       ▼
          Archive service (src/archive.js)
             ┌─────────┴─────────┐
             ▼                   ▼
   SQLite + FTS5 index     Git file store
```

Node.js, SQLite (`node:sqlite`, FTS5 with the trigram tokenizer), Express, vanilla JS, PowerShell. The database and the Git store stay in sync: a version row only commits after `git commit` succeeds. Every table and column is in [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md).

## Results

FTS5 search averaged 0.09 ms per query against 14.47 ms for a `LIKE` scan, about 150x faster (10 queries on 4.3 MB of text, median of 30 runs).

Japanese needs substring search. With the default tokenizer, エルフ ("elf") matched 3 of the 60 files that contain it, because Japanese doesn't put spaces between words. The trigram tokenizer finds all 60.

Searching for "Deoran", the hero of the restricted campaign, returns 120 files for an editor and 5 for a vendor. The vendor's blocked attempts show up in the audit log.

The terminology QA report checked 3,584 approved term pairs. It found 0 conflicts, 3 ambiguous terms (*falcon* the attack vs *Falcon* the unit) and 144 coverage gaps, most of them in Japanese.

`npm run verify` re-checks all 1,505 stored versions in 0.3 s. A deliberately corrupted Git object gets caught and traced to the exact damaged version.

## Run it

Needs Node.js 22.13+ and Git.

```bash
npm install
npm run fetch      # download the translation files
npm run seed       # build the archive
npm start          # http://localhost:3000
npm test           # 22 tests
```

Demo logins: `admin / admin-demo-2026`, `editor / editor-demo-2026`, `vendor / vendor-demo-2026`. Bulk import with `.\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -WhatIf` (drop `-WhatIf` to actually import). `npm run bench`, `npm run verify` and `npm run backup` cover the benchmark, the fixity check, and backup/restore.

CI runs the tests on Ubuntu and Windows, plus a full Windows end-to-end run: fetch, seed, serve, import, verify, back up.

## Limits

It's a prototype. Sessions live in memory, it serves plain HTTP on localhost, there's no SSO, and the demo passwords are public. The recommendation is still SharePoint Online; this code tests the design decisions that setup depends on.

## Screenshots

![Version history and diff](docs/screenshots/02-version-history-diff.png)
![Admin: roles and audit log](docs/screenshots/03-admin-roles-audit.png)
![Vendor view](docs/screenshots/04-vendor-view.png)
![Terms and QA report](docs/screenshots/05-terms-qa-report.png)

## License

Code is MIT. Fetched translations keep their upstream licenses (Wesnoth GPL-2.0-or-later, SuperTuxKart GPL-3.0-or-later) and aren't stored in this repo.

Built with Claude Code. `CLAUDE.md` holds the rules the agent followed.
