/** A rejection the writer can act on: shown as-is with HTTP 400. */
export class ValidationError extends Error {
  readonly status = 400; readonly code: string;
  constructor(message: string, code = 'invalid') { super(message); this.name = 'ValidationError'; this.code = code; }
}

export interface ErrorReply { status: number; body: { error: string; code: string }; log: boolean }

export const INTERNAL_MESSAGE = 'The server could not complete that request.';

/**
 * A stored file is damaged. The writer sees publicMessage when given, otherwise the generic
 * reply; the path and cause stay in the server log.
 */
export class DamagedStoreError extends Error {
  readonly publicMessage?: string;
  constructor(message: string, options?: { cause?: unknown; publicMessage?: string }) { super(message, { cause: options?.cause }); this.name = 'DamagedStoreError'; this.publicMessage = options?.publicMessage; }
}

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
  if (err instanceof DamagedStoreError) return { status: 500, body: { error: err.publicMessage ?? INTERNAL_MESSAGE, code: 'damaged_store' }, log: true };
  return { status: 500, body: { error: INTERNAL_MESSAGE, code: 'internal' }, log: true };
}
