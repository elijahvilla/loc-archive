# loc-archive: Game Localization Reference Archive

A prototype archive for a localization team's reference material (glossaries, style guides, script excerpts and UI-string sheets) with a normalized metadata schema, multilingual full-text search, Git-backed version history and role-based access.

It has two parts:
1. **A platform evaluation** ([docs/requirements.md](docs/requirements.md)) of SharePoint Online, ResourceSpace and Alfresco against 15 weighted requirements for search, version control, access governance and long-term preservation. It recommends **SharePoint Online** for its Microsoft 365 integration and permissions model.
2. **A working prototype** that validates the metadata schema, search behavior, versioning workflow and permission model before a platform gets configured. It runs on 1,504 reference files in 5 languages built from real open-source game translations.

![Search in Japanese](docs/screenshots/01-search-japanese.png)

## The problem

Localization teams build up years of reference material. When it lives in shared drives as `Style Guide - Japanese (FINAL v2).md`, translators can't find the approved term, nobody knows which version is current, and pre-release scripts end up in folders anyone can open. An archive has to solve **retrieval** (search in every language), **version control** (who changed what, and can we restore it), **governance** (who can see unannounced content) and **preservation** (is this file still the file we stored).

## Data

| Source | License | Used for |
|---|---|---|
| [Battle for Wesnoth](https://github.com/wesnoth/wesnoth) translation files (`po/`: lib, editor, units, help, and 4 campaigns) | GPL-2.0-or-later | UI strings, glossaries (unit names, game terms), script excerpts |
| [SuperTuxKart](https://github.com/supertuxkart/stk-code) translation files (`data/po/`) | GPL-3.0-or-later | UI strings, glossaries (kart and track names) |
| Hand-written style guides (`samples/incoming/`) | MIT (this repo) | One per language: register, punctuation, UI-length rules |

`npm run fetch` downloads 36 `.po` files (9 domains × JA/FR/ES/DE), pinned to the upstream commit and recorded in `data/raw/SOURCES.json`. `npm run seed` parses them and builds reference files the way a localization team would keep them. English source versions are generated from the msgids.

| | EN | JA | FR | ES | DE | **Total** |
|---|---|---|---|---|---|---|
| Files | 306 | 288 | 306 | 305 | 299 | **1,504** |

By type: 827 UI-string sheets, 495 script excerpts, 177 glossaries, 5 style guides. The 135 script excerpts from *The South Guard* are classified **restricted** to simulate confidential pre-release material.

Generated data isn't committed (`data/` is git-ignored). It's rebuilt from upstream by the two scripts.

## Architecture

```
            Browser UI (public/)             PowerShell bulk import
                    │                        (scripts/Import-Assets.ps1)
                    └──────────┬─────────────────────┘
                               ▼  JSON API, cookie sessions
                    Express server (src/server.js)
                               │  role + permission checks, audit log
                               ▼
                    Archive service (src/archive.js)
              ┌────────────────┴────────────────┐
              ▼                                 ▼
   SQLite (node:sqlite)                Git file store (src/store.js)
   normalized metadata,                one commit per upload,
   FTS5 trigram index,                 history / diff / restore,
   versions → commit hash              SHA-256 fixity per version
```

Uploads keep the database and the Git store consistent. The version row is written inside a transaction that only commits after `git commit` succeeds. If Git fails, the transaction rolls back and the working tree is reset.

### Schema

```mermaid
erDiagram
    language ||--o{ asset : "written in"
    asset_type ||--o{ asset : "is a"
    game ||--o{ asset : "belongs to"
    user ||--o{ asset : "created"
    asset ||--|{ asset_version : "has"
    user ||--o{ asset_version : "committed"
    asset ||--o{ asset_tag : ""
    tag ||--o{ asset_tag : ""
    role ||--o{ user : "assigned"
    role ||--o{ role_permission : ""
    permission ||--o{ role_permission : ""
    user ||--o{ audit_log : "performed"
    asset ||--o{ audit_log : "about"

    asset {
        int asset_id PK
        text title
        int language_id FK
        int asset_type_id FK
        int game_id FK
        text classification "public | internal | restricted"
        text store_path UK
        int current_version
    }
    asset_version {
        int asset_id FK
        int version_no
        text commit_hash "Git commit"
        text sha256 "fixity"
        text note
    }
    language { text code UK "en ja fr es de" }
    asset_type { text code UK "glossary style_guide script_excerpt ui_strings" }
    role { text code UK "viewer editor admin" }
```

Plus the FTS5 virtual table `asset_fts(title, body, tags)` keyed by `asset_id`. Every table and column is described in [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md).

### Roles

| Role | Persona | Can |
|---|---|---|
| viewer | Vendor translator | Search and read public and internal files. Restricted files don't appear in search and return 404, so their titles don't leak. |
| editor | Localization editor | Also read restricted files, upload files and add new versions |
| admin | Archive owner | Also change roles and read the audit log |

## How to run

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`) and **Git**. The importer runs in Windows PowerShell 5.1 or PowerShell 7.

```bash
npm install
npm run fetch      # download the translation files (≈10 MB)
npm run seed       # build data/archive.db and the Git store: 1,499 files in one commit
npm start          # http://localhost:3000
```

Then bulk-import the hand-written style guides from a messy Windows folder:

```powershell
# Preview: inferred language/type and normalized names, nothing uploaded
.\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -WhatIf
# Import (add -RenameOnDisk to rename the source files to the normalized names too)
.\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -Tags style-guide
```

Demo logins (local prototype only): `admin / admin-demo-2026`, `editor / editor-demo-2026`, `vendor / vendor-demo-2026`.

```bash
npm test           # 6 tests: parser, search (accents, Japanese), filters, access control, versioning, auth
npm run bench      # FTS5 vs LIKE timings on the seeded archive
```

## Results

**Search speed.** From `npm run bench` on 1,504 files (4.3 MB of indexed text), median of 30 runs:

| Query | Hits | FTS5 | LIKE scan |
|---|---|---|---|
| castle | 85 | 0.12 ms | 13.99 ms |
| Konrad | 204 | 0.10 ms | 11.28 ms |
| château | 17 | 0.14 ms | 13.42 ms |
| エルフ | 60 | 0.03 ms | 10.75 ms |
| multiplayer | 124 | 0.22 ms | 13.49 ms |
| **Average of 10 queries** | | **0.09 ms** | **14.47 ms** (~150× slower) |

**Bulk import.** The PowerShell script imported 5 of 6 files from `samples/incoming`. It inferred language and type from folder and file names (`Japanese\Style Guide - Japanese (FINAL v2).md` → `ja`, `style_guide`, `general_ja_style_guide_style-guide-japanese.md`), skipped `desktop.ini`, and wrote a CSV log with each asset ID and commit hash.

**Access control.** Searching "Deoran" (the hero of the restricted campaign) returns 120 files for an editor and 5 for the vendor. The 115 restricted script excerpts are invisible to the vendor, and the vendor's blocked attempts appear in the audit log.

**Findings that shaped the recommendation** (see [requirements §7](docs/requirements.md#7-lessons-from-the-prototype-that-shape-the-configuration)):
- **Japanese needs substring search.** With FTS5's default `unicode61` tokenizer, エルフ ("elf") matched only **3 of the 60** files that contain it, because Japanese has no spaces between words, so a whole phrase becomes one token. The `trigram` tokenizer finds all 60, and a LIKE fallback covers 1–2 character terms like 城.
- **File names can't carry metadata reliably.** Language and type need explicit fields, and "FINAL v2" belongs in version history.
- **Restricted content has to be hidden, not just locked.** Otherwise titles leak through search.

## Screenshots

| | |
|---|---|
| ![Version history and diff](docs/screenshots/02-version-history-diff.png) | ![Admin: roles and audit log](docs/screenshots/03-admin-roles-audit.png) |
| Version history: each version is a Git commit with author, note and diff | Admin: role assignment and the audit log |
| ![Vendor view](docs/screenshots/04-vendor-view.png) | |
| Vendor (viewer) view: no Upload/Admin tabs, restricted files filtered out | |

## Project layout

```
schema.sql                 normalized schema + FTS5 table + reference data
src/archive.js             metadata, search, versions, permissions, audit
src/store.js               Git-backed file store
src/po.js                  gettext .po parser
src/server.js              Express API
public/                    browser UI (vanilla JS)
scripts/fetch-sources.js   download pinned upstream translations
scripts/seed.js            build 1,499 reference files and import them
scripts/Import-Assets.ps1  PowerShell bulk import + rename for Windows folders
scripts/bench.js           FTS5 vs LIKE benchmark
docs/requirements.md       personas, 15 weighted requirements, platform scoring, recommendation
docs/DATA_DICTIONARY.md    every table and column
tests/                     node:test suite
```

## Limits

This is a prototype, not a production system. Sessions are in memory, there's no HTTPS, rate limiting or SSO, and the demo passwords are public. The recommendation is to run the archive on SharePoint Online; this code exists to test the design decisions that configuration depends on.

## License

Code: MIT. Translation content fetched by the scripts stays under its upstream licenses (Wesnoth GPL-2.0-or-later, SuperTuxKart GPL-3.0-or-later) and isn't redistributed in this repository.
