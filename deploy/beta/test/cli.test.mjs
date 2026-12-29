import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../beta.mjs', import.meta.url)), ...args], { encoding: 'utf8' });

test('help lists every command; mistakes and missing sudo are explained', { skip: process.getuid() === 0 && 'must not run as root' }, () => {
  const help = cli('--help');
  assert.equal(help.status, 0);
  for (const command of ['init', 'add', 'status', 'up', 'update', 'backup', 'restore', 'import', 'remove', 'destroy', 'build', 'set', 'snapshots', 'init-backups', 'recover']) assert.match(help.stdout, new RegExp(`beta ${command}\\b`));
  for (const [args, message] of [[['launch'], /Unknown command/], [['constructor'], /Unknown command/], [['status'], /sudo/], [['remove', 'sam', 'ada'], /Too many/]]) {
    const result = cli(...args);
    assert.equal(result.status, 1); assert.match(result.stderr, message); assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
});
