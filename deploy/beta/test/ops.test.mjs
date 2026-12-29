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
const snapshot = (s, name, id, time, tags = []) => ({ id, time, tags: [`writer:${name}`, ...tags], paths: [s.data(name)] });
const person = (name, digit, image = 'muse-beta:1') => ({ name, email: `${name}@mail.test`, aud: digit.repeat(64), image });

/** A pretend server: real files in a temporary folder, recorded commands, simulated mounts and snapshots. */
async function server(t, { fail = () => false, respond, passthrough = [], during = async () => {}, freeBytes = 500 * 1024 ** 3 } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-ops-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'srv'), secrets = path.join(base, 'etc'), fstab = path.join(base, 'fstab');
  await fs.mkdir(secrets); await fs.writeFile(fstab, '# existing\n');
  await fs.writeFile(path.join(secrets, 'restic.env'), `RESTIC_REPOSITORY=${path.join(base, 'repo')}\nRESTIC_PASSWORD=test-only\n`);
  const s = { root, secrets, fstab, base, calls: [], logs: [], pings: [], mounted: new Map(), stopped: new Set(), snapshots: [], freeBytes, interrupted: false, during, fail, respond: respond ?? (() => LOGIN) };
  const run = async (command, args, options = {}) => {
    const line = [command, ...args].join(' ');
    s.calls.push(line);
    if (s.fail(line)) throw new Error(`failed: ${line}`);
    if (passthrough.includes(command)) return exec(command, args, { ...options, env: { ...process.env, ...options.env } });
    await s.during(line);
    const last = args.at(-1);
    if (command === 'git' && args.includes('rev-parse')) return { stdout: `${s.commit}\n` };
    if (command === 'docker' && args[0] === 'build') s.images.add(args[2]);
    if (line.startsWith('docker image inspect') && s.images && !s.images.has(last)) throw new Error('no such image');
    if (command === 'fallocate') { await fs.mkdir(last); } // A folder stands in for the disk file; mounting links to it.
    if (command === 'mountpoint' && !s.mounted.has(last)) throw new Error('not a mountpoint');
    if (command === 'mount') {
      await fs.rmdir(last); // Like the real thing, needs an existing folder. Our folders are always empty underneath.
      await fs.symlink(await fs.realpath(args.at(-2)), last); s.mounted.set(last, true);
    }
    if (command === 'umount') { await fs.unlink(last); await fs.mkdir(last); s.mounted.delete(last); }
    if (command === 'docker' && args.includes('stop')) s.stopped.add(last);
    if (command === 'docker' && args.includes('up')) s.stopped.delete(last);
    if (command === 'restic' && args[0] === 'snapshots') {
      const tag = args[args.indexOf('--tag') + 1];
      return { stdout: JSON.stringify(s.snapshots.filter(item => item.tags.includes(tag))) };
    }
    if (command === 'restic' && args[0] === 'restore') {
      const snapshot = s.snapshots.find(item => item.id === args[1]);
      const target = path.join(args[args.indexOf('--target') + 1], snapshot.paths[0]);
      if (snapshot.tags.includes('config')) {
        for (const file of snapshot.paths) { const to = path.join(args[args.indexOf('--target') + 1], file); await fs.mkdir(path.dirname(to), { recursive: true }); await fs.writeFile(to, snapshot.files[path.basename(file)]); }
      } else { await fs.mkdir(path.join(target, 'projects/old.muse'), { recursive: true }); await fs.mkdir(path.join(target, 'config')); }
    }
    return { stdout: '' };
  };
  s.ops = createOps({ root, secrets, fstab, run, lockFile: path.join(base, 'lock'), freeBytes: async () => s.freeBytes, interrupted: () => s.interrupted, sleep: async () => {}, now: () => new Date('2026-12-29T03:00:00Z'), log: line => s.logs.push(line),
    fetch: async (url, options) => { if (url === config.alertUrl) { s.pings.push(url); return { ok: true, status: 200 }; } return s.respond(url, options); } });
  s.unmountAll = async () => { for (const at of s.mounted.keys()) { await fs.unlink(at); await fs.mkdir(at); } s.mounted.clear(); };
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
  const order = ['fallocate -l 10G', 'mkfs.ext4', 'mount ', 'chown -R 1000:1000', 'up -d --wait', '--force-recreate --wait'].map(s.at);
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
  assert.match(s.calls.at(-1), /--force-recreate --wait/);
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
  assert.ok(s.at('--force-recreate --wait') < s.at('restic backup') && s.at('restic backup') < s.at('rm --stop --force sam'));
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
  s.fail = line => line.includes('up -d --wait') && line.endsWith(' sam') && ++ups === 1;
  await assert.rejects(s.ops.update('--all', 'muse-beta:2'), /previous version/);
  assert.equal((await s.registry()).find(item => item.name === 'sam').image, 'muse-beta:1');
  assert.equal(ups, 2);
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
  await s.unmountAll(); s.calls.length = 0;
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
  assert.ok(s.at('restic backup --tag writer:sam --tag safety') >= 0 && s.at('restic backup --tag writer:sam') < s.at('restic restore aaaa2222'));
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['old.muse']);
});

