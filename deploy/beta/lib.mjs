// Pure rules and generated files for MM-beta. No disk, network, or command access here.
import path from 'node:path';

export const RESTORE_LIMIT = 100_000_000; // Cloudflare refuses larger uploads on Free and Pro plans.
export const SECRETS_DIR = '/etc/muse-beta';
const RESERVED = new Set(['www', 'mail', 'beta', 'api', 'admin', 'cloudflared']);
const PORT = 5178;
const METRICS = '127.0.0.1:20241'; // Reachable only inside the tunnel's own container.

const isTag = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function validateName(name) {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,29}[a-z0-9]$/.test(name)) {
    throw new Error('Writer name must be 2 to 31 lowercase letters, numbers, or hyphens, starting with a letter and not ending with a hyphen.');
  }
  if (RESERVED.has(name)) throw new Error(`The name "${name}" is reserved. Choose another name.`);
  return name;
}

export function validateImage(image) {
  if (typeof image !== 'string' || !/^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(image)) throw new Error('Image must look like muse-beta:0.1.0.');
  return image;
}

export function validateWriter(writer, existing) {
  const name = validateName(writer.name);
  if (existing.some(item => item.name === name)) throw new Error(`Writer "${name}" already exists.`);
  const email = typeof writer.email === 'string' ? writer.email.trim().toLowerCase() : '';
  if (!/^[^\s@*,]+@[^\s@*,]+\.[^\s@*,]+$/.test(email)) throw new Error('Enter one email address, without wildcards.');
  if (!isTag(writer.aud)) throw new Error('Login audience tag must be the 64-character code from this writer\'s Access application.');
  if (existing.some(item => item.aud === writer.aud)) throw new Error('Another writer already uses this audience tag. Each writer needs their own Access application.');
  return { ...writer, name, email, image: validateImage(writer.image) };
}

export const active = writers => writers.filter(writer => !writer.removed);
const literal = value => String(value ?? '').replaceAll('$', '$$$$'); // Compose expands $NAME; $$ is a plain dollar sign.
const logging = { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } };
const locked = { cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], restart: 'unless-stopped', logging };

/** What every copy of Muse needs, without the web upload limit. */
export const writerEnvironment = beta => ({
  MUSE_TRIAL: '1', MUSE_TRIAL_SETUP: '0', MUSE_BETA: '1', MUSE_HOST: '0.0.0.0', MUSE_PORT: String(PORT),
  MUSE_TRIAL_ROOT: '/data/projects', MUSE_CONFIG_DIR: '/data/config',
  MUSE_FEEDBACK_URL: literal(beta.feedbackUrl), MUSE_PRIVACY_URL: literal(beta.privacyUrl),
});

/** Compose reads JSON as YAML, so no YAML library is needed. */
export function renderCompose(beta, writers) {
  const secrets = beta.secrets ?? SECRETS_DIR;
  const services = {}, networks = {};
  for (const writer of active(writers)) {
    const network = `net-${writer.name}`;
    networks[network] = {};
    services[writer.name] = {
      ...locked,
      image: writer.image,
      init: true,
      mem_limit: `${beta.memoryMb ?? 1024}m`,
      pids_limit: 256,
      networks: [network],
      env_file: [`${secrets}/gemini.env`],
      environment: { ...writerEnvironment(beta), MUSE_MAX_RESTORE_BYTES: String(RESTORE_LIMIT) },
      // "data" exists only inside the writer's own disk. If that disk is not mounted, refuse to start
      // rather than show an empty Muse and save new writing in the wrong place.
      volumes: [{ type: 'bind', source: path.join(beta.root, 'writers', writer.name, 'data'), target: '/data', bind: { create_host_path: false } }],
    };
  }
  if (Object.keys(services).length) services.cloudflared = {
    ...locked,
    image: beta.cloudflaredImage ?? 'cloudflare/cloudflared:2026.11.0',
    user: '0:0', // Reads the root-only credentials file; it has no other privileges.
    command: ['tunnel', '--no-autoupdate', '--metrics', METRICS, '--config', '/etc/cloudflared/config.yml', 'run'],
    // Healthy means connected to Cloudflare, not merely running.
    healthcheck: { test: ['CMD', 'cloudflared', 'tunnel', '--metrics', METRICS, 'ready'], interval: '5s', timeout: '5s', retries: 6, start_period: '45s' },
    networks: Object.keys(networks),
    volumes: [
      { type: 'bind', source: path.join(beta.root, 'tunnel.yml'), target: '/etc/cloudflared/config.yml', read_only: true, bind: { create_host_path: false } },
      { type: 'bind', source: `${secrets}/tunnel.json`, target: '/etc/cloudflared/tunnel.json', read_only: true, bind: { create_host_path: false } },
    ],
  };
  return JSON.stringify({ name: beta.project ?? 'muse-beta', services, networks }, null, 2) + '\n';
}

export function renderTunnel(beta, writers) {
  // A pending writer has a copy but no public address yet.
  const routes = active(writers).filter(writer => !writer.pending).map(writer => {
    if (!isTag(writer.aud)) throw new Error(`Writer "${writer.name}" has no valid login audience tag.`);
    return { hostname: `${writer.name}.${beta.domain}`, service: `http://${writer.name}:${PORT}`,
      originRequest: { access: { required: true, teamName: beta.team, audTag: [writer.aud] } } };
  });
  return JSON.stringify({ tunnel: beta.tunnelId, 'credentials-file': '/etc/cloudflared/tunnel.json',
    ingress: [...routes, { service: 'http_status:404' }] }, null, 2) + '\n';
}

/** True only when a stranger is sent to this team's login page. */
export function loginLocation(beta, status, location) {
  if (status !== 302 || !location) return false;
  try {
    const url = new URL(location);
    return url.protocol === 'https:' && url.host === `${beta.team}.cloudflareaccess.com`;
  } catch { return false; }
}
