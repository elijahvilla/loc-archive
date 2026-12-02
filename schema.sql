-- loc-archive schema (SQLite 3.45+; uses FTS5 with the trigram tokenizer)
-- Normalized metadata: every asset points to lookup tables for language,
-- asset type and game instead of repeating free-text values.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- lookups
CREATE TABLE IF NOT EXISTS language (
  language_id  INTEGER PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,          -- BCP 47 tag: en, ja, fr, es, de
  name         TEXT NOT NULL,
  native_name  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_type (
  asset_type_id INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,         -- glossary, style_guide, script_excerpt, ui_strings
  name          TEXT NOT NULL,
  description   TEXT
);

CREATE TABLE IF NOT EXISTS game (
  game_id     INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  license     TEXT,
  source_url  TEXT
);

-- ------------------------------------------------------- access control
CREATE TABLE IF NOT EXISTS role (
  role_id     INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,           -- viewer, editor, admin
  name        TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS permission (
  permission_id INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  description   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permission (
  role_id       INTEGER NOT NULL REFERENCES role(role_id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permission(permission_id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user (
  user_id       INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,               -- scrypt$<salt hex>$<hash hex>
  role_id       INTEGER NOT NULL REFERENCES role(role_id),
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- ----------------------------------------------------------------- assets
CREATE TABLE IF NOT EXISTS asset (
  asset_id        INTEGER PRIMARY KEY,
  title           TEXT NOT NULL,
  language_id     INTEGER NOT NULL REFERENCES language(language_id),
  asset_type_id   INTEGER NOT NULL REFERENCES asset_type(asset_type_id),
  game_id         INTEGER REFERENCES game(game_id),
  classification  TEXT NOT NULL DEFAULT 'internal'
                  CHECK (classification IN ('public', 'internal', 'restricted')),
  store_path      TEXT NOT NULL UNIQUE,      -- path inside the Git-backed file store
  file_ext        TEXT NOT NULL,
  source_ref      TEXT,                      -- where the content came from (upstream file, scenario...)
  current_version INTEGER NOT NULL DEFAULT 1,
  created_by      INTEGER REFERENCES user(user_id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS ix_asset_lang_type ON asset(language_id, asset_type_id);
CREATE INDEX IF NOT EXISTS ix_asset_game ON asset(game_id);

CREATE TABLE IF NOT EXISTS asset_version (
  asset_version_id INTEGER PRIMARY KEY,
  asset_id         INTEGER NOT NULL REFERENCES asset(asset_id) ON DELETE CASCADE,
  version_no       INTEGER NOT NULL,
  commit_hash      TEXT NOT NULL,            -- Git commit that holds this version's bytes
  size_bytes       INTEGER NOT NULL,
  sha256           TEXT NOT NULL,            -- fixity check for long-term preservation
  note             TEXT,
  created_by       INTEGER REFERENCES user(user_id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (asset_id, version_no)
);

CREATE TABLE IF NOT EXISTS tag (
  tag_id INTEGER PRIMARY KEY,
  name   TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS asset_tag (
  asset_id INTEGER NOT NULL REFERENCES asset(asset_id) ON DELETE CASCADE,
  tag_id   INTEGER NOT NULL REFERENCES tag(tag_id) ON DELETE CASCADE,
  PRIMARY KEY (asset_id, tag_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  audit_id  INTEGER PRIMARY KEY,
  user_id   INTEGER REFERENCES user(user_id),
  action    TEXT NOT NULL,                   -- login, upload, new_version, view_restricted, denied, role_change
  asset_id  INTEGER REFERENCES asset(asset_id) ON DELETE SET NULL,
  detail    TEXT,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Approved term pairs parsed from glossary assets (rebuilt on every upload or
-- new version of a glossary). Powers cross-language term lookup and the
-- terminology consistency report.
CREATE TABLE IF NOT EXISTS glossary_term (
  glossary_term_id INTEGER PRIMARY KEY,
  asset_id         INTEGER NOT NULL REFERENCES asset(asset_id) ON DELETE CASCADE,
  language_id      INTEGER NOT NULL REFERENCES language(language_id),
  source_term      TEXT NOT NULL,
  target_term      TEXT NOT NULL,
  context          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_term_source ON glossary_term(source_term COLLATE NOCASE, language_id);
CREATE INDEX IF NOT EXISTS ix_term_asset ON glossary_term(asset_id);

-- Full-text index. rowid = asset.asset_id. The trigram tokenizer gives
-- substring matching that also works for Japanese, which has no spaces
-- between words (unicode61 would treat a whole Japanese sentence as one token).
CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(
  title, body, tags,
  tokenize = 'trigram remove_diacritics 1'
);

-- ------------------------------------------------------- reference data
INSERT OR IGNORE INTO language (code, name, native_name) VALUES
  ('en', 'English',  'English'),
  ('ja', 'Japanese', '日本語'),
  ('fr', 'French',   'Français'),
  ('es', 'Spanish',  'Español'),
  ('de', 'German',   'Deutsch');

INSERT OR IGNORE INTO asset_type (code, name, description) VALUES
  ('glossary',       'Glossary',       'Approved term pairs (source term, target term, context)'),
  ('style_guide',    'Style guide',    'Per-language tone, punctuation and terminology rules'),
  ('script_excerpt', 'Script excerpt', 'Dialogue and narrative text from a scenario, source and target'),
  ('ui_strings',     'UI strings',     'Interface strings grouped by source file');

INSERT OR IGNORE INTO role (code, name, description) VALUES
  ('viewer', 'Viewer', 'Translators and vendors: search and read public and internal material'),
  ('editor', 'Editor', 'Localization staff: also upload, version, and read restricted pre-release material'),
  ('admin',  'Admin',  'Archive owners: also manage users and read the audit log');

INSERT OR IGNORE INTO permission (code, description) VALUES
  ('asset.read',            'Search and read public and internal assets'),
  ('asset.read_restricted', 'Read restricted (pre-release) assets'),
  ('asset.upload',          'Upload new assets'),
  ('asset.version',         'Upload a new version of an existing asset, or restore an earlier one'),
  ('asset.edit',            'Edit an asset''s title and tags'),
  ('asset.classify',        'Change an asset''s classification (public / internal / restricted)'),
  ('user.manage',           'Create users and change roles'),
  ('audit.read',            'Read the audit log');

INSERT OR IGNORE INTO role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM role r JOIN permission p
WHERE (r.code = 'viewer' AND p.code IN ('asset.read'))
   OR (r.code = 'editor' AND p.code IN ('asset.read', 'asset.read_restricted', 'asset.upload', 'asset.version', 'asset.edit'))
   OR (r.code = 'admin');

INSERT OR IGNORE INTO game (slug, name, license, source_url) VALUES
  ('wesnoth',      'Battle for Wesnoth', 'GPL-2.0-or-later', 'https://github.com/wesnoth/wesnoth'),
  ('supertuxkart', 'SuperTuxKart',       'GPL-3.0-or-later', 'https://github.com/supertuxkart/stk-code'),
  ('general',      'General / cross-title', NULL, NULL);
