import type { RequestHandler } from 'express';
import { isIP } from 'node:net';
import { trialEnabled } from './trial.js';

/** Hostname from a Host header: "[::1]:5178" → "::1", "Example.COM:80" → "example.com". */
export function hostnameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) { const end = h.indexOf(']'); return end < 0 ? h : h.slice(1, end); }
  return h.split(':').length === 2 ? h.slice(0, h.indexOf(':')) : h; // bare IPv6 has several colons; keep it whole
}

/**
 * DNS rebinding needs a domain name the attacker controls, so the API answers only localhost names,
 * IP literals (how a phone or another machine reaches an address you exposed yourself) and names
 * listed in MUSE_ALLOWED_HOSTS. The same rule Vite applies to its dev server.
 */
export function hostAllowed(host: string | undefined, extra: readonly string[] = []): boolean {
  if (!host) return false;
  const name = hostnameOf(host);
  if (!name) return false;
  if (name === 'localhost' || name.endsWith('.localhost') || isIP(name) !== 0) return true;
  return extra.map(s => s.toLowerCase()).includes(name);
}

export const hostGuard: RequestHandler = (req, res, next) => {
  if (trialEnabled()) return next(); // the hosted trial sits behind its own domain
  const extra = (process.env.MUSE_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (hostAllowed(req.headers.host, extra)) return next();
  res.status(403).json({ error: 'This address is not allowed to reach Muse. Open Muse at localhost, or add the name to MUSE_ALLOWED_HOSTS.', code: 'forbidden_host' });
};