test('a restore that will not start puts the current files back', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [snapshot(s, 'sam', 'aaaa1111', '2026-12-27T03:00:00Z')];
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  let starts = 0;
  s.fail = line => /up -d --wait .*sam$/.test(line) && ++starts === 1;
  await assert.rejects(s.ops.restore('sam'), /put back/);
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['new.muse']);
  assert.equal(s.stopped.has('sam'), false);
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
  assert.ok(s.calls.includes('restic forget aaaa1111'));
  assert.ok(s.at('restic prune') > s.at('restic forget aaaa1111'));
  assert.deepEqual(await fs.readdir(path.join(s.root, 'disks')), ['ada.img']);
  assert.doesNotMatch(await fs.readFile(s.fstab, 'utf8'), /sam/); assert.match(await fs.readFile(s.fstab, 'utf8'), /ada/);
  assert.deepEqual((await s.registry()).map(item => item.name), ['ada']);
});

test('after a reboot, disks are mounted before copies start', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  await s.unmountAll(); s.calls.length = 0;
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

test('a page saved while a restore is starting is never lost', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [snapshot(s, 'sam', 'aaaa1111', '2026-12-27T03:00:00Z')];
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  const online = [];
  s.during = async line => { if (/^restic (backup|restore)/.test(line)) online.push([line.split(' ')[1], !s.stopped.has('sam')]); };
  await s.ops.restore('sam');
  assert.deepEqual(online, [['backup', false], ['restore', false]]);
  assert.equal(s.stopped.has('sam'), false);
});

test('a copy that cannot start can still be restored, updated, removed, and erased', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  s.snapshots = [snapshot(s, 'sam', 'aaaa1111', '2026-12-27T03:00:00Z')];
  let restored = false;
  s.during = async line => { if (line.startsWith('restic restore')) restored = true; };
  s.fail = line => /up -d --wait .*sam$/.test(line) && !restored;
  await s.ops.restore('sam');
  s.fail = line => /up -d --wait .*sam$/.test(line) && !s.fixed;
  s.during = async line => { if (line === 'docker image inspect muse-beta:2') s.fixed = true; };
  await s.ops.update('sam', 'muse-beta:2');
  s.fail = line => /up -d --wait .*sam$/.test(line);
  await s.ops.remove('sam');
  await s.ops.destroy('sam', { confirm: 'sam' });
  assert.deepEqual(await s.registry(), []);
});

test('a removal can finish without a final backup, but only when asked', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.fail = line => line.startsWith('restic backup');
  await assert.rejects(s.ops.remove('sam'), /--without-final-backup/);
  await s.ops.remove('sam', { withoutBackup: true });
  assert.ok((await s.registry())[0].removed);
});

test('an unfinished writer does not break the nightly backup', async t => {
  const s = await server(t);
  await s.ops.add(person('ada', 'b'));
  s.fail = line => /up -d --wait .*sam$/.test(line);
  await assert.rejects(s.ops.add(person('sam', 'a')));
  await s.ops.backup('--all');
  assert.equal(s.pings.length, 1);
  await s.ops.up();
});

test('a failed restore leaves no clutter on the server or the writer\'s disk', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [snapshot(s, 'sam', 'aaaa1111', '2026-12-27T03:00:00Z')];
  await fs.mkdir(path.join(s.data('sam'), 'projects/new.muse'));
  s.fail = line => line.startsWith('restic restore');
  await assert.rejects(s.ops.restore('sam'), /restic restore/);
  assert.deepEqual(await fs.readdir(path.join(s.root, 'disks')), ['sam.img']);
  assert.deepEqual(await fs.readdir(path.join(s.root, 'writers/sam')), ['data']);
  assert.equal(s.mounted.size, 1); assert.equal(s.stopped.has('sam'), false);
});

