# Data Dictionary

Database: SQLite (`data/archive.db`), schema in [`schema.sql`](../schema.sql). File bytes live in a Git repository (`data/store`); the database holds metadata and the commit hash for every version.

## Lookup tables

### `language`
| Column | Type | Notes |
|---|---|---|
| language_id | INTEGER PK | |
| code | TEXT UNIQUE | BCP 47 tag: `en`, `ja`, `fr`, `es`, `de` |
| name | TEXT | English name |
| native_name | TEXT | e.g. 日本語 |

### `asset_type`
| Column | Type | Notes |
|---|---|---|
| asset_type_id | INTEGER PK | |
| code | TEXT UNIQUE | `glossary`, `style_guide`, `script_excerpt`, `ui_strings` |
| name | TEXT | Display name |
| description | TEXT | |

### `game`
| Column | Type | Notes |
|---|---|---|
| game_id | INTEGER PK | |
| slug | TEXT UNIQUE | `wesnoth`, `supertuxkart`, `general` |
| name | TEXT | |
| license | TEXT | License of the upstream translations |
| source_url | TEXT | Upstream repository |

## Access control

### `role`
| Column | Type | Notes |
|---|---|---|
| role_id | INTEGER PK | |
| code | TEXT UNIQUE | `viewer`, `editor`, `admin` |
| name, description | TEXT | |

### `permission`
| Column | Type | Notes |
|---|---|---|
| permission_id | INTEGER PK | |
| code | TEXT UNIQUE | `asset.read`, `asset.read_restricted`, `asset.upload`, `asset.version` (also restore), `asset.edit` (title, tags), `asset.classify`, `user.manage`, `audit.read` (also fixity checks) |
| description | TEXT | |

### `role_permission`
Junction table (role_id, permission_id), composite primary key.

| Role | Permissions |
|---|---|
| viewer | asset.read |
| editor | asset.read, asset.read_restricted, asset.upload, asset.version, asset.edit |
| admin | all (adds asset.classify, user.manage, audit.read) |

### `user`
| Column | Type | Notes |
|---|---|---|
| user_id | INTEGER PK | |
| username | TEXT UNIQUE NOCASE | |
| display_name | TEXT | Used as the Git commit author |
| password_hash | TEXT | `scrypt$<salt>$<hash>`, 16-byte random salt, 64-byte key |
| role_id | INTEGER FK → role | One role per user |
| active | INTEGER 0/1 | Inactive users cannot sign in |
| created_at | TEXT | ISO 8601 UTC |

## Assets

### `asset`
One row per logical document in one language.

| Column | Type | Notes |
|---|---|---|
| asset_id | INTEGER PK | Also the rowid in `asset_fts` |
| title | TEXT | |
| language_id | INTEGER FK → language | |
| asset_type_id | INTEGER FK → asset_type | |
| game_id | INTEGER FK → game | |
| classification | TEXT | `public`, `internal`, `restricted` (pre-release). Viewers can't see `restricted`. |
| store_path | TEXT UNIQUE | `<game>/<lang>/<type>/<title-slug>.<ext>` in the Git store |
| file_ext | TEXT | csv, json, md, txt, po |
| source_ref | TEXT | Upstream file or original file name |
| current_version | INTEGER | Latest `asset_version.version_no` |
| created_by | INTEGER FK → user | |
| created_at, updated_at | TEXT | ISO 8601 UTC |

### `asset_version`
One row per uploaded version.

| Column | Type | Notes |
|---|---|---|
| asset_version_id | INTEGER PK | |
| asset_id | INTEGER FK → asset | |
| version_no | INTEGER | 1, 2, 3… UNIQUE with asset_id |
| commit_hash | TEXT | Git commit holding this version's bytes |
| size_bytes | INTEGER | |
| sha256 | TEXT | Fixity checksum, re-verified on every read (`X-Fixity` header) |
| note | TEXT | Change note |
| created_by | INTEGER FK → user | |
| created_at | TEXT | |

### `tag`, `asset_tag`
Free tags (lower-case, unique) and the asset-to-tag junction table.

### `audit_log`
| Column | Type | Notes |
|---|---|---|
| audit_id | INTEGER PK | |
| user_id | INTEGER FK → user | NULL for failed logins |
| action | TEXT | `login`, `login_failed`, `upload`, `bulk_import`, `new_version`, `restore`, `metadata_change`, `view_restricted`, `denied`, `role_change`, `fixity_check` |
| asset_id | INTEGER FK → asset | |
| detail | TEXT | Path, version, or the permission that was denied |
| at | TEXT | ISO 8601 UTC |

### `glossary_term`
Approved term pairs parsed from glossary CSVs. Rebuilt whenever a glossary is uploaded or gets a new version. Hidden from users who can't see the glossary it came from.

| Column | Type | Notes |
|---|---|---|
| glossary_term_id | INTEGER PK | |
| asset_id | INTEGER FK → asset | The glossary the pair came from (cascade delete) |
| language_id | INTEGER FK → language | Target language |
| source_term | TEXT | English term (`term_en` column) |
| target_term | TEXT | Approved translation (`term_<lang>` column) |
| context | TEXT | Disambiguation, e.g. `female`, `race` (empty if none) |

Indexed on `(source_term COLLATE NOCASE, language_id)` and `asset_id`. Used by the term lookup and the QA report (conflicts, ambiguous terms, context variants, coverage gaps).

### `asset_fts` (FTS5 virtual table)
| Column | Notes |
|---|---|
| rowid | = asset.asset_id |
| title | Weighted 10× in bm25 ranking |
| body | Searchable text of the current version (JSON reduced to its string values) |
| tags | Weighted 5× |

Tokenizer: `trigram remove_diacritics 1`. It does substring matching, so it works for Japanese, and it's accent-insensitive (`chateau` finds `château`). Terms under 3 characters fall back to `LIKE`.

## Generated file formats

| Type | Format | Columns / fields |
|---|---|---|
| glossary | CSV | `term_en, term_<lang>, context, source_ref` (EN: no target column) |
| ui_strings | JSON | `{ game, source_file, language, strings: [{ context?, source, target? }] }` |
| script_excerpt | Markdown | Header (language, game, upstream source, license), then numbered lines with **EN** source and target |
| style_guide | Markdown | Hand-written (see `samples/incoming`) |
