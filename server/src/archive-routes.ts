import { editionCatalog } from './edition-export.js';
import express from 'express';
import { ArchiveJobs } from './archive-jobs.js';
import { BackupError } from './backups.js';
import { maxRestoreBytes } from './beta.js';

/** Register before express.json: archive uploads must remain raw request streams. */
export function registerArchiveRoutes(app: express.Express, jobs: ArchiveJobs, resolve: {
  projectDir: (id: string) => Promise<string>; workspaceRoot: () => Promise<string>;
}) {
  const json = express.json({ limit: '16kb' });
  const webLimit = maxRestoreBytes(); // Read once so a bad value stops startup, not a restore.
  const run = (handler: express.RequestHandler): express.RequestHandler => async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try { await handler(req, res, next); }
    catch (error: any) {
      if (res.headersSent || res.destroyed) return;
      res.status(error instanceof BackupError ? error.status : 400).json({ error: error.message ?? String(error), code: error.code ?? 'ARCHIVE_ERROR' });
    }
  };
  app.post('/api/projects/:id/backup-jobs', run(async (req, res) => {
    res.status(202).json(await jobs.createExport(req.params.id, await resolve.projectDir(req.params.id)));
  }));
  app.post('/api/projects/:id/binder/package-jobs', express.json({ limit: '1mb' }), run(async (req, res) => {
    res.status(202).json(await jobs.createExport(req.params.id, await resolve.projectDir(req.params.id), { recipe: req.body?.recipe, snapshotHash: req.body?.snapshotHash }));
  }));
  app.get('/api/projects/:id/editions/catalog', run(async (req, res) => {
    res.json(await editionCatalog(await resolve.projectDir(req.params.id), req.params.id));
  }));
  for (const mode of ['preview', 'export'] as const) app.post(`/api/projects/:id/editions/${mode}-jobs`, express.json({ limit: '16mb' }), run(async (req, res) => {
    res.status(202).json(await jobs.createEdition(req.params.id, await resolve.projectDir(req.params.id), req.body?.recipe, mode, req.body?.snapshotHash, req.body?.acknowledgeWarnings));
  }));
  app.get('/api/archive-jobs/:jobId/edition-preview', run(async (req, res) => {
    res.type('application/json').sendFile(await jobs.editionPreview(req.params.jobId));
  }));
  app.post('/api/backup-imports', json, run(async (req, res) => {
    if (webLimit !== null && typeof req.body?.size === 'number' && req.body.size > webLimit) {
      throw new BackupError(413, 'RESTORE_TOO_LARGE_FOR_WEB', `This backup is over ${Math.floor(webLimit / 1_000_000)} MB, too large to restore through the web link. Ask your host to restore it for you.`);
    }
    res.status(202).json(await jobs.createImport(req.body?.filename, req.body?.size));
  }));
  app.put('/api/archive-jobs/:jobId/upload', run(async (req, res) => {
    res.status(202).json(await jobs.upload(req.params.jobId, req));
  }));
  app.get('/api/archive-jobs/:jobId', run(async (req, res) => { res.json(await jobs.get(req.params.jobId)); }));
  app.get('/api/archive-jobs/:jobId/download', run(async (req, res) => {
    const artifact = await jobs.download(req.params.jobId);
    res.type(artifact.type);
    res.download(artifact.path, artifact.name, error => { if (error && !res.headersSent) res.status(410).end(); });
  }));
  app.post('/api/archive-jobs/:jobId/restore', json, run(async (req, res) => {
    res.status(202).json(await jobs.restore(req.params.jobId, req.body?.snapshotHash, await resolve.workspaceRoot()));
  }));
  app.delete('/api/archive-jobs/:jobId', run(async (req, res) => { res.json(await jobs.cancel(req.params.jobId)); }));
  app.get('/api/projects/:id/backup-status', run(async (req, res) => { res.json(await jobs.status(req.params.id)); }));
}