test('a restore cut off mid-swap recovers the earlier disk', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  await fs.writeFile(path.join(s.data('sam'), 'projects/story.txt'), 'keep me');
  await s.unmountAll();
  await fs.rename(path.join(s.root, 'disks/sam.img'), path.join(s.root, 'disks/sam.img.previous'));
  await s.ops.up();
  assert.equal(await fs.readFile(path.join(s.data('sam'), 'projects/story.txt'), 'utf8'), 'keep me');
});

test('a disk is not started when the server lacks room, and a failed one is cleaned up', async t => {
  const s = await server(t, { freeBytes: 11 * 1024 ** 3 });
  await assert.rejects(s.ops.add(person('sam', 'a')), /free space/i);
  assert.equal(s.at('fallocate'), -1);
  s.freeBytes = 50 * 1024 ** 3; s.fail = line => line.startsWith('mkfs');
  await assert.rejects(s.ops.add(person('sam', 'a')), /mkfs/);
  assert.deepEqual(await fs.readdir(path.join(s.root, 'disks')), []);
});

test('a tunnel that is not connected is not reported as ready', async t => {
  const s = await server(t);
  s.fail = line => line.includes('--force-recreate') && line.includes('--wait');
  await assert.rejects(s.ops.add(person('sam', 'a')), /tunnel/i);
  assert.doesNotMatch(s.logs.join('\n'), /Ready/);
  assert.ok(s.at(`chown 0:0 ${path.join(s.secrets, 'tunnel.json')}`) >= 0);
});

test('backups can be listed, and "latest" skips safety backups', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [snapshot(s, 'sam', 'cccc3333', '2026-12-29T03:00:00Z', ['safety']), snapshot(s, 'sam', 'aaaa2222', '2026-12-28T01:00:00-05:00'), snapshot(s, 'sam', 'aaaa1111', '2026-12-28T05:00:00Z')];
  s.logs.length = 0;
  await s.ops.snapshots('sam');
  assert.match(s.logs.join('\n'), /aaaa1111[\s\S]*aaaa2222[\s\S]*cccc3333.*before a restore/);
  await s.ops.restore('sam');
  assert.ok(s.at('restic restore aaaa2222') > 0);
  await s.ops.restore('sam', 'cccc3333');
  assert.ok(s.at('restic restore cccc3333') > 0);
});

test('a lost server can be rebuilt, and a failed first restore does not open an empty Muse', async t => {
  const old = await server(t);
  await old.ops.add(person('sam', 'a'));
  const files = { 'beta.json': await fs.readFile(path.join(old.root, 'beta.json'), 'utf8'), 'writers.json': await fs.readFile(path.join(old.root, 'writers.json'), 'utf8') };
  const s = await server(t);
  await fs.rm(s.root, { recursive: true });
  s.snapshots = [{ id: 'dddd1111', time: '2026-12-28T03:00:00Z', tags: ['config'], paths: ['beta.json', 'writers.json'].map(file => path.join(s.root, file)), files },
    snapshot(s, 'sam', 'aaaa1111', '2026-12-28T03:00:00Z')];
  await s.ops.recover();
  await s.ops.set({ tunnelId: '99999999-2222-4333-8444-555555555555' });
  assert.match(await s.tunnel(), /99999999-/);
  s.fail = line => line.startsWith('restic restore');
  await assert.rejects(s.ops.restore('sam'));
  await assert.rejects(s.ops.up(), /sam/);
  s.fail = () => false;
  await s.ops.restore('sam');
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['old.muse']);
  await s.ops.up();
  await assert.rejects(s.ops.recover(), /already set up/);
});

test('an interruption stops the backup, restarts the copy, and leaves the rest alone', async t => {
  const s = await server(t);
  await s.ops.add(person('ada', 'b')); await s.ops.add(person('sam', 'a'));
  s.calls.length = 0;
  s.during = async line => { if (line.startsWith('restic backup --tag writer:ada')) { s.interrupted = true; throw new Error('killed'); } };
  await assert.rejects(s.ops.backup('--all'), /interrupted/i);
  assert.equal(s.stopped.has('ada'), false);
  assert.equal(s.at('stop --timeout 20 sam'), -1); assert.equal(s.at('restic forget'), -1);
  assert.equal(s.pings.length, 0);
});

