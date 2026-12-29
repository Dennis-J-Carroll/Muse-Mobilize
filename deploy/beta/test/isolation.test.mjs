// Runs two real copies in Docker. Needs an image: docker build -t muse-beta:test .
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { renderCompose } from '../lib.mjs';
import { createOps } from '../ops.mjs';

const exec = promisify(execFile);
const image = process.env.MUSE_BETA_IMAGE ?? 'muse-beta:test';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('two copies stay separate and private', async t => {
  await fs.mkdir(path.join(repo, '.muse-local'), { recursive: true }); // Ignored by git; Docker Desktop can share it.
  const root = await fs.mkdtemp(path.join(repo, '.muse-local/beta-test-'));
  const project = path.basename(root).toLowerCase();
  const file = path.join(root, 'compose.yml');
  const compose = (...args) => exec('docker', ['compose', '-f', file, ...args], { timeout: 60_000 });
  t.after(async () => {
    try { await compose('down', '--volumes', '--timeout', '2'); }
    finally { await exec('docker', ['run', '--rm', '--user', '0', '-v', `${root}:/t`, image, 'sh', '-c', 'rm -rf /t/writers']).catch(() => {}); await fs.rm(root, { recursive: true, force: true }); }
  });

  const secrets = path.join(root, 'secrets');
  await fs.mkdir(secrets);
  await fs.writeFile(path.join(secrets, 'gemini.env'), 'GEMINI_API_KEY=not-a-real-key\n');
  const writers = ['sam', 'ada', 'lost'].map((name, i) => ({ name, email: `${name}@mail.test`, aud: String(i).repeat(64), image }));
  for (const { name } of writers.slice(0, 2)) {
    const data = path.join(root, 'writers', name, 'data');
    for (const folder of ['config', 'projects']) { await fs.mkdir(path.join(data, folder), { recursive: true }); await fs.chmod(path.join(data, folder), 0o777); }
    await fs.writeFile(path.join(data, 'config/settings.json'), JSON.stringify({ defaultProvider: 'mock' }));
    await fs.chmod(path.join(data, 'config/settings.json'), 0o666);
  }
  const definition = JSON.parse(renderCompose({ root, secrets, project, domain: 'muse.test', team: 'team' }, writers));
  delete definition.services.cloudflared; // Needs a real account; checked on the server instead.
  await fs.writeFile(file, JSON.stringify(definition));
  await compose('up', '-d', '--wait', '--wait-timeout', '45', 'sam', 'ada');

  const inside = async (service, script) => (await compose('exec', '-T', service, 'node', '-e', script)).stdout.trim();
  /** Sends exact headers; fetch would replace Host. */
  const request = async (service, method, route, headers = {}, body) => JSON.parse(await inside(service, `
    const r=require('http').request({host:'127.0.0.1',port:5178,method:${JSON.stringify(method)},path:${JSON.stringify(route)},headers:${JSON.stringify({ 'content-type': 'application/json', ...headers })}},s=>{let b='';s.on('data',d=>b+=d);s.on('end',()=>console.log(JSON.stringify({status:s.statusCode,body:b})))});
    r.end(${JSON.stringify(body ? JSON.stringify(body) : '')});`));

  await t.test('no port is reachable from outside', async () => {
    const running = (await compose('ps', '--format', 'json')).stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(running.length, 2);
    for (const item of running) assert.deepEqual((item.Publishers ?? []).filter(port => port.PublishedPort), []);
  });

  await t.test('one copy cannot reach the other by name or address', async () => {
    const id = (await compose('ps', '-q', 'ada')).stdout.trim();
    const { stdout } = await exec('docker', ['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', id]);
    const address = stdout.trim();
    assert.match(address, /^\d+\.\d+\.\d+\.\d+$/);
    const reach = (from, host) => inside(from, `fetch('http://${host}:5178/api/health',{signal:AbortSignal.timeout(3000)}).then(()=>console.log('reached'),()=>console.log('blocked'))`);
    assert.equal(await reach('ada', address), 'reached', 'the address must be right for the next check to mean anything');
    assert.equal(await reach('sam', address), 'blocked');
    assert.equal(await reach('sam', 'ada'), 'blocked');
  });

  await t.test('writing stays in its own copy and survives a restart', async () => {
    const created = await request('sam', 'POST', '/api/projects', { host: 'sam.muse.test', origin: 'https://sam.muse.test' }, { name: 'Sam secret story' });
    assert.equal(created.status, 200, created.body);
    assert.doesNotMatch((await request('ada', 'GET', '/api/projects')).body, /Sam secret story/);
    await compose('restart', '--timeout', '5', 'sam');
    await compose('up', '-d', '--wait', '--wait-timeout', '45', 'sam');
    assert.match((await request('sam', 'GET', '/api/projects')).body, /Sam secret story/);
  });

  await t.test('another website cannot act on a copy, and settings stay locked', async () => {
    assert.equal((await request('sam', 'POST', '/api/projects', { host: 'sam.muse.test', origin: 'https://other.test' }, { name: 'x' })).status, 403);
    assert.equal((await request('sam', 'PUT', '/api/settings', {}, { defaultProvider: 'openai' })).status, 403);
    assert.doesNotMatch((await request('sam', 'GET', '/api/settings')).body, /not-a-real-key/);
  });

  await t.test('the host can restore a writer\'s backup without the web limit', async () => {
    const { projects: [{ id }] } = JSON.parse((await request('sam', 'GET', '/api/projects')).body);
    let job = JSON.parse((await request('sam', 'POST', `/api/projects/${id}/backup-jobs`, {}, {})).body);
    for (let i = 0; i < 40 && job.state !== 'ready'; i++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      job = JSON.parse((await request('sam', 'GET', `/api/archive-jobs/${job.id}`)).body);
    }
    assert.equal(job.state, 'ready', JSON.stringify(job));
    const zip = path.join(root, 'story.muse-backup.zip');
    await fs.writeFile(zip, Buffer.from(await inside('sam', `fetch('http://127.0.0.1:5178/api/archive-jobs/${job.id}/download').then(r=>r.arrayBuffer()).then(b=>console.log(Buffer.from(b).toString('base64')))`), 'base64'));
    await fs.writeFile(path.join(root, 'beta.json'), JSON.stringify({ domain: 'muse.test', team: 'team' }));
    await fs.writeFile(path.join(root, 'writers.json'), JSON.stringify(writers));
    const ops = createOps({ root, secrets, lockFile: path.join(root, 'lock'), fetch, log() {}, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      run: async (command, args) => command === 'mountpoint' ? { stdout: '' } : exec(command, args, { timeout: 100_000 }) });
    await ops.importArchive('sam', zip);
    const names = JSON.parse((await request('sam', 'GET', '/api/projects')).body).projects.map(item => item.name);
    assert.equal(names.filter(name => name.includes('Sam secret story')).length, 2, names.join());
    await assert.rejects(exec('docker', ['inspect', 'muse-beta-import-sam']));
  });

  await t.test('a copy whose disk is missing refuses to start', async () => {
    await assert.rejects(compose('up', '-d', 'lost'), /does not exist|no such file/i);
    await assert.rejects(fs.access(path.join(root, 'writers/lost/data')));
  });

  await t.test('the image holds no local data and does not run as root', async () => {
    const found = await inside('sam', `const f=require('fs');console.log(['.muse-local','.git','settings.json','docs','notes'].filter(x=>f.existsSync('/app/'+x)).join()+'|'+process.getuid())`);
    assert.equal(found, '|1000');
  });
});
