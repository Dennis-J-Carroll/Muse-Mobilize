/** A rejection the writer can act on: shown as-is with HTTP 400. */
export class ValidationError extends Error {
  readonly status = 400; readonly code: string;
  constructor(message: string, code = 'invalid') { super(message); this.name = 'ValidationError'; this.code = code; }
}

export interface ErrorReply { status: number; body: { error: string; code: string }; log: boolean }

export const INTERNAL_MESSAGE = 'The server could not complete that request.';

// Plain Error stays 400 because ~200 existing throw sites are user-facing messages;
// real crashes and filesystem errors become 500 so internals (paths, stack text) never reach the page.
export function classifyError(err: unknown): ErrorReply {
  const e = err as any;
  if (e && typeof e === 'object' && typeof e.status === 'number' && e.status >= 400 && e.status <= 499) {
    return { status: e.status, body: { error: String(e.message), code: typeof e.code === 'string' ? e.code : e.status === 409 ? 'conflict' : 'invalid' }, log: false };
  }
  if (e && typeof e === 'object' && e.code === 'ENOENT') {
    return { status: 404, body: { error: 'That item could not be found. It may have been removed.', code: 'not_found' }, log: false };
  }
  if (err instanceof Error && err.constructor === Error && !('syscall' in err)) {
    return { status: 400, body: { error: err.message, code: 'invalid' }, log: false };
  }
  return { status: 500, body: { error: INTERNAL_MESSAGE, code: 'internal' }, log: true };
}

/** A stored file is damaged. The writer gets the generic 500 reply; the path stays in the server log. */
export class DamagedStoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = 'DamagedStoreError'; }
}
