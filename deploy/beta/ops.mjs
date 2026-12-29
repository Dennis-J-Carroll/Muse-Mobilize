// MM-beta operations. Commands and network access are passed in so tests can stand in for a server.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { SECRETS_DIR, active, loginLocation, renderCompose, renderTunnel, validateImage, validateName, validateWriter, writerEnvironment } from './lib.mjs';

const DISK_SIZE = '10G';
const DISK_SPACE = 12 * 1024 ** 3; // One disk, plus room for the server itself.
const exists = file => fs.access(file).then(() => true, () => false);
const absent = error => { if (error.code !== 'ENOENT') throw error; };
const discard = file => fs.rm(file, { recursive: true, force: true });
const freeSpace = async folder => { const { bavail, bsize } = await fs.statfs(folder); return bavail * bsize; };

async function writeAtomic(file, text, mode = 0o600) {
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, text, { mode });
  await fs.rename(temporary, file);
}

export function createOps({ root = '/srv/muse-beta', secrets = SECRETS_DIR, fstab = '/etc/fstab', lockFile = '/run/muse-beta.lock',
  run, fetch, sleep, now = () => new Date(), log, freeBytes = freeSpace, interrupted = () => false }) {
  const at = (...parts) => path.join(root, ...parts);
  const home = name => at('writers', name);
  const data = name => at('writers', name, 'data');
  const image = name => at('disks', `${name}.img`);
  const compose = (...args) => run('docker', ['compose', '-f', at('compose.yml'), ...args]);
  const start = name => compose('up', '-d', '--wait', '--wait-timeout', '90', name);
  const stop = name => compose('stop', '--timeout', '20', name);
  const checkpoint = () => { if (interrupted()) throw new Error('Interrupted. The remaining steps were not done.'); };

  /** Replaces the tunnel, which reads its settings only when created, and waits until Cloudflare is connected. */
  async function reloadTunnel() {
    const credentials = path.join(secrets, 'tunnel.json');
    try {
      await run('chown', ['0:0', credentials]); // The tunnel cannot read another user's private file.
      await run('chmod', ['600', credentials]);
      await compose('up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '90', 'cloudflared');
    } catch (error) {
      throw new Error(`The Cloudflare tunnel did not connect. Check ${credentials} and the tunnel ID. ${error.message}`);
    }
  }
  /** Closing an address must work even when the tunnel cannot reach Cloudflare. */
  const closeAddress = () => reloadTunnel().catch(() => compose('up', '-d', '--no-deps', '--force-recreate', 'cloudflared'));

  async function readJson(file) {
    try { return JSON.parse(await fs.readFile(at(file), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw new Error('MM-beta is not set up here yet. Run "beta init" first.'); throw error; }
  }
  const settings = async () => ({ ...await readJson('beta.json'), root, secrets });
  const registry = () => readJson('writers.json');
  const save = writers => writeAtomic(at('writers.json'), JSON.stringify(writers, null, 2) + '\n');
  async function find(name) {
    const writer = (await registry()).find(item => item.name === name);
    if (!writer) throw new Error(`There is no writer called "${name}".`);
    return writer;
  }
  async function change(name, patch) {
    await save((await registry()).map(item => item.name === name ? { ...item, ...patch } : item));
  }
  async function sync(writers) {
    const beta = await settings(), list = writers ?? await registry();
    const composeText = renderCompose(beta, list), tunnelText = renderTunnel(beta, list); // Check both before replacing either.
    await writeAtomic(at('compose.yml'), composeText);
    await writeAtomic(at('tunnel.yml'), tunnelText);
  }

  async function locked(work) {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    // Linking a finished file means no other command can ever see a lock without its owner.
    const mine = `${lockFile}.${process.pid}.${Math.random().toString(36).slice(2)}`;
    await fs.writeFile(mine, String(process.pid));
    try {
      try { await fs.link(mine, lockFile); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(await fs.readFile(lockFile, 'utf8'));
        let running = Number.isInteger(pid) && pid > 0;
        if (running) try { process.kill(pid, 0); } catch (cause) { running = cause.code === 'EPERM'; }
        if (running) throw new Error('Another beta command is running. Wait for it to finish, then try again.');
        await fs.rm(lockFile, { force: true }); await fs.link(mine, lockFile); // The earlier command stopped without cleaning up.
      }
    } finally { await fs.rm(mine, { force: true }); }
    unlocked = false;
    try { return await work(); } finally { await fs.rm(lockFile, { force: true }); }
  }

  /* ------------------------------------------------------------------ disks */

  const mounted = folder => run('mountpoint', ['-q', folder]).then(() => true, () => false);
  async function mount(file, folder) {
    await fs.mkdir(folder, { recursive: true });
    if (!await mounted(folder)) await run('mount', ['-o', 'loop,nodev,nosuid', file, folder]);
  }
  async function unmount(folder) { if (await mounted(folder)) await run('umount', [folder]); }
  async function requireDisk(name) {
    if (!await mounted(home(name))) throw new Error(`The disk for "${name}" is not mounted. Run "beta up", then try again.`);
  }
  async function mountDisk(name) {
    // A restore was cut off between setting the old disk aside and putting the new one in place.
    if (!await exists(image(name)) && await exists(`${image(name)}.previous`)) await fs.rename(`${image(name)}.previous`, image(name));
    if (!await exists(image(name))) throw new Error(`The disk file for "${name}" is missing. Run "beta restore ${name}".`);
    await mount(image(name), home(name));
  }
  async function makeDisk(file) {
    await fs.mkdir(at('disks'), { recursive: true, mode: 0o700 });
    await discard(file); // Unfinished, from an interrupted command.
    if (await freeBytes(at('disks')) < DISK_SPACE) throw new Error('Not enough free space on the server. A writer\'s disk needs 12 GB free.');
    try {
      await run('fallocate', ['-l', DISK_SIZE, file]);
      await run('mkfs.ext4', ['-q', '-F', file]);
    } catch (error) { await discard(file); throw error; }
  }
  async function rememberDisk(name) {
    const table = await fs.readFile(fstab, 'utf8');
    if (table.includes(`${image(name)} `)) return;
    await writeAtomic(fstab, `${table}${table && !table.endsWith('\n') ? '\n' : ''}${image(name)} ${home(name)} ext4 loop,nofail,nodev,nosuid 0 2\n`, 0o644);
  }
  async function ensureDisk(name) {
    if (!await exists(image(name)) && !await exists(`${image(name)}.previous`)) {
      // Only a finished disk gets its real name, so a rerun never formats one that may hold writing.
      await makeDisk(`${image(name)}.new`);
      await fs.rename(`${image(name)}.new`, image(name));
    }
    await rememberDisk(name);
    await mountDisk(name);
  }
  async function prepareData(folder) {
    const beta = await settings();
    for (const part of ['config', 'projects']) await fs.mkdir(path.join(folder, part), { recursive: true });
    const file = path.join(folder, 'config/settings.json');
    if (!await exists(file)) await writeAtomic(file, JSON.stringify({ defaultProvider: 'google', googleModel: beta.googleModel }, null, 2) + '\n');
    await run('chown', ['-R', '1000:1000', folder]);
  }

  /* ---------------------------------------------------------------- backups */

  async function resticEnvironment() {
    const env = {};
    for (const line of (await fs.readFile(path.join(secrets, 'restic.env'), 'utf8')).split('\n')) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
      if (match) env[match[1]] = match[2];
    }
    return env;
  }
  let unlocked = false;
  async function restic(args) {
    const env = await resticEnvironment();
    // Clears only locks left by commands that no longer run. Otherwise one crash blocks every later cleanup.
    if (!unlocked) { await run('restic', ['unlock'], { env }); unlocked = true; }
    return run('restic', args, { env });
  }
  const tag = name => `writer:${name}`;
  async function snapshots(label) {
    const { stdout } = await restic(['snapshots', '--json', '--tag', label]);
    return (JSON.parse(stdout || '[]') ?? []).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  }
  const isSafety = snapshot => snapshot.tags.includes('safety');

  /** Stops the copy and saves it. The caller decides what runs next, so a copy that cannot start can still be repaired. */
  async function archive(name, extra = []) {
    await requireDisk(name); // Otherwise an empty folder would be saved as the newest backup.
    await stop(name); // Stopped copies cannot change files halfway through.
    await restic(['backup', '--tag', tag(name), ...extra, '--exclude', path.join(data(name), 'config/archive-jobs'), data(name)]);
  }
  async function backupOne({ name, pending }) {
    await requireDisk(name);
    const problems = [];
    try { await archive(name); } catch (error) { problems.push(error.message); }
    // A pending writer has no address, and their copy may not work yet. Their files still count.
    if (!pending) try { await start(name); } catch (error) { problems.push(`The copy did not restart. ${error.message}`); }
    if (problems.length) throw new Error(problems.join('\n'));
  }
  async function backup(target) {
    if (target !== '--all') { await backupOne(await find(target)); log(`Backed up ${target}.`); return; }
    const failures = [];
    const attempt = async (label, work) => {
      checkpoint();
      try { await work(); } catch (error) { failures.push(`${label}: ${error.message}`); }
      checkpoint();
    };
    for (const writer of active(await registry())) await attempt(writer.name, () => backupOne(writer));
    await attempt('writer list', () => restic(['backup', '--tag', 'config', at('beta.json'), at('writers.json')]));
    await attempt('old backups', () => restic(['forget', '--group-by', 'tags', '--keep-daily', '14', '--keep-weekly', '8', '--prune']));
    if (failures.length) throw new Error(`Backup problems:\n${failures.join('\n')}`);
    // The alert service expects this every night, so silence also reveals a server that is off.
    const { alertUrl } = await settings();
    if (alertUrl) {
      const reply = await fetch(alertUrl, { signal: AbortSignal.timeout(10_000) });
      if (!reply.ok) throw new Error(`Backups finished, but the alert service answered ${reply.status}.`);
    }
    log('All backups finished.');
  }

  async function listSnapshots(name) {
    await find(name);
    const list = await snapshots(tag(name));
    if (!list.length) log(`No backups exist for ${name}.`);
    for (const item of list) log(`${item.id.slice(0, 8)}  ${new Date(item.time).toISOString().slice(0, 16).replace('T', ' ')} UTC${isSafety(item) ? '  saved before a restore' : ''}`);
  }

  /**
   * Builds the restored files on a new disk, then swaps disks. The current disk stays whole until the restored
   * copy runs, and a full disk cannot block its own recovery. The copy stays off throughout, so no new page is missed.
   */
  async function restore(name, wanted = 'latest') {
    const writer = await find(name);
    if (writer.removed) throw new Error(`"${name}" has been removed. Restore is for current writers.`);
    const list = await snapshots(tag(name));
    const chosen = wanted === 'latest' ? list.filter(item => !isSafety(item)).at(-1) : list.find(item => wanted.length >= 8 && item.id.startsWith(wanted));
    if (!chosen) throw new Error(`No backup "${wanted}" exists for "${name}".`);
    await sync();
    const file = image(name), fresh = `${file}.restoring`, staging = at('restoring', name);
    let previous = `${file}.previous`;
    const had = await exists(file) || await exists(previous);
    // A disk that cannot be opened must not block its own replacement. It is set aside, since it could not be backed up.
    const damaged = had && await mountDisk(name).then(() => false, error => {
      log(`${name}'s current disk will not open and may be damaged. Continuing without a safety backup. ${error.message}`);
      return true;
    });
    if (damaged) previous = `${file}.damaged-${now().toISOString().replace(/[:.]/g, '-')}`;
    const clearStaging = async () => { await unmount(staging); await fs.rmdir(staging).catch(absent); await discard(fresh); };
    let swapping = false;
    try {
      await clearStaging();
      if (had) {
        await stop(name);
        if (!damaged && (await fs.readdir(path.join(data(name), 'projects')).catch(absent))?.length) await archive(name, ['--tag', 'safety']);
      }
      await makeDisk(fresh);
      await mount(fresh, staging);
      const incoming = path.join(staging, 'incoming');
      await restic(['restore', chosen.id, '--target', incoming]);
      await fs.rename(path.join(incoming, chosen.paths[0]), path.join(staging, 'data'));
      await discard(incoming);
      await prepareData(path.join(staging, 'data'));
      await unmount(staging);
      checkpoint();

      swapping = true;
      await unmount(home(name));
      if (had) await fs.rename(file, previous);
      await fs.rename(fresh, file);
      await rememberDisk(name);
      await mountDisk(name);
      await start(name);
    } catch (error) {
      const problems = [error.message];
      const attempt = async work => { try { await work(); } catch (cause) { problems.push(cause.message); } };
      if (swapping) {
        await stop(name).catch(() => {});
        await attempt(async () => {
          await unmount(home(name));
          if (!had) await discard(file);
          else if (await exists(previous)) await fs.rename(previous, file).catch(async cause => {
            if (!['ENOTEMPTY', 'EEXIST'].includes(cause.code)) throw cause;
            await discard(file); await fs.rename(previous, file);
          });
        });
      }
      await attempt(clearStaging);
      if (had && !damaged) await attempt(async () => { await mountDisk(name); await start(name); });
      throw new Error(`${name} was not restored.${had ? ' The current files were kept or put back.' : ''} ${problems.join('\n')}`);
    }
    await clearStaging();
    if (damaged) log(`The damaged disk was kept as ${previous}. It uses 10 GB. Delete it when you no longer need it.`);
    else await discard(previous); // Also in the safety backup made above.
    log(`Restored ${name} from ${chosen.time}.`);
  }

  /** Restores a writer's own backup ZIP that is too large for the web link. */
  async function importArchive(name, zip) {
    const writer = await find(name), beta = await settings();
    if (writer.removed) throw new Error(`"${name}" has been removed.`);
    const { size } = await fs.stat(zip);
    await requireDisk(name);
    const helper = `muse-beta-import-${name}`;
    const removeHelper = () => run('docker', ['rm', '--force', helper]);
    await removeHelper().catch(() => {}); // Left over from an interrupted import.
    try {
      await stop(name);
      await run('docker', ['run', '--detach', '--init', '--name', helper, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
        '-p', '127.0.0.1::5178', '-v', `${data(name)}:/data`,
        ...Object.entries(writerEnvironment(beta)).flatMap(([key, value]) => ['-e', `${key}=${value}`]), writer.image]);
      const port = (await run('docker', ['port', helper, '5178/tcp'])).stdout.trim().split(':').at(-1);
      const call = async (route, options = {}) => {
        const reply = await fetch(`http://127.0.0.1:${port}/api${route}`, options);
        const body = await reply.json();
        if (!reply.ok) throw new Error(body.error ?? `Muse answered ${reply.status}.`);
        return body;
      };
      const post = (route, body) => call(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const settled = async (id, goal) => {
        for (let tries = 0; tries < 3600; tries++) {
          checkpoint();
          const job = await call(`/archive-jobs/${id}`);
          if (job.state === goal) return job;
          if (['failed', 'cancelled'].includes(job.state)) throw new Error(job.error?.message ?? 'The archive could not be restored.');
          await sleep(500);
        }
        throw new Error('The archive took too long to restore.');
      };
      for (let tries = 0; ; tries++) {
        try { await call('/health'); break; } catch (error) { if (tries >= 60) throw error; await sleep(500); }
      }
      const job = await post('/backup-imports', { filename: path.basename(zip), size });
      await call(`/archive-jobs/${job.id}/upload`, { method: 'PUT', headers: { 'content-type': 'application/zip' }, body: createReadStream(zip), duplex: 'half' });
      const ready = await settled(job.id, 'ready');
      await post(`/archive-jobs/${job.id}/restore`, { snapshotHash: ready.preview.snapshotHash });
      const done = await settled(job.id, 'restored');
      log(`Restored "${done.project.name}" for ${name} as a separate project.`);
    } finally {
      await removeHelper().catch(() => {});
      await start(name);
    }
  }

  async function destroy(name, { confirm } = {}) {
    const writer = await find(name);
    if (!writer.removed) throw new Error(`Remove "${name}" first with "beta remove ${name}".`);
    if (confirm !== name) throw new Error(`This permanently erases ${name}'s writing and every backup. To go ahead, add --confirm ${name}`);
    await unmount(at('restoring', name));
    await unmount(home(name));
    const ids = (await snapshots(tag(name))).map(item => item.id);
    if (ids.length) await restic(['forget', ...ids]);
    await restic(['prune']); // Always, because an earlier attempt may have stopped after forgetting.
    const table = await fs.readFile(fstab, 'utf8');
    await writeAtomic(fstab, table.split('\n').filter(line => !line.startsWith(`${image(name)} `)).join('\n'), 0o644);
    for (const file of await fs.readdir(at('disks'))) if (file.startsWith(`${name}.img`)) await discard(at('disks', file)); // Names have no dots.
    await fs.rmdir(home(name)).catch(absent);
    await save((await registry()).filter(item => item.name !== name));
    log(`Erased ${name}'s files and backups.`);
  }

  /* ---------------------------------------------------------------- writers */

  function checkSettings(input) {
    const need = (ok, message) => { if (!ok) throw new Error(message); };
    const link = value => { try { return !value || new URL(value).protocol === 'https:'; } catch { return false; } };
    need(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(input.domain ?? ''), 'Domain must look like example.com.');
    need(/^[a-z0-9-]+$/.test(input.team ?? ''), 'Team must be the first part of <team>.cloudflareaccess.com.');
    need(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.tunnelId ?? ''), 'Tunnel must be the tunnel\'s ID.');
    need(/^[a-z0-9.-]+$/.test(input.googleModel ?? ''), 'Choose a Gemini model name.');
    validateName(input.hostWriter);
    for (const key of ['feedbackUrl', 'privacyUrl', 'alertUrl']) need(link(input[key]), `${key} must start with https://.`);
  }
  const saveSettings = input => writeAtomic(at('beta.json'), JSON.stringify(input, null, 2) + '\n');
  async function requireNew() {
    if (await exists(at('beta.json'))) throw new Error('MM-beta is already set up here.');
  }

  async function init(input) {
    await requireNew();
    checkSettings(input);
    await writeAtomic(at('writers.json'), '[]\n');
    await saveSettings(input);
    await sync();
    log('MM-beta is set up. Add your own copy first.');
  }

  async function set(changes) {
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    if (!Object.keys(given).length) throw new Error('Nothing to change.');
    const next = { ...await readJson('beta.json'), ...given };
    checkSettings(next);
    await saveSettings(next);
    await sync();
    log('Saved. Run "beta up" to apply it.');
  }

  const initBackups = async () => { await run('restic', ['init'], { env: await resticEnvironment() }); log('The backup store is ready.'); };

  /** Builds from a recorded commit, so a replacement server can build exactly the version its writers used. */
  async function build(version, source) {
    const tagged = validateImage(`muse-beta:${version}`), beta = await readJson('beta.json');
    if (await run('docker', ['image', 'inspect', tagged]).then(() => true, () => false)) throw new Error(`${tagged} already exists. Choose a new version.`);
    const commit = beta.builds?.[version] ?? (await run('git', ['-C', source, 'rev-parse', 'HEAD'])).stdout.trim();
    const folder = at('building');
    const clear = () => run('git', ['-C', source, 'worktree', 'remove', '--force', folder]).catch(() => {});
    await clear();
    try {
      await run('git', ['-C', source, 'worktree', 'add', '--force', '--detach', folder, commit]);
      await run('docker', ['build', '--tag', tagged, folder]);
    } finally { await clear(); }
    await saveSettings({ ...beta, builds: { ...beta.builds, [version]: commit } });
    log(`Built ${tagged}.`);
  }

  /** Brings the settings and writer list back on a replacement server. */
  async function recover() {
    await requireNew();
    const latest = (await snapshots('config')).at(-1);
    if (!latest) throw new Error('The backup store has no writer list.');
    const folder = at('recovering');
    await discard(folder);
    try {
      await restic(['restore', latest.id, '--target', folder]);
      const saved = async name => JSON.parse(await fs.readFile(path.join(folder, latest.paths.find(file => path.basename(file) === name)), 'utf8'));
      const beta = await saved('beta.json'), writers = await saved('writers.json');
      checkSettings(beta);
      await save(writers);
      await saveSettings(beta); // Last, because it marks the server as set up.
      await sync();
      log(`Recovered the writer list from ${latest.time}. Next:`);
      for (const tagged of new Set(active(writers).map(writer => writer.image))) log(`  sudo beta build ${tagged.split(':')[1]}`);
      for (const writer of active(writers)) log(`  sudo beta restore ${writer.name}`);
      log('  sudo beta up');
    } finally { await discard(folder); }
  }

  /** The address must send strangers to the login page. Muse answering directly is an immediate failure. */
  async function checkLogin(beta, name) {
    let seen = 'no answer';
    for (let tries = 0; tries < 20; tries++) {
      try {
        const reply = await fetch(`https://${name}.${beta.domain}/`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        if (loginLocation(beta, reply.status, reply.headers.get('location'))) return;
        seen = `status ${reply.status}`;
        if (reply.status === 200) break;
      } catch (error) { seen = error.message; }
      await sleep(3000);
    }
    throw new Error(`https login check failed for "${name}" (${seen}). The address has been closed. Check its Access application and DNS record, then run the same command again.`);
  }

  async function add(input) {
    const beta = await settings(), writers = await registry();
    const others = writers.filter(item => !(item.name === input.name && item.pending)); // A pending writer may be finished by rerunning.
    const writer = validateWriter({ name: input.name, email: input.email, aud: input.aud, image: input.image }, others);
    await run('docker', ['image', 'inspect', writer.image]);
    await ensureDisk(writer.name);
    await prepareData(data(writer.name));
    await save([...others, { ...writer, pending: true }]);
    await sync();
    await start(writer.name);
    await sync([...others, writer]);
    try {
      await reloadTunnel();
      await checkLogin(beta, writer.name);
      await save([...others, writer]);
    } catch (error) {
      await sync();
      await closeAddress();
      throw error;
    }
    log(`Ready: https://${writer.name}.${beta.domain} \nThe login page works. Now sign in there as ${writer.email}, or ask them to, to check the rest.`);
  }

  async function remove(name, { withoutBackup = false } = {}) {
    const writer = await find(name);
    if (writer.removed) throw new Error(`"${name}" is already removed.`);
    await change(name, { pending: true }); // Closes the address before anything else, and keeps it closed if a later step fails.
    await sync();
    await closeAddress();
    if (!withoutBackup) try { await archive(name); } catch (error) {
      throw new Error(`${name}'s address is closed, but the final backup failed. Fix it and try again, or keep only earlier backups by adding --without-final-backup. ${error.message}`);
    }
    await compose('rm', '--stop', '--force', name);
    const last = active(await registry()).length === 1;
    if (last) await compose('rm', '--stop', '--force', 'cloudflared');
    await change(name, { pending: undefined, removed: now().toISOString() });
    await sync();
    log(`Removed ${name}. Their files and backups are kept until you run "beta destroy ${name}".`);
    if (!last) await reloadTunnel().catch(error => { throw new Error(`${name} is removed, but other writers may be offline. Run "beta up". ${error.message}`); });
  }

  async function update(target, tagged) {
    validateImage(tagged);
    const beta = await settings(), writers = active(await registry());
    if (target === '--all' && writers.find(item => item.name === beta.hostWriter)?.image !== tagged) {
      throw new Error(`Update your own copy first and check it: beta update ${beta.hostWriter} --image ${tagged}`);
    }
    if (target !== '--all' && !writers.some(item => item.name === target)) throw new Error(`There is no current writer called "${target}".`);
    await run('docker', ['image', 'inspect', tagged]);
    for (const { name, image: earlier } of writers.filter(item => (target === '--all' || item.name === target) && item.image !== tagged)) {
      checkpoint();
      try { await archive(name); } catch (error) {
        await start(name).catch(() => {});
        throw new Error(`${name} was not updated, because the backup failed. ${error.message}`);
      }
      await change(name, { image: tagged });
      await sync();
      try { await start(name); } catch (error) {
        await change(name, { image: earlier });
        await sync();
        const back = await start(name).then(() => 'so it is back on the previous version', () => 'and the previous version did not start either');
        throw new Error(`${name}'s copy did not start on ${tagged}, ${back}. ${error.message}`);
      }
      log(`Updated ${name} to ${tagged}.`);
    }
  }

  /** Used after a reboot: disks first, then copies. */
  async function up() {
    const problems = [];
    await sync();
    const writers = active(await registry());
    for (const { name, pending } of writers) {
      try { await mountDisk(name); if (!pending) await start(name); } catch (error) { problems.push(`${name}: ${error.message}`); }
    }
    if (writers.length) await reloadTunnel().catch(error => problems.push(error.message));
    if (problems.length) throw new Error(`Some parts did not start:\n${problems.join('\n')}`);
    log('All copies are running.');
  }

  async function status() {
    for (const item of await registry()) {
      const state = item.removed ? `removed ${item.removed.slice(0, 10)}` : item.pending ? 'not finished: address closed'
        : await mounted(home(item.name)) ? 'open' : 'disk not mounted';
      log(`${item.name}\t${item.image}\t${state}`);
    }
    if (active(await registry()).length) log((await compose('ps', '--all')).stdout);
  }

  const guard = work => (...args) => locked(() => work(...args));
  return { init: guard(init), set: guard(set), initBackups: guard(initBackups), build: guard(build), recover: guard(recover), snapshots: guard(listSnapshots), add: guard(add), remove: guard(remove), update: guard(update), up: guard(up), backup: guard(backup),
    restore: guard(restore), importArchive: guard(importArchive), destroy: guard(destroy), status };
}
