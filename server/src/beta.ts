import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Env = Record<string, string | undefined>;
export interface BetaInfo { feedbackUrl?: string; privacyUrl?: string }

/** Host-supplied links are shown to writers, so accept only web addresses over https. */
function httpsLink(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try { return new URL(value).protocol === 'https:' ? value : undefined; } catch { return undefined; }
}

/** Hosted-beta details for the interface, or null for an ordinary Muse. */
export function betaInfo(env: Env = process.env): BetaInfo | null {
  if (env.MUSE_BETA !== '1') return null;
  const feedbackUrl = httpsLink(env.MUSE_FEEDBACK_URL), privacyUrl = httpsLink(env.MUSE_PRIVACY_URL);
  return { ...(feedbackUrl ? { feedbackUrl } : {}), ...(privacyUrl ? { privacyUrl } : {}) };
}

export function vortexEditorPath(env: Env = process.env): string {
  return env.MUSE_VORTEX_HTML_PATH || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../Vortex/Vortex.html');
}
export const vortexEditorAvailable = (env: Env = process.env): boolean => existsSync(vortexEditorPath(env));

/** A proxy in front of Muse may refuse large uploads; this lets Muse say so before one starts. */
export function maxRestoreBytes(env: Env = process.env): number | null {
  const raw = env.MUSE_MAX_RESTORE_BYTES;
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('MUSE_MAX_RESTORE_BYTES must be a positive whole number of bytes.');
  return value;
}
