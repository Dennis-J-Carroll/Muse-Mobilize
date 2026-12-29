import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createOps } from '../ops.mjs';

const exec = promisify(execFile);
const LOGIN = { status: 302, headers: new Headers({ location: 'https://team.cloudflareaccess.com/login' }) };
const config = { domain: 'muse.test', team: 'team', tunnelId: '11111111-2222-4333-8444-555555555555', googleModel: 'gemini-3.7-flash',
  hostWriter: 'dennis', feedbackUrl: 'https://feedback.test/', privacyUrl: 'https://privacy.test/', alertUrl: 'https://alert.test/ping' };
const person = (name, digit, image = 'muse-beta:1') => ({ name, email: `${name}@mail.test`, aud: digit.repeat(64), image });

/** A pretend server: real files in a temporary folder, recorded commands, simulated mounts and snapshots. */
async function server(t, { fail = () => false, respond, passthrough = [] } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-ops-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'srv'), secrets = path.join(base, 'etc'), fstab = path.join(base, 'fstab');
  await fs.mkdir(secrets); await fs.writeFile(fstab, '# existing\n');
  await fs.writeFile(path.join(secrets, 'restic.env'), `RESTIC_REPOSITORY=${path.join(base, 'repo')}\nRESTIC_PASSWORD=test-only\n`);
  const s = { root, secrets, fstab, base, calls: [], logs: [], pings: [], mounted: new Set(), snapshots: [], fail, respond: respond ?? (() => LOGIN) };
  const run = async (command, args, options = {}) => {
    const line = [command, ...args].join(' ');
    s.calls.push(line);
    if (s.fail(line)) throw new Error(`failed: ${line}`);
    if (passthrough.includes(command)) return exec(command, args, { ...options, env: { ...process.env, ...options.env } });
    if (command === 'fallocate') await fs.writeFile(args.at(-1), '');
    if (command === 'mountpoint' && !s.mounted.has(args.at(-1))) throw new Error('not a mountpoint');
    if (command === 'mount') s.mounted.add(args.at(-1));
    if (command === 'umount') { s.mounted.delete(args.at(-1)); await fs.rm(path.join(args.at(-1), 'data'), { recursive: true }); } // Unmounting hides the files.
    if (command === 'restic' && args[0] === 'snapshots') {
      const tag = args[args.indexOf('--tag') + 1];
      return { stdout: JSON.stringify(s.snapshots.filter(item => item.tags.includes(tag))) };
    }
    if (command === 'restic' && args[0] === 'restore') {
      const snapshot = s.snapshots.find(item => item.id === args[1]);
      const target = path.join(args[args.indexOf('--target') + 1], snapshot.paths[0]);
      await fs.mkdir(path.join(target, 'projects/old.muse'), { recursive: true }); await fs.mkdir(path.join(target, 'config'));
    }
    return { stdout: '' };
  };
  s.ops = createOps({ root, secrets, fstab, run, sleep: async () => {}, now: () => new Date('2026-12-29T03:00:00Z'), log: line => s.logs.push(line),
    fetch: async (url, options) => { if (url === config.alertUrl) { s.pings.push(url); return { ok: true, status: 200 }; } return s.respond(url, options); } });
  await s.ops.init(config);
  s.registry = async () => JSON.parse(await fs.readFile(path.join(root, 'writers.json'), 'utf8'));
  s.tunnel = () => fs.readFile(path.join(root, 'tunnel.yml'), 'utf8');
  s.data = name => path.join(root, 'writers', name, 'data');
  s.at = part => s.calls.findIndex(line => line.includes(part));
  return s;
}

test('adding a writer prepares their disk, starts the copy, then opens the address', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  const order = ['fallocate -l 10G', 'mkfs.ext4', 'mount ', 'chown -R 1000:1000', 'up -d --wait', '--force-recreate cloudflared'].map(s.at);
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), JSON.stringify(s.calls, null, 1));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(s.data('sam'), 'config/settings.json'), 'utf8')), { defaultProvider: 'google', googleModel: 'gemini-3.7-flash' });
  assert.match(await fs.readFile(s.fstab, 'utf8'), /# existing\n.*sam\.img .*writers\/sam ext4 loop,nofail/);
  assert.equal((await s.registry())[0].pending, undefined);
  assert.match(await s.tunnel(), /sam\.muse\.test/);
  assert.match(s.logs.join('\n'), /https:\/\/sam\.muse\.test/);
});

test('an address that is not behind the login is closed again and no link is given', async t => {
  const s = await server(t, { respond: () => ({ status: 200, headers: new Headers() }) });
  await assert.rejects(s.ops.add(person('sam', 'a')), /login/i);
  assert.doesNotMatch(await s.tunnel(), /sam\.muse\.test/);
  assert.match(s.calls.at(-1), /--force-recreate cloudflared/);
  assert.doesNotMatch(s.logs.join('\n'), /https:\/\/sam/);
  assert.equal((await s.registry())[0].pending, true);
});

