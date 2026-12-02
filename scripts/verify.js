// Fixity check for long-term preservation.
//   npm run verify
// Re-reads every stored version from Git, compares its SHA-256 with the checksum
// recorded at upload, checks the search index and version counters, and runs
// `git fsck`. Writes a JSON report to data/reports/ and exits 1 on any problem,
// so it can run on a schedule (Task Scheduler / cron / CI).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Archive } from '../src/archive.js';

const dbPath = process.env.LOC_DB ?? 'data/archive.db';
const storeDir = process.env.LOC_STORE ?? 'data/store';
// Never "verify" by accident against an archive that isn't there: opening a
// missing path would create an empty archive that trivially passes.
for (const p of [dbPath, join(storeDir, '.git')]) {
  if (!existsSync(p)) { console.error(`Not found: ${p}. Nothing to verify.`); process.exit(2); }
}
const archive = new Archive({ dbPath, storeDir });
const report = archive.verifyFixity(null);
archive.close();

mkdirSync(join('data', 'reports'), { recursive: true });
const file = join('data', 'reports', `fixity-${report.checked_at.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));

console.log(`Checked ${report.versions_checked} versions of ${report.assets} assets in ${report.seconds} s`);
console.log(`git fsck: ${report.git_fsck}`);
if (report.ok) {
  console.log('Fixity OK: every stored version matches its recorded SHA-256.');
} else {
  console.log(`${report.problems.length} problem(s):`);
  for (const p of report.problems.slice(0, 20)) console.log('  ', JSON.stringify(p));
}
console.log(`Report: ${file}`);
process.exit(report.ok ? 0 : 1);
