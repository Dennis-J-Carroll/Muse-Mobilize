// MM-beta operations. Commands and network access are passed in so tests can stand in for a server.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { SECRETS_DIR, active, loginLocation, renderCompose, renderTunnel, validateImage, validateName, validateWriter, writerEnvironment } from './lib.mjs';

const DISK_SIZE = '10G';
const exists = file => fs.access(file).then(() => true, () => false);
const absent = error => { if (error.code !== 'ENOENT') throw error; };

async function writeAtomic(file, text, mode = 0o600) {
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, text, { mode });
  await fs.rename(temporary, file);
}

export function createOps({ root = '/srv/muse-beta', secrets = SECRETS_DIR, fstab = '/etc/fstab', run, fetch, sleep, now = () => new Date(), log }) {
  const at = (...parts) => path.join(root, ...parts);
  const home = name => at('writers', name);
  const data = name => at('writers', name, 'data');
  const image = name => at('disks', `${name}.img`);
  const compose = (...args) => run('docker', ['compose', '-f', at('compose.yml'), ...args]);
  const start = name => compose('up', '-d', '--wait', '--wait-timeout', '90', name);
  const reloadTunnel = () => compose('up', '-d', '--no-deps', '--force-recreate', 'cloudflared');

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
    const file = at('.lock');
    const take = () => fs.writeFile(file, String(process.pid), { flag: 'wx' });
    try { await take(); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await fs.readFile(file, 'utf8'));
      let running = true;
      try { process.kill(pid, 0); } catch (cause) { running = cause.code === 'EPERM'; }
      if (running) throw new Error('Another beta command is running. Wait for it to finish, then try again.');
      await fs.rm(file); await take(); // The earlier command stopped without cleaning up.
    }
    try { return await work(); } finally { await fs.rm(file, { force: true }); }
  }

  /* ------------------------------------------------------------------ disks */

  const mounted = name => run('mountpoint', ['-q', home(name)]).then(() => true, () => false);
  async function requireDisk(name) {
    if (!await mounted(name)) throw new Error(`The disk for "${name}" is not mounted. Run "beta up", then try again.`);
  }
  async function mountDisk(name) {
    if (!await exists(image(name))) throw new Error(`The disk file for "${name}" is missing. Restore this writer from a backup.`);
    await fs.mkdir(home(name), { recursive: true });
    if (!await mounted(name)) await run('mount', ['-o', 'loop,nodev,nosuid', image(name), home(name)]);
  }
  async function ensureDisk(name) {
    if (!await exists(image(name))) {
      // Only a finished disk gets its real name, so a rerun never formats one that may hold writing.
      const unfinished = `${image(name)}.new`;
      await fs.mkdir(at('disks'), { recursive: true, mode: 0o700 });
      await fs.rm(unfinished, { force: true });
      await run('fallocate', ['-l', DISK_SIZE, unfinished]);
      await run('mkfs.ext4', ['-q', '-F', unfinished]);
      await fs.rename(unfinished, image(name));
    }
    const table = await fs.readFile(fstab, 'utf8');
    if (!table.includes(`${image(name)} `)) {
      await fs.appendFile(fstab, `${table && !table.endsWith('\n') ? '\n' : ''}${image(name)} ${home(name)} ext4 loop,nofail,nodev,nosuid 0 2\n`);
    }
    await mountDisk(name);
  }
  async function prepareData(name) {
    const beta = await settings();
    for (const folder of ['config', 'projects']) await fs.mkdir(path.join(data(name), folder), { recursive: true });
    const file = path.join(data(name), 'config/settings.json');
    if (!await exists(file)) await writeAtomic(file, JSON.stringify({ defaultProvider: 'google', googleModel: beta.googleModel }, null, 2) + '\n');
    await run('chown', ['-R', '1000:1000', data(name)]);
  }

  /* ---------------------------------------------------------------- backups */

  async function restic(args) {
    const env = {};
    for (const line of (await fs.readFile(path.join(secrets, 'restic.env'), 'utf8')).split('\n')) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
      if (match) env[match[1]] = match[2];
    }
    return run('restic', args, { env });
  }
  const tag = name => `writer:${name}`;
  async function snapshots(name) {
    const { stdout } = await restic(['snapshots', '--json', '--tag', tag(name)]);
    return (JSON.parse(stdout || '[]') ?? []).sort((a, b) => a.time < b.time ? -1 : 1);
  }
  async function backupOne(name) {
    await requireDisk(name); // Otherwise an empty folder would be saved as the newest backup.
    try {
      await compose('stop', '--timeout', '20', name); // Stopped copies cannot change files halfway through.
      await restic(['backup', '--tag', tag(name), '--exclude', path.join(data(name), 'config/archive-jobs'), data(name)]);
    } finally { await start(name); }
  }
  async function backup(target) {
    if (target !== '--all') { await find(target); await backupOne(target); log(`Backed up ${target}.`); return; }
    const failures = [];
    const attempt = async (label, work) => { try { await work(); } catch (error) { failures.push(`${label}: ${error.message}`); } };
    for (const writer of active(await registry())) await attempt(writer.name, () => backupOne(writer.name));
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

  async function restore(name, wanted = 'latest') {
    const writer = await find(name);
    if (writer.removed) throw new Error(`"${name}" has been removed. Restore is for current writers.`);
    // Choose before the safety backup below, which would otherwise become "latest".
    const list = await snapshots(name);
    const chosen = wanted === 'latest' ? list.at(-1) : list.find(item => wanted.length >= 8 && item.id.startsWith(wanted));
    if (!chosen) throw new Error(`No backup "${wanted}" exists for "${name}".`);
    await sync();
    await ensureDisk(name);
    const current = data(name), previous = `${current}.previous`, staging = path.join(home(name), 'restoring');
    if (await exists(previous)) {
      if (await exists(current)) throw new Error(`An earlier restore was interrupted. Check ${previous} and ${current}, keep the right one as "data", then try again.`);
      await fs.rename(previous, current);
    }
    await prepareData(name);
    if ((await fs.readdir(path.join(current, 'projects'))).length) await backupOne(name);
    await fs.rm(staging, { recursive: true, force: true });
    await restic(['restore', chosen.id, '--target', staging]);
    await compose('stop', '--timeout', '20', name);
    await fs.rename(current, previous);
    try {
      await fs.rename(path.join(staging, chosen.paths[0]), current);
      await prepareData(name);
      await start(name);
    } catch (error) {
      await compose('stop', '--timeout', '20', name).catch(() => {});
      await fs.rm(current, { recursive: true, force: true });
      await fs.rename(previous, current);
      await start(name);
      throw new Error(`The restored files did not work, so the current files were put back. ${error.message}`);
    }
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(previous, { recursive: true, force: true });
    log(`Restored ${name} from ${chosen.time}.`);
  }

  /** Restores a writer's own backup ZIP that is too large for the web link. */
  async function importArchive(name, zip) {
    const writer = await find(name), beta = await settings();
    if (writer.removed) throw new Error(`"${name}" has been removed.`);
    const { size } = await fs.stat(zip);
    await requireDisk(name);
    const helper = `muse-beta-import-${name}`;
    const discard = () => run('docker', ['rm', '--force', helper]);
    await discard().catch(() => {}); // Left over from an interrupted import.
    try {
      await compose('stop', '--timeout', '20', name);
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
      await discard().catch(() => {});
      await start(name);
    }
  }

  async function destroy(name, { confirm } = {}) {
    const writer = await find(name);
    if (!writer.removed) throw new Error(`Remove "${name}" first with "beta remove ${name}".`);
    if (confirm !== name) throw new Error(`This permanently erases ${name}'s writing and every backup. To go ahead, add --confirm ${name}`);
    if (await mounted(name)) await run('umount', [home(name)]);
    const ids = (await snapshots(name)).map(item => item.id);
    if (ids.length) await restic(['forget', ...ids, '--prune']);
    const table = await fs.readFile(fstab, 'utf8');
    await fs.writeFile(fstab, table.split('\n').filter(line => !line.startsWith(`${image(name)} `)).join('\n'));
    await fs.rm(image(name), { force: true });
    await fs.rmdir(home(name)).catch(absent);
    await save((await registry()).filter(item => item.name !== name));
    log(`Erased ${name}'s files and backups.`);
  }

  /* ---------------------------------------------------------------- writers */

  async function init(input) {
    if (await exists(at('beta.json'))) throw new Error('MM-beta is already set up here.');
    const need = (ok, message) => { if (!ok) throw new Error(message); };
    const link = value => { try { return !value || new URL(value).protocol === 'https:'; } catch { return false; } };
    need(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(input.domain ?? ''), 'Domain must look like example.com.');
    need(/^[a-z0-9-]+$/.test(input.team ?? ''), 'Team must be the first part of <team>.cloudflareaccess.com.');
    need(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.tunnelId ?? ''), 'Tunnel must be the tunnel\'s ID.');
    need(/^[a-z0-9.-]+$/.test(input.googleModel ?? ''), 'Choose a Gemini model name.');
    validateName(input.hostWriter);
    for (const key of ['feedbackUrl', 'privacyUrl', 'alertUrl']) need(link(input[key]), `${key} must start with https://.`);
    await writeAtomic(at('writers.json'), '[]\n');
    await writeAtomic(at('beta.json'), JSON.stringify(input, null, 2) + '\n');
    await sync();
    log('MM-beta is set up. Add your own copy first.');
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
    await prepareData(writer.name);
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
      await reloadTunnel();
      throw error;
    }
    log(`Ready: https://${writer.name}.${beta.domain} (only ${writer.email} should be allowed in).`);
  }

  async function remove(name) {
    const writer = await find(name);
    if (writer.removed) throw new Error(`"${name}" is already removed.`);
    await change(name, { pending: true }); // Closes the address before anything else, and keeps it closed if a later step fails.
    await sync();
    await reloadTunnel();
    await backupOne(name);
    await compose('rm', '--stop', '--force', name, 'cloudflared');
    await change(name, { pending: undefined, removed: now().toISOString() });
    await sync();
    if (active(await registry()).length) await reloadTunnel();
    log(`Removed ${name}. Their files and backups are kept until you run "beta destroy ${name}".`);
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
      await backupOne(name);
      await change(name, { image: tagged });
      await sync();
      try { await start(name); } catch (error) {
        await change(name, { image: earlier });
        await sync();
        await start(name);
        throw new Error(`${name}'s copy did not start on ${tagged}, so it is back on the previous version. ${error.message}`);
      }
      log(`Updated ${name} to ${tagged}.`);
    }
  }

  /** Used after a reboot: disks first, then copies. */
  async function up() {
    const problems = [];
    await sync();
    for (const { name } of active(await registry())) {
      try { await mountDisk(name); await start(name); } catch (error) { problems.push(`${name}: ${error.message}`); }
    }
    if (active(await registry()).length) await reloadTunnel();
    if (problems.length) throw new Error(`Some copies did not start:\n${problems.join('\n')}`);
    log('All copies are running.');
  }

  async function status() {
    for (const item of await registry()) {
      const state = item.removed ? `removed ${item.removed.slice(0, 10)}` : item.pending ? 'not finished: address closed'
        : await mounted(item.name) ? 'open' : 'disk not mounted';
      log(`${item.name}\t${item.image}\t${state}`);
    }
    if (active(await registry()).length) log((await compose('ps', '--all')).stdout);
  }

  const guard = work => (...args) => locked(() => work(...args));
  return { init: guard(init), add: guard(add), remove: guard(remove), update: guard(update), up: guard(up), backup: guard(backup),
    restore: guard(restore), importArchive: guard(importArchive), destroy: guard(destroy), status };
}
