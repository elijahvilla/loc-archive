// Backup and restore for the whole archive (metadata + every file version).
//
//   npm run backup                         -> data/backups/<timestamp>/
//   npm run backup -- --restore <folder>   -> rebuild data/archive.db and data/store from a backup
//
// A backup is two files plus a manifest:
//   archive.db     consistent SQLite snapshot (VACUUM INTO, safe while the server runs)
//   store.bundle   `git bundle` of the file store: every version of every file
//   manifest.json  SHA-256 of both files, counts, and the Git HEAD at backup time
// Restore verifies both checksums before touching anything.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const DB = resolve(process.env.LOC_DB ?? 'data/archive.db');
const STORE = resolve(process.env.LOC_STORE ?? 'data/store');
const sha256File = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function backup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = resolve('data', 'backups', stamp);
  mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(DB, { readOnly: true });
  const counts = {
    assets: db.prepare('SELECT COUNT(*) AS n FROM asset').get().n,
    versions: db.prepare('SELECT COUNT(*) AS n FROM asset_version').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM user').get().n,
    audit_entries: db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,
  };
  db.exec(`VACUUM INTO '${join(dir, 'archive.db').replace(/'/g, "''")}'`);
  db.close();

  git(['bundle', 'create', join(dir, 'store.bundle'), '--all'], STORE);
  const manifest = {
    created_at: new Date().toISOString(),
    git_head: git(['rev-parse', 'HEAD'], STORE),
    commits: Number(git(['rev-list', '--count', '--all'], STORE)),
    counts,
    files: {
      'archive.db': sha256File(join(dir, 'archive.db')),
      'store.bundle': sha256File(join(dir, 'store.bundle')),
    },
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Backup written to ${dir}`);
  console.log(`  ${counts.assets} assets, ${counts.versions} versions, ${manifest.commits} commits, HEAD ${manifest.git_head.slice(0, 10)}`);
}

function restore(from) {
  const dir = resolve(from);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (sha256File(join(dir, name)) !== expected) throw new Error(`${name} checksum mismatch: backup is damaged, nothing restored`);
  }
  git(['bundle', 'verify', join(dir, 'store.bundle')], dir);

  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(f, { force: true });
  rmSync(STORE, { recursive: true, force: true });
  mkdirSync(dirname(DB), { recursive: true });
  mkdirSync(dirname(STORE), { recursive: true });
  copyFileSync(join(dir, 'archive.db'), DB);
  execFileSync('git', ['clone', '-q', '-b', 'main', join(dir, 'store.bundle'), STORE]);
  git(['remote', 'remove', 'origin'], STORE);
  git(['config', 'user.name', 'loc-archive'], STORE);
  git(['config', 'user.email', 'archive@loc-archive.local'], STORE);
  git(['config', 'core.autocrlf', 'false'], STORE);

  const head = git(['rev-parse', 'HEAD'], STORE);
  if (head !== manifest.git_head) throw new Error(`Restored HEAD ${head} does not match backup ${manifest.git_head}`);
  console.log(`Restored ${manifest.counts.assets} assets / ${manifest.counts.versions} versions from ${dir}`);
  console.log('Run `npm run verify` to re-check every file against its recorded checksum.');
}

const i = process.argv.indexOf('--restore');
if (i > 0) {
  if (!process.argv[i + 1] || !existsSync(process.argv[i + 1])) { console.error('Usage: npm run backup -- --restore <backup folder>'); process.exit(1); }
  restore(process.argv[i + 1]);
} else {
  backup();
}