test('a failed disk leaves other writers alone, and a rerun finishes without wiping anything', async t => {
  const s = await server(t);
  await s.ops.add(person('ada', 'b'));
  const before = await fs.readFile(path.join(s.root, 'compose.yml'), 'utf8');
  s.calls.length = 0;
  s.fail = line => line.startsWith('mkfs');
  await assert.rejects(s.ops.add(person('sam', 'a')), /mkfs/);
  assert.equal((await s.registry()).length, 1);
  assert.equal(await fs.readFile(path.join(s.root, 'compose.yml'), 'utf8'), before);
  assert.equal(s.at('docker compose'), -1);

  s.fail = line => line.includes('up -d --wait');
  await assert.rejects(s.ops.add(person('sam', 'a')), /up -d/);
  await fs.writeFile(path.join(s.data('sam'), 'projects/story.txt'), 'keep me');
  s.fail = () => false; s.calls.length = 0;
  await s.ops.add(person('sam', 'a'));
  assert.equal(s.at('mkfs'), -1); assert.equal(s.at('fallocate'), -1);
  assert.equal(await fs.readFile(path.join(s.data('sam'), 'projects/story.txt'), 'utf8'), 'keep me');
  assert.equal((await fs.readFile(s.fstab, 'utf8')).match(/sam\.img/g).length, 1);
  await assert.rejects(s.ops.add(person('sam', 'a')), /already exists/);
});

test('two commands cannot run at once', async t => {
  let release; const s = await server(t, { respond: () => new Promise(resolve => { release = () => resolve(LOGIN); }) });
  const first = s.ops.add(person('sam', 'a'));
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(s.ops.add(person('ada', 'b')), /Another beta command/);
  release(); await first;
});

test('removing a writer closes the address first, backs up, and keeps their files', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a')); await s.ops.add(person('ada', 'b'));
  s.calls.length = 0;
  await s.ops.remove('sam');
  assert.ok(s.at('--force-recreate cloudflared') < s.at('restic backup') && s.at('restic backup') < s.at('rm --stop --force sam'));
  assert.doesNotMatch(await s.tunnel(), /sam/); assert.match(await s.tunnel(), /ada/);
  assert.ok((await s.registry()).find(item => item.name === 'sam').removed);
  await fs.access(path.join(s.root, 'disks/sam.img'));
});

test('if the final backup fails, the address stays closed and nothing is discarded', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.fail = line => line.startsWith('restic backup');
  await assert.rejects(s.ops.remove('sam'));
  assert.doesNotMatch(await s.tunnel(), /sam/);
  assert.equal((await s.registry())[0].removed, undefined);
});

test('updates reach the host copy first and roll back when unhealthy', async t => {
  const s = await server(t);
  await s.ops.add(person('dennis', 'd')); await s.ops.add(person('sam', 'a'));
  await assert.rejects(s.ops.update('--all', 'muse-beta:2'), /dennis/);
  await s.ops.update('dennis', 'muse-beta:2');
  let ups = 0;
  s.fail = line => line.includes('up -d --wait') && ++ups === 2; // The first start follows the backup; the second is the new version.
  await assert.rejects(s.ops.update('--all', 'muse-beta:2'), /previous version/);
  assert.equal((await s.registry()).find(item => item.name === 'sam').image, 'muse-beta:1');
  assert.equal(ups, 3);
  s.fail = () => false;
  await s.ops.update('--all', 'muse-beta:2');
  assert.match(await fs.readFile(path.join(s.root, 'compose.yml'), 'utf8'), /muse-beta:2/);
});

test('nightly backup covers everyone, restarts copies after a failure, and reports only full success', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a')); await s.ops.add(person('ada', 'b'));
  s.calls.length = 0;
  await s.ops.backup('--all');
  assert.ok(s.at('stop --timeout 20 sam') < s.at('restic backup --tag writer:sam') && s.at('restic backup --tag writer:sam') < s.at('up -d --wait'));
  assert.match(s.calls[s.at('restic backup --tag writer:sam')], /--exclude \S+sam\/data\/config\/archive-jobs/);
  assert.ok(s.at('restic backup --tag config') > 0);
  assert.ok(s.at('restic forget --group-by tags --keep-daily 14 --keep-weekly 8 --prune') > 0);
  assert.equal(s.pings.length, 1);

  s.calls.length = 0;
  s.fail = line => line.startsWith('restic backup --tag writer:sam');
  await assert.rejects(s.ops.backup('--all'), /sam/);
  assert.ok(s.calls.slice(s.at('writer:sam')).some(line => /up -d --wait .*sam$/.test(line)));
  assert.ok(s.at('restic backup --tag writer:ada') > 0);
  assert.equal(s.pings.length, 1);
});

test('a missing disk is reported instead of backing up an empty folder', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.mounted.clear(); s.calls.length = 0;
  await assert.rejects(s.ops.backup('--all'), /disk/i);
  assert.equal(s.at('restic backup --tag writer:sam'), -1);
  assert.equal(s.pings.length, 0);
});