test('a leftover or damaged lock does not block later commands', async t => {
  const s = await server(t);
  for (const content of ['', '0', 'garbage', '999999999']) {
    await fs.writeFile(path.join(s.base, 'lock'), content);
    await s.ops.up();
  }
  await s.ops.add(person('sam', 'a')); s.calls.length = 0;
  await s.ops.backup('sam');
  assert.ok(s.at('restic unlock') >= 0 && s.at('restic unlock') < s.at('restic backup'));
});

test('erasing again after a failed prune still prunes', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a')); await s.ops.remove('sam');
  s.fail = line => line.startsWith('restic prune');
  await assert.rejects(s.ops.destroy('sam', { confirm: 'sam' }));
  s.fail = () => false; s.calls.length = 0;
  await s.ops.destroy('sam', { confirm: 'sam' });
  assert.ok(s.at('restic prune') >= 0);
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

  // A replacement server: only the backup store and its password survive.
  await s.ops.backup('--all');
  const fresh = await server(t, { passthrough: ['restic'] });
  await fs.rm(fresh.root, { recursive: true });
  await fs.copyFile(path.join(s.secrets, 'restic.env'), path.join(fresh.secrets, 'restic.env'));
  await fresh.ops.recover();
  assert.deepEqual(await fresh.registry(), await s.registry());
  assert.equal(JSON.parse(await fs.readFile(path.join(fresh.root, 'beta.json'), 'utf8')).domain, config.domain);
  assert.match(fresh.logs.join('\n'), /beta restore sam/);
  await fresh.ops.restore('sam');
  assert.equal(await fs.readFile(path.join(fresh.data('sam'), 'projects/chapter.md'), 'utf8'), 'First draft — é\n');

  await s.ops.remove('sam'); await s.ops.destroy('sam', { confirm: 'sam' });
  const list = async tag => JSON.parse((await exec('restic', ['snapshots', '--json', '--tag', tag], { env })).stdout) ?? [];
  assert.equal((await list('writer:sam')).length, 0);
  assert.equal((await list('writer:ada')).length, 1);
});

test('a version is built from the commit recorded for it, and never replaced', async t => {
  const s = await server(t);
  s.images = new Set(); s.commit = 'c'.repeat(40);
  await s.ops.build('0.1.0', '/src');
  await assert.rejects(s.ops.build('0.1.0', '/src'), /already exists/);
  s.images.clear(); s.commit = 'd'.repeat(40); s.calls.length = 0; // A replacement server with newer code.
  await s.ops.build('0.1.0', '/src');
  assert.ok(s.calls.some(line => line.includes('worktree add') && line.endsWith('c'.repeat(40))));
});

test('a damaged disk can be restored over, and is kept aside', async t => {
  const s = await server(t);
  await s.ops.add(person('sam', 'a'));
  s.snapshots = [snapshot(s, 'sam', 'aaaa1111', '2026-12-27T03:00:00Z')];
  await fs.writeFile(path.join(s.data('sam'), 'projects/unsaved.txt'), 'maybe recoverable');
  await s.unmountAll();
  let restoring = false;
  s.during = async line => { if (line.startsWith('restic restore')) restoring = true; };
  const damaged = line => line.startsWith('mount ') && line.endsWith('writers/sam') && !restoring;

  s.fail = line => damaged(line) || line.startsWith('restic restore');
  await assert.rejects(s.ops.restore('sam'), /damaged|not restored/);
  assert.deepEqual(await fs.readdir(path.join(s.root, 'disks')), ['sam.img']);

  s.fail = damaged;
  await s.ops.restore('sam');
  assert.deepEqual(await fs.readdir(path.join(s.data('sam'), 'projects')), ['old.muse']);
  const aside = (await fs.readdir(path.join(s.root, 'disks'))).find(file => file.includes('damaged'));
  assert.equal(await fs.readFile(path.join(s.root, 'disks', aside, 'data/projects/unsaved.txt'), 'utf8'), 'maybe recoverable');
  assert.match(s.logs.join('\n'), /damaged/);
});
