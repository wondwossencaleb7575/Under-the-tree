// The operator scripts must actually run when started directly, whatever the path
// looks like. check-prod-db once compared paths as plain strings, so on Windows
// ("C:\..." against "file:///C:/...") it exited 0 having checked nothing.
// CI runs on Linux, so a path with a space reached through a symlink stands in for
// the Windows case: it makes the same naive comparison fail.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts');

/** Runs a script with no database configured: it must refuse loudly, not exit quietly. */
const runWithoutDatabase = (file) => {
  const env = { ...process.env };
  delete env.MIGRATIONS_DATABASE_URL;
  return spawnSync(process.execPath, [file], { env, encoding: 'utf8', timeout: 20_000 });
};

test('check-prod-db runs its checks when started directly (it does not exit quietly)', () => {
  const r = runWithoutDatabase(path.join(SCRIPTS, 'check-prod-db.js'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /MIGRATIONS_DATABASE_URL is not set/);
});

test('check-prod-db still runs from a path with a space reached through a symlink', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'utt scripts '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'linked scripts');
  symlinkSync(SCRIPTS, link, 'dir');
  const r = runWithoutDatabase(path.join(link, 'check-prod-db.js'));
  assert.equal(r.status, 1, 'a silent exit 0 means the checks never ran');
  assert.match(r.stderr, /MIGRATIONS_DATABASE_URL is not set/);
});
