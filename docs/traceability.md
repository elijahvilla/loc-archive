# Requirements Traceability Matrix

Each requirement from [requirements.md](requirements.md) is traced to the part of the prototype that validates it, the evidence (an automated test, script output or measurement), and the SharePoint Online setting it becomes in the recommended platform.

Tests: `tests/archive.test.js` (A), `tests/features.test.js` (F), `tests/api.test.js` (API). All 22 run in CI on Linux and Windows.

| # | Requirement | Prototype feature | Evidence | SharePoint Online configuration |
|---|---|---|---|---|
| 1 | Full-text search incl. Japanese | FTS5 trigram index over title, body and tags; LIKE fallback for 1–2 character terms; accent folding | A: *full-text search… supports accents and Japanese*. Benchmark: 0.09 ms avg vs 14.5 ms LIKE scan. unicode61 found 3 of 60 Japanese files for エルフ; trigram found 60. | Microsoft Search; test Japanese queries in the pilot library |
| 2 | Metadata and taxonomy | Normalized lookups (`language`, `asset_type`, `game`), tags, metadata editing; normalized store paths | F: *editors edit titles and tags*. PowerShell import inferred language and type for 5/5 style guides. | Content types + managed metadata term sets (Language, Title, Asset type) + enterprise keywords |
| 3 | Version history with compare and restore | Every upload is a Git commit; diff any two versions; restore commits an old version as a new one | A: *new versions are Git commits with history, diff and fixity*. F: *restore creates a new version and keeps history* | Major versioning on the library; version history → Restore |
| 4 | Role-based permissions | `role` → `role_permission` → `permission`; checks on every API route | API: *vendor cannot… call editor/admin endpoints*, *editor cannot reclassify; admin can* | Microsoft 365 groups: Vendors = Read, Loc editors = Edit, Archive owners = Full Control |
| 5 | Confidential pre-release controls | `classification` (public/internal/restricted). Restricted assets are left out of search, term lookup and stats for viewers and return 404, so titles don't leak. Only admins reclassify. | A: *viewers cannot see or open restricted material*. F: *terms from restricted glossaries are hidden*. Demo: "Deoran" = 120 hits (editor) vs 5 (vendor). | Sensitivity labels; restricted content in a separate library excluded from vendor access and search; DLP policy |
| 6 | Audit logging | `audit_log`: logins, failed logins, uploads, versions, restores, metadata changes, restricted views, denied attempts, fixity checks | A: *denied attempts are audited*. F: *denied reclassify is audited*. Admin tab shows the log. | Purview unified audit log |
| 7 | Microsoft 365 integration and SSO | Not implemented in the prototype (local users with scrypt-hashed passwords) | n/a. This is the main reason SharePoint is recommended over building. | Native: Entra ID sign-in, Teams tabs, Outlook links, Office co-authoring |
| 8 | Long-term preservation | SHA-256 per version re-checked on every download (`X-Fixity` header) and by `npm run verify`; `git fsck`; backup/restore with checksummed manifest | F: *fixity check passes, then catches a tampered file* (corrupted Git object detected, intact versions still pass). Backup → restore → verify: 1,499/1,499 versions OK; damaged backup refused. | Retention labels, records declaration, plus a scheduled export with checksums |
| 9 | Bulk migration from file shares | `scripts/Import-Assets.ps1`: infers language and type from names and folders, normalizes names, `-WhatIf` preview, CSV log, optional rename on disk | 5 imported, 1 skipped (`desktop.ini`); CI runs it under Windows PowerShell 5.1 | SharePoint Migration Tool, or PnP PowerShell `Add-PnPFile -Values @{Language=…}` |
| 10 | Ease of use for translators | One search box with language/type/game filters, highlighted snippets, term lookup across all 5 languages | Screenshots 01, 05; UI tested in a browser for each role | Library views filtered by language; Teams tab for the glossary library |
| 11 | Multilingual UI and Unicode | UTF-8 end to end, including the PowerShell 5.1 upload path; Japanese, accented and CJK file content | API: Spanish ¿Tú? round-trips byte-for-byte with fixity OK | Native |
| 12 | Low admin overhead | Single Node process, no external services; one-command seed, verify and backup | `npm run seed` builds 1,499 files in about 7 s | SaaS: no servers to patch |
| 13 | Licensing cost | Open-source stack | n/a | Included in existing Microsoft 365 licensing (assumption to confirm) |
| 14 | Scalability and storage | 1,504 files / 4.3 MB of indexed text; Git store with delta compression | Search stays under 1 ms at this size | Library limits are far beyond this archive's size |
| 15 | API and automation | JSON API for every action; PowerShell client; CI runs seed → import → verify → backup | `.github/workflows/ci.yml` | Microsoft Graph API + Power Automate (e.g. notify a language lead when its glossary changes) |

## Terminology QA (beyond the 15 requirements)

Stakeholder need: *"find the approved term fast and trust it."* The glossary index (`glossary_term`) is rebuilt on every glossary upload and new version. It produces:

| Check | Result on the seeded archive | Action |
|---|---|---|
| Conflicts (same term and context, more than one translation) | 0 | None needed: the upstream glossaries are internally consistent |
| Ambiguous terms (differ only by capitalization, translated differently) | 3: *falcon* (the attack) vs *Falcon* (the unit) in DE, ES, FR. German uses *Falkenangriff* vs *Falke*. | Add context notes so translators pick the right meaning |
| Context variants (several translations, each with its own context) | 217, mostly female forms (*Asesino/Asesina*) | Expected; confirms gender context is recorded |
| Coverage gaps (approved in some languages, missing in others) | 144: JA 112, FR 19, DE 13, ES 0 | Send the Japanese gaps to the JA team first |
