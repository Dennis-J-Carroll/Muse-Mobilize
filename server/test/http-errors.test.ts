import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { classifyError, INTERNAL_MESSAGE, ValidationError } from '../src/errors.js';

test('runtime binds loopback by default, accepts 6 MB sources, and answers errors as JSON', async t => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-http-errors-'));
  const config = path.join(root, 'config'), projects = path.join(root, 'projects');
  await fs.mkdir(config);
  await fs.writeFile(path.join(config, 'settings.json'), JSON.stringify({ workspaceRoot: projects, defaultProvider: 'mock' }));
  const reserve = net.createServer().listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => reserve.close(() => resolve()));
  const env: NodeJS.ProcessEnv = { ...process.env, MUSE_CONFIG_DIR: config, MUSE_PORT: String(port) };
  delete env.MUSE_HOST; delete env.MUSE_TRIAL; delete env.MUSE_WEB_DIR;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], { cwd: repo, stdio: 'pipe', env });
  let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
    await fs.rm(root, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { ready = (await fetch(base + '/api/health')).ok; } catch {}
    if (ready || child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, output);

  await t.test('default bind is loopback and announces it', async () => {
    assert.match(output, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
    assert.equal((await fetch(base + '/api/health')).ok, true);
  });

  let projectId = '';
  await t.test('create project for source cases', async () => {
    const created = await fetch(base + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Errors' }) });
    assert.equal(created.status, 200);
    projectId = (await created.json()).project.id;
    assert.ok(projectId);
  });

  await t.test('6 MB source import succeeds on the moved route with undo capture', async () => {
    const line = 'Line of story text number ';
    let text = '';
    for (let n = 1; text.length < 6 * 1024 * 1024; n++) text += `${line}${n}.\n\n`;
    const bytes = Buffer.from(text);
    assert.ok(bytes.length >= 6 * 1024 * 1024);
    const res = await fetch(`${base}/api/projects/${projectId}/sources`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-muse-history-session': 'test-session-0001' },
      body: JSON.stringify({ name: 'big.txt', data: bytes.toString('base64') }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.duplicate, false);
    assert.equal(json.source.extractionStatus, 'ready');
    assert.ok(res.headers.get('x-muse-history'));
  });

  await t.test('oversize body is rejected with 413 JSON', async () => {
    const body = '{"name":"x.txt","data":"' + 'A'.repeat(40 * 1024 * 1024) + '"}';
    const res = await fetch(`${base}/api/projects/${projectId}/sources`, {
      method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body,
    });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, 'body_too_large');
  });

  await t.test('malformed JSON is rejected with 400 JSON', async () => {
    const res = await fetch(`${base}/api/projects/${projectId}/sources/search`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"query":',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'bad_json');
  });

  await t.test('plain deliberate error messages stay 400 with their text', async () => {
    const res = await fetch(`${base}/api/projects/does-not-exist/sources`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /No such project/);
  });
});

test('classifyError maps errors to replies without leaking internals', () => {
  const internal = classifyError(new TypeError('x'));
  assert.equal(internal.status, 500);
  assert.equal(internal.body.code, 'internal');
  assert.equal(internal.body.error, INTERNAL_MESSAGE);
  assert.equal(internal.log, true);

  const validation = classifyError(new ValidationError('Bad title', 'bad_title'));
  assert.equal(validation.status, 400);
  assert.equal(validation.body.code, 'bad_title');
  assert.equal(validation.body.error, 'Bad title');
  assert.equal(validation.log, false);

  const plain = classifyError(new Error('Title cannot be empty.'));
  assert.equal(plain.status, 400);
  assert.equal(plain.body.code, 'invalid');
  assert.equal(plain.body.error, 'Title cannot be empty.');

  const missing = classifyError(Object.assign(new Error('ENOENT: no such file, open /secret/path'), { code: 'ENOENT', syscall: 'open' }));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'not_found');
  assert.equal(missing.body.error.includes('/secret'), false);

  const conflict = classifyError(Object.assign(new Error('conflict'), { status: 409 }));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'conflict');

  const denied = classifyError(Object.assign(new Error('EACCES'), { code: 'EACCES', syscall: 'open' }));
  assert.equal(denied.status, 500);
  assert.equal(denied.body.error, INTERNAL_MESSAGE);
});
