import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import type { StorySource } from './types.js';

/**
 * Source text extraction behind a worker thread. The parent asks for a time-limited
 * extraction and always gets a result: runExtraction never rejects.
 *
 * The worker side lives in this same file, guarded by `!isMainThread`. It loads
 * sources.ts with a dynamic import, so the static import from sources.ts back to
 * here does not create a cycle at module load.
 */

export interface ExtractedDoc {
  text: string;
  status: StorySource['extractionStatus'];
  warning?: string;
  locations: { paragraph: number; page?: number; heading?: string }[];
}

type SourceType = StorySource['sourceType'];

const DEFAULT_TIMEOUT_MS = 20_000;
const TIMEOUT_WARNING = 'This file took too long to read, so Muse stopped. The original is kept.';

const failed = (warning: string): ExtractedDoc => ({ text: '', status: 'failed', warning, locations: [] });

export function runExtraction(type: SourceType, bytes: Buffer, opts: { timeoutMs?: number } = {}): Promise<ExtractedDoc> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise<ExtractedDoc>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let worker: Worker;

    const finish = (doc: ExtractedDoc) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (worker) void worker.terminate().catch(() => undefined);
      resolve(doc);
    };

    try {
      worker = new Worker(new URL('./extract-worker.mjs', import.meta.url), { workerData: { type }, execArgv: [] });
    } catch (err: any) {
      resolve(failed(`This file could not be read: ${String(err?.message ?? err)}`));
      return;
    }

    timer = setTimeout(() => finish(failed(TIMEOUT_WARNING)), timeoutMs);
    worker.once('message', (doc: ExtractedDoc) => finish(doc));
    worker.once('error', (err: any) => finish(failed(`This file could not be read: ${String(err?.message ?? err)}`)));
    worker.once('exit', (code) => finish(failed(`This file could not be read: the reader stopped early (exit code ${code}).`)));

    // Copy into a fresh ArrayBuffer so the transfer never detaches the caller's Buffer.
    const copy = new Uint8Array(bytes);
    worker.postMessage(copy.buffer, [copy.buffer]);
  });
}

/* ------------------------------------------------------------ worker side */

async function extractInWorker(type: SourceType, bytes: Buffer): Promise<ExtractedDoc> {
  try {
    const { extractionFor } = await import('./sources.js');
    const extract = extractionFor(type);
    if (!extract) return failed('This file type has no extractor.');
    return extract(bytes);
  } catch (err: any) {
    return failed(`This file could not be read: ${String(err?.message ?? err)}`);
  }
}

if (!isMainThread && parentPort && workerData && typeof workerData === 'object' && 'type' in workerData) {
  const port = parentPort;
  const type = (workerData as { type: SourceType }).type;
  port.once('message', (buffer: ArrayBuffer) => {
    void extractInWorker(type, Buffer.from(buffer)).then((doc) => port.postMessage(doc));
  });
}
