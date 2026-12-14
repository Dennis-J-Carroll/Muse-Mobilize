import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { hostAllowed, hostGuard, hostnameOf } from '../src/host-guard.js';

test('hostAllowed admits localhost, IP literals and configured names only', () => {
  for (const host of ['localhost:5178', '127.0.0.1:5178', '127.0.0.1', '[::1]:5178', '192.168.1.20:5177', 'muse.localhost:5178'])
    assert.equal(hostAllowed(host), true, host);
  for (const host of ['evil.example', 'evil.example:5178', 'localhost.evil.example', '127.0.0.1.nip.io', '', undefined])
    assert.equal(hostAllowed(host), false, String(host));
  assert.equal(hostAllowed('muse.lan:5178'), false);
  assert.equal(hostAllowed('muse.lan:5178', ['muse.lan']), true);
  assert.equal(hostAllowed('MUSE.LAN', ['muse.lan']), true);
});

test('hostnameOf strips ports, brackets and case', () => {
  assert.equal(hostnameOf('[::1]:5178'), '::1');
  assert.equal(hostnameOf('Example.COM:80'), 'example.com');
  assert.equal(hostnameOf('::1'), '::1');
});

test('hostGuard answers 403 JSON for foreign hosts and passes through under trial mode', async () => {
  const fake = (host: string) => {
    const res = { statusCode: 0, body: undefined as any, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
    let called = false;
    hostGuard({ headers: { host } } as any, res as any, () => { called = true; });
    return { res, called };
  };
  const denied = fake('evil.example');
  assert.equal(denied.called, false);
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.res.body.code, 'forbidden_host');

  const saved = process.env.MUSE_TRIAL;
  try {
    process.env.MUSE_TRIAL = '1';
    assert.equal(fake('evil.example').called, true);
  } finally {
    if (saved === undefined) delete process.env.MUSE_TRIAL; else process.env.MUSE_TRIAL = saved;
  }
});

test('runtime refuses a foreign Host header over HTTP and serves loopback', async t => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-host-guard-'));
  const config = path.join(root, 'config'), projects = path.join(root, 'projects');
  await fs.mkdir(config);
  await fs.writeFile(path.join(config, 'settings.json'), JSON.stringify({ workspaceRoot: projects, defaultProvider: 'mock' }));
  const reserve = net.createServer().listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => reserve.close(() => resolve()));
  const env: NodeJS.ProcessEnv = { ...process.env, MUSE_CONFIG_DIR: config, MUSE_PORT: String(port) };
  delete env.MUSE_HOST; delete env.MUSE_TRIAL; delete env.MUSE_WEB_DIR; delete env.MUSE_ALLOWED_HOSTS;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], { cwd: repo, stdio: 'pipe', env });
  let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
    await fs.rm(root, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch {}
    if (ready || child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, output);

  const get = (host: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/projects', headers: { host } }, res => {
      let body = ''; res.on('data', c => { body += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject); req.end();
  });

  await t.test('foreign Host gets 403 forbidden_host JSON', async () => {
    const res = await get('evil.example');
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).code, 'forbidden_host');
  });

  await t.test('loopback Host is served', async () => {
    const res = await get(`127.0.0.1:${port}`);
    assert.notEqual(res.status, 403, res.body);
  });
});
