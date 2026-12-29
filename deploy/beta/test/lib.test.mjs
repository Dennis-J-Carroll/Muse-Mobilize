import test from 'node:test';
import assert from 'node:assert/strict';
import { loginLocation, renderCompose, renderTunnel, validateWriter } from '../lib.mjs';

const beta = { domain: 'muse.test', team: 'team', tunnelId: '11111111-2222-4333-8444-555555555555', googleModel: 'gemini-3.7-flash',
  feedbackUrl: 'https://feedback.test/', privacyUrl: 'https://privacy.test/', root: '/srv/muse-beta' };
const writer = (name, digit) => ({ name, email: `${name}@mail.test`, aud: digit.repeat(64), image: 'muse-beta:0.1.0' });
const sam = writer('sam', 'a'), ada = writer('ada', 'b');
const services = writers => JSON.parse(renderCompose(beta, writers)).services;

test('writer names are safe for folders and web addresses', () => {
  for (const name of ['Sam', 'a', '-x', '../x', 'x_y', 'sam-', 'www', 'mail', 'beta', 'api', 'admin', 'cloudflared', 'x'.repeat(32), '', undefined]) {
    assert.throws(() => validateWriter({ ...sam, name }, []), /name/i, String(name));
  }
  assert.equal(validateWriter(sam, []).name, 'sam');
});

test('each writer needs a unique name, a real email, and their own login tag', () => {
  assert.throws(() => validateWriter(sam, [sam]), /already/);
  assert.throws(() => validateWriter({ ...ada, aud: sam.aud }, [sam]), /tag/i);
  for (const aud of ['', 'abc', 'g'.repeat(64), undefined]) assert.throws(() => validateWriter({ ...sam, aud }, []), /tag/i);
  for (const email of ['', 'sam', '*@mail.test', 'a@b.test,c@d.test', 'sam@mail', undefined]) assert.throws(() => validateWriter({ ...sam, email }, []), /email/i);
  assert.equal(validateWriter({ ...sam, email: ' Sam@Mail.test ' }, []).email, 'sam@mail.test');
});

test('image tags cannot carry shell or compose syntax', () => {
  for (const image of ['', 'x; rm -rf /', '${HOME}', undefined]) assert.throws(() => validateWriter({ ...sam, image }, []), /image/i);
});

test('copies publish no ports and share no network with each other', () => {
  const all = services([sam, ada]);
  for (const service of Object.values(all)) assert.equal(service.ports, undefined);
  assert.deepEqual(all.sam.networks, ['net-sam']);
  assert.deepEqual(all.ada.networks, ['net-ada']);
  assert.deepEqual(all.cloudflared.networks, ['net-sam', 'net-ada']);
});

test('each copy is locked down and restarts itself', () => {
  const service = services([sam]).sam;
  assert.equal(service.init, true);
  assert.equal(service.restart, 'unless-stopped');
  assert.deepEqual(service.cap_drop, ['ALL']);
  assert.deepEqual(service.security_opt, ['no-new-privileges:true']);
  assert.match(service.mem_limit, /^\d+m$/);
  assert.ok(service.logging.options['max-size']);
  assert.deepEqual(service.env_file, ['/etc/muse-beta/gemini.env']);
});

test('a copy cannot start when its disk is not mounted', () => {
  const [mount] = services([sam]).sam.volumes;
  assert.deepEqual(mount, { type: 'bind', source: '/srv/muse-beta/writers/sam/data', target: '/data', bind: { create_host_path: false } });
});

test('each copy runs in locked trial mode on its own disk', () => {
  const env = services([sam]).sam.environment;
  assert.equal(env.MUSE_TRIAL, '1'); assert.equal(env.MUSE_TRIAL_SETUP, '0'); assert.equal(env.MUSE_BETA, '1');
  assert.equal(env.MUSE_HOST, '0.0.0.0'); assert.equal(env.MUSE_PORT, '5178');
  assert.equal(env.MUSE_TRIAL_ROOT, '/data/projects'); assert.equal(env.MUSE_CONFIG_DIR, '/data/config');
  assert.equal(env.MUSE_MAX_RESTORE_BYTES, '100000000');
  assert.equal(env.MUSE_FEEDBACK_URL, beta.feedbackUrl); assert.equal(env.MUSE_PRIVACY_URL, beta.privacyUrl);
});

test('every route checks the login for that writer, and unknown addresses get nothing', () => {
  const { ingress } = JSON.parse(renderTunnel(beta, [sam, ada]));
  assert.deepEqual(ingress[0], { hostname: 'sam.muse.test', service: 'http://sam:5178',
    originRequest: { access: { required: true, teamName: 'team', audTag: [sam.aud] } } });
  assert.deepEqual(ingress[1].originRequest.access.audTag, [ada.aud]);
  assert.deepEqual(ingress.at(-1), { service: 'http_status:404' });
  assert.throws(() => renderTunnel(beta, [{ ...sam, aud: '' }]), /tag/i);
});

test('the tunnel reports healthy only when connected, on a private address', () => {
  const { cloudflared } = services([sam]);
  assert.deepEqual(cloudflared.healthcheck.test, ['CMD', 'cloudflared', 'tunnel', '--metrics', '127.0.0.1:20241', 'ready']);
  assert.ok(cloudflared.command.join(' ').includes('--metrics 127.0.0.1:20241'));
});

test('removed writers have no copy and no route', () => {
  const gone = { ...ada, removed: '2026-12-28T00:00:00.000Z' };
  assert.deepEqual(Object.keys(services([sam, gone])).sort(), ['cloudflared', 'sam']);
  assert.doesNotMatch(renderTunnel(beta, [sam, gone]), /ada/);
});

test('a pending writer has a copy but no public address', () => {
  const pending = { ...ada, pending: true };
  assert.ok(services([sam, pending]).ada);
  assert.doesNotMatch(renderTunnel(beta, [sam, pending]), /ada/);
});

test('only a redirect to this team\'s login page counts as protected', () => {
  assert.equal(loginLocation(beta, 302, 'https://team.cloudflareaccess.com/cdn-cgi/access/login/sam.muse.test'), true);
  assert.equal(loginLocation(beta, 200, 'https://team.cloudflareaccess.com/'), false);
  assert.equal(loginLocation(beta, 302, 'https://team.cloudflareaccess.com.evil.test/'), false);
  assert.equal(loginLocation(beta, 302, 'http://team.cloudflareaccess.com/'), false);
  assert.equal(loginLocation(beta, 302, null), false);
});
