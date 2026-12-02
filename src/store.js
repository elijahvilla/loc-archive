// Git-backed file store. Every asset's bytes live in a plain Git repository;
// each upload is a commit, so version history, diffs and restores come from Git.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

export class GitStore {
  constructor(dir) {
    this.dir = resolve(dir);
  }

  git(args, { encoding = 'utf8' } = {}) {
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding,
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  init() {
    mkdirSync(this.dir, { recursive: true });
    if (existsSync(join(this.dir, '.git'))) return;
    this.git(['init', '-q', '-b', 'main']);
    this.git(['config', 'user.name', 'loc-archive']);
    this.git(['config', 'user.email', 'archive@loc-archive.local']);
    this.git(['config', 'core.autocrlf', 'false']); // store bytes exactly as uploaded
    this.git(['config', 'core.quotepath', 'false']);
  }

  write(relPath, content) {
    const full = join(this.dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  /** Stage (all changes, or one path) and commit as the given user. Returns the commit hash. */
  commit(message, user, relPath = null) {
    this.git(relPath ? ['add', '--', relPath] : ['add', '-A']);
    if (this.#nothingStaged()) {
      const err = new Error('No changes: the uploaded file is identical to the current version.');
      err.status = 409;
      throw err;
    }
    const author = `${user.display_name} <${user.username}@loc-archive.local>`;
    this.git(['commit', '-q', '-m', message, '--author', author]);
    return this.git(['rev-parse', 'HEAD']).trim();
  }

  #nothingStaged() {
    try {
      this.git(['diff', '--cached', '--quiet']);
      return true; // exit code 0: nothing staged
    } catch {
      return false;
    }
  }

  /** Bytes of a file as of a given commit. */
  show(hash, relPath) {
    return this.git(['show', `${hash}:${relPath}`], { encoding: 'buffer' });
  }

  diff(fromHash, toHash, relPath) {
    return this.git(['diff', '--no-color', fromHash, toHash, '--', relPath]);
  }

  /** Undo uncommitted changes after a failed upload so the store matches the database. */
  discard() {
    try { this.git(['reset', '-q', '--hard']); } catch { this.git(['reset', '-q']); }
    this.git(['clean', '-fdq']);
  }

  commitCount() {
    try { return Number(this.git(['rev-list', '--count', 'HEAD']).trim()); } catch { return 0; }
  }
}