test('restore uses the chosen earlier backup, never the safety backup or another writer\'s', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [
    { id: 'aaaa1111', time: '2026-12-27T03:00:00Z', tags: ['writer:sam'], paths: [s.data('sam')] },
    { id: 'aaaa2222', time: '2026-12-28T03:00:00Z', tags: ['writer:sam'], paths: [s.data('sam')] },
    { id: 'bbbb1111', time: '2026-12-28T03:00:00Z', tags: ['writer:ada'], paths: [s.data('ada')] }];
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  await assert.rejects(s.ops.restore('sam', 'bbbb1111'), /No backup/);
  s.fail = line => line.startsWith('restic backup');
  await assert.rejects(s.ops.restore('sam'));
  await fs.access(path.join(s.data('sam'), 'projects/new.muse'));
  s.fail = () => false; s.calls.length = 0;
  await s.ops.restore('sam');
  assert.ok(s.at('restic backup --tag writer:sam') < s.at('restic restore aaaa2222'));
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['old.muse']);
});

test('a restore that will not start puts the current files back', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [{ id: 'aaaa1111', time: '2026-12-27T03:00:00Z', tags: ['writer:sam'], paths: [s.data('sam')] }];
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  s.fail = line => line.includes('up -d --wait') && s.at('restic restore') > 0 && s.calls.filter(item => item.includes('up -d --wait')).length === s.failAt;
  s.failAt = s.calls.filter(item => item.includes('up -d --wait')).length + 2; // One start after the safety backup, then the restored copy.
  await assert.rejects(s.ops.restore('sam'), /put back/);
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['new.muse']);
});

test('deleting needs the name typed again and erases only that writer', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a')); await s.ops.add(person('ada', 'b'));
  s.snapshots = [{ id: 'aaaa1111', time: '1', tags: ['writer:sam'], paths: ['/x'] }, { id: 'bbbb1111', time: '1', tags: ['writer:ada'], paths: ['/y'] }];
  await assert.rejects(s.ops.destroy('sam', { confirm: 'sam' }), /Remove/);
  await s.ops.remove('sam');
  await assert.rejects(s.ops.destroy('sam', { confirm: 'yes' }), /--confirm sam/);
  s.fail = line => line.startsWith('umount');
  await assert.rejects(s.ops.destroy('sam', { confirm: 'sam' }));
  await fs.access(path.join(s.root, 'disks/sam.img'));
  s.fail = () => false; s.calls.length = 0;
  await s.ops.destroy('sam', { confirm: 'sam' });
  assert.ok(s.calls.includes('restic forget aaaa1111 --prune'));
  await assert.rejects(fs.access(path.join(s.root, 'disks/sam.img')));
  await fs.access(path.join(s.root, 'disks/ada.img'));
  assert.doesNotMatch(await fs.readFile(s.fstab, 'utf8'), /sam/); assert.match(await fs.readFile(s.fstab, 'utf8'), /ada/);
  assert.deepEqual((await s.registry()).map(item => item.name), ['ada']);
});

test('after a reboot, disks are mounted before copies start', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.mounted.clear(); s.calls.length = 0;
  await s.ops.up();
  assert.ok(s.at('mount ') >= 0 && s.at('mount ') < s.at('up -d'));
});

test('importing a large archive always restarts the writer\'s copy', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  const zip = path.join(s.base, 'big.zip'); await fs.writeFile(zip, 'zip');
  s.respond = () => { throw new Error('temporary copy failed'); };
  s.calls.length = 0;
  await assert.rejects(s.ops.importArchive('sam', zip), /temporary copy/);
  const started = s.calls[s.at('docker run')];
  assert.match(started, /-p 127\.0\.0\.1::5178/); assert.doesNotMatch(started, /MAX_RESTORE/);
  assert.ok(s.calls.some(line => line.startsWith('docker rm --force')));
  assert.match(s.calls.at(-1), /up -d --wait .*sam$/);
});

test('real restic: back up, change, restore, then erase', { skip: process.env.MUSE_RESTIC_TEST !== '1' && 'set MUSE_RESTIC_TEST=1' }, async t => {
  const s = await server(t, { passthrough: ['restic'] });
  const env = { ...process.env, RESTIC_REPOSITORY: path.join(s.base, 'repo'), RESTIC_PASSWORD: 'test-only' };
  await exec('restic', ['init'], { env });
  await s.ops.add(person('sam', 'a')); await s.ops.add(person('ada', 'b'));
  const chapter = path.join(s.data('sam'), 'projects/chapter.md');
  await fs.writeFile(chapter, 'First draft — é\n');
  await s.ops.backup('--all');
  await fs.writeFile(chapter, 'Overwritten');
  await s.ops.restore('sam');
  assert.equal(await fs.readFile(chapter, 'utf8'), 'First draft — é\n');
  await s.ops.remove('sam'); await s.ops.destroy('sam', { confirm: 'sam' });
  const list = async tag => JSON.parse((await exec('restic', ['snapshots', '--json', '--tag', tag], { env })).stdout) ?? [];
  assert.equal((await list('writer:sam')).length, 0);
  assert.equal((await list('writer:ada')).length, 1);
});
