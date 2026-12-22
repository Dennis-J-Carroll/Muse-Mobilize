import { readEditions, saveEdition } from './editions.js';
import { classifyError } from './errors.js';
import express from 'express';
import { ArchiveJobs } from './archive-jobs.js';
import { registerArchiveRoutes } from './archive-routes.js';
import { CONFIG_DIR } from './paths.js';
import { historyStatus, recordEdit, recordRejectable, restoreEdit, withProjectEdit } from './history.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  listProjects, createProject, readManifest, readDocument, writeDocument, createDocument,
  readAgents, setAgentState, readWorkspaces, saveWorkspace, projectDir, workspaceRoot, snapshot,
} from './projects.js';
import { readEvents, emit } from './events.js';
import { runAgent } from './agents.js';
import { applyPatch } from './protocol.js';
import { readSettings, writeSettings, redact } from './settings.js';
import { providerStatus, testProvider, resolveProvider } from './providers/index.js';
import { createCanonEntity, createCanonFact, readCanon, updateCanonEntity, updateCanonFact } from './canon.js';
import { createPlotEdge, createPlotNode, readPlot, updatePlotEdge, updatePlotNode } from './plot.js';
import { localModelInstaller } from './providers/local-models.js';
import { createScene, createSceneTheme, readScenes, updateScene, updateSceneTheme } from './scenes.js';
import { imageAssetPath, managedImageFileName, saveImageAsset } from './assets.js';
import { createReference, deleteReference, readReferences, updateReference } from './references.js';
import { importVortexPage } from './vortexImport.js';
import { openVortexPage, removeVortexSource, saveVortexRevision } from './vortexRoundTrip.js';
import { deleteOrphanedImages } from './imageGc.js';
import { readGoals, writeGoals } from './goals.js';
import { readPremise, writePremise, PREMISE_WORKING_MAX } from './premise.js';
import { generateWhatIfs } from './premise-what-ifs.js';
import { readConstraints, writeConstraints } from './constraints.js';
import { readProgress } from './progress.js';
import { readWorldMap, writeWorldMap } from './world-map.js';
import {
  readMediaCanvas, createMediaCanvasNode, updateMediaCanvasNode, removeMediaCanvasNode,
  createMediaCanvasEdge, removeMediaCanvasEdge, updateMediaCanvasCamera,
} from './media.js';
import { managedMediaFileName, saveMediaAsset, mediaAssetPath } from './mediaAssets.js';
import { deleteOrphanedMedia } from './mediaGc.js';
import { readConnections, createTag, renameTag, attachConnection, removeConnection } from './connections.js';
import { hasMuseMention } from '../../shared/threads.js';
import { addMessage, createThread, deleteForever, editMessage, listThreads, mergeThreads, readThreads, setConnections, setStatus, setTrashed, ThreadConflictError } from './threads.js';
import { museReply } from './thread-reply.js';
import { exportProjectBackup, restoreProjectBackup, BackupError } from './backups.js';
import {
  readSources, importSource, reextractSource, updateSourceMetadata, deleteSource, readSourceText, readSourceOriginal,
  searchSources, rebuildSourceIndexes,
} from './sources.js';
import { renderExport } from './export.js';
import { attachTicketReturn, createTicket, detachTicketReturn, readTicket, readTickets, setTicketStatus, updateTicket } from './tickets.js';
import { validateFocus } from './focus.js';
import { ticketFileName } from '../../shared/tickets.js';
import { addNotesToTicket, deleteTicketWithNotes, makeTicketFromNotes, releaseNoteFromTicket, ticketMarkdown } from './ticket-notes.js';
import { saveAgent, saveArrangement, readArrangements, loadArrangement, withAgentLock, parseManagedAgent } from './agent-config.js';
import { projectResources, resourceInfo } from './project-resources.js';
import { buildContext } from './context.js';
import { readBinder, saveBinder, previewBinder, verifyBinderSnapshot, packageBinder } from './binder.js';
import { applyRecordProposal, previewRecordProposal, RecordProposalError } from './record-proposals.js';
import { trialGuard, trialEnabled } from './trial.js';
import { hostGuard } from './host-guard.js';

const app = express();
app.use(hostGuard);
app.use(trialGuard);
if (trialEnabled()) await readSettings(); // Fail closed before listening if isolation is missing.
const archiveJobs = new ArchiveJobs(path.join(CONFIG_DIR, 'archive-jobs'));
registerArchiveRoutes(app, archiveJobs, { projectDir, workspaceRoot });

function historySession(req: express.Request): string | null {
  const value = req.get('x-muse-history-session');
  return value && /^[a-zA-Z0-9-]{8,100}$/.test(value) ? value : null;
}

async function editScope(req: express.Request): Promise<{ label: string; paths: string[] } | null> {
  if (!req.params.id || !['POST', 'PUT', 'DELETE'].includes(req.method)) return null;
  const route = String(req.route?.path ?? '').replace('/api/projects/:id/', '');
  const stores: Record<string, string> = { canon: 'canon/canon.json', plot: 'plot/plot.json', scenes: 'scenes/scenes.json', references: 'references/references.json', goals: 'goals/goals.json', premise: 'premise/premise.json', constraints: 'constraints/constraints.json', connections: 'connections/connections.json', 'world-map': 'world/map.json', media: 'media/canvases/default.json' };
  // Asking for what-ifs stores nothing, so it is not an undoable edit.
  if (route === 'premise/what-ifs') return null;
  // Tickets stay out of saved-change history: Muse runs append to a ticket's log and export marks it Out
  // outside any request the recorder sees, which would make Undo refuse with "changed elsewhere".
  const kind = route.split('/')[0];
  if (kind === 'tickets') return null;
  const verb = req.method === 'DELETE' ? 'Remove' : req.method === 'POST' ? 'Add' : 'Edit';
  if (route === 'references/vortex-import') return { label: 'Import Vortex comic page', paths: ['references', 'assets'] };
  if (route === 'references/:referenceId/vortex-save') return { label: 'Save Vortex comic revision', paths: ['references', 'assets'] };
  // Only a media node delete can touch an asset file (deleteOrphanedImages/deleteOrphanedMedia);
  // a media edge delete never does, so it's excluded from the 'assets' undo scope.
  if (stores[kind]) return { label: `${verb} ${kind === 'canon' ? 'story card' : kind === 'world-map' ? 'atlas background' : kind === 'media' ? 'canvas placement' : kind}`, paths: [stores[kind], ...((kind === 'references' && req.method === 'DELETE') || kind === 'world-map' || (kind === 'media' && req.method === 'DELETE' && route.endsWith('/nodes/:nodeId')) ? ['assets'] : []), ...(kind === 'references' && req.method === 'DELETE' ? ['references/vortex'] : [])] };
  if (route === 'documents/:docId' || route === 'patches/apply') {
    const doc = await readDocument(req.params.id, req.params.docId ?? req.body?.documentId);
    return { label: route === 'patches/apply' ? 'Accept suggested edit' : `Write ${doc.meta.title}`, paths: [doc.meta.path] };
  }
  if (route === 'documents') return { label: 'Create document', paths: ['project.json', 'manuscript', 'outline', 'notes', 'canon'] };
  if (route === 'sources' || route === 'sources/:sourceId') return { label: `${verb} Source`, paths: [req.method === 'PUT' ? 'sources/index.json' : 'sources'] };
  if (route === 'sources/:sourceId/reextract') return { label: 'Re-extract Source', paths: ['sources'] };
  if (route === 'agents/save' || route === 'agents/:agentId/state') return { label: 'Save agent', paths: ['agents'] };
  if (route === 'agent-arrangements' || route === 'agent-arrangements/:arrangementId/load') return { label: route.endsWith('/load') ? 'Load agent arrangement' : 'Save agent arrangement', paths: ['agents', 'studio'] };
  if (route === 'editions/:editionId' && req.method === 'PUT') return { label: 'Save Story Studio edition', paths: ['editions'] };
  if (route === 'binder' && req.method === 'PUT') return { label: 'Save binder recipe', paths: ['binder'] };
  if (route === 'workspaces') return { label: 'Save workspace', paths: ['workspaces'] };
  return null;
}

const wrap = (fn: express.RequestHandler): express.RequestHandler => async (req, res, next) => {
  try {
    const scope = await editScope(req);
    if (!scope) { await fn(req, res, next); return; }
    const dir = await projectDir(req.params.id);
    const session = historySession(req);
    // Do not acknowledge the mutation until its undo entry is captured.
    const sendJson = res.json.bind(res); let payload: unknown;
    res.json = ((body: unknown) => { payload = body; return res; }) as typeof res.json;
    try {
      await withProjectEdit(dir, () => recordEdit(dir, session, scope.label, scope.paths, async () => { await fn(req, res, next); }));
      if (session) res.set('x-muse-history', encodeURIComponent(JSON.stringify(historyStatus(dir, session))));
    } finally { res.json = sendJson; }
    res.json(payload);
  } catch (err: any) {
    const reply = classifyError(err); if (reply.log) console.error('[muse] request failed:', req.method, req.originalUrl, err);
    res.status(reply.status).json(reply.body);
  }
};

// Only portable restore accepts larger JSON. Parse and validate inside the
// backup boundary before any destination project is created.
app.post('/api/projects/restore', express.raw({ type: 'application/json', limit: '80mb' }), wrap(async (req, res) => {
  res.json({ project: await restoreProjectBackup(req.body) });
}));
// Media uploads need their own bounded body, not the general 8mb JSON limit:
// MAX_MEDIA_BYTES (25 MB) decoded is ~33.3 MB as base64, so 34mb covers the
// worst case with margin for the JSON envelope around it.
app.post('/api/projects/:id/assets/media', express.json({ limit: '34mb' }), wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const stored = await saveMediaAsset(dir, req.body ?? {});
  const media = {
    id: path.parse(stored.fileName).name,
    src: `/api/projects/${encodeURIComponent(req.params.id)}/assets/media/${stored.fileName}`,
  };
  await emit(dir, 'asset.media.uploaded', { mediaId: media.id, originalName: stored.originalName, size: stored.size });
  res.json({ media });
}));
// MAX_SOURCE_BYTES (20 MB) is ~26.7 MB as base64; 34mb covers it plus the JSON envelope.
app.post('/api/projects/:id/sources', express.json({ limit: '34mb' }), wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { source, duplicate } = await importSource(dir, {
    name: String(req.body?.name ?? ''),
    data: String(req.body?.data ?? ''),
    classification: req.body?.classification,
    authority: req.body?.authority,
  });
  await emit(dir, duplicate ? 'source.import.duplicate' : 'source.imported', {
    sourceId: source.id,
    title: source.title,
    sourceType: source.sourceType,
    sourceHash: source.sourceHash,
    extractionStatus: source.extractionStatus,
    chunks: source.chunkCount,
  });
  res.json({ source, duplicate });
}));
// Editable page sources can contain several original panel images.
app.use('/api/projects/:id/references/vortex-import', express.json({ limit: '40mb' }));
app.use('/api/projects/:id/references/:referenceId/vortex-save', express.json({ limit: '40mb' }));
app.use(express.json({ limit: '8mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, ...(process.env.MUSE_INSTANCE_ID ? { instance: process.env.MUSE_INSTANCE_ID } : {}) }));

/* ---------------------------------------------------------------- settings */

app.get('/api/settings', wrap(async (_req, res) => {
  res.json({ settings: redact(await readSettings()), providers: await providerStatus() });
}));

app.put('/api/settings', wrap(async (req, res) => {
  const body = req.body ?? {};
  const patch: Record<string, unknown> = {};
  for (const k of [
    'workspaceRoot', 'anthropicModel', 'openaiModel', 'googleModel', 'xaiModel',
    'ollamaBaseUrl', 'ollamaModel', 'defaultProvider',
  ]) {
    if (typeof body[k] === 'string') patch[k] = body[k];
  }
  // An empty string clears the key; undefined leaves it untouched.
  for (const k of ['anthropicApiKey', 'openaiApiKey', 'googleApiKey', 'xaiApiKey']) {
    if (typeof body[k] === 'string') patch[k] = body[k] || undefined;
  }
  await writeSettings(patch);
  res.json({ settings: redact(await readSettings()), providers: await providerStatus() });
}));

app.post('/api/providers/:id/test', wrap(async (req, res) => {
  res.json({ result: await testProvider(req.params.id) });
}));

app.post('/api/local-models/:id/install', async (req, res) => {
  res.status(200);
  res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.flushHeaders();
  const send = (payload: Record<string, unknown>) => res.write(`${JSON.stringify(payload)}\n`);
  try {
    const result = await localModelInstaller.install(req.params.id, (progress) => send({ type: 'progress', ...progress }));
    send({ type: 'complete', ...result });
  } catch (err: any) {
    send({ type: 'error', error: String(err?.message ?? err) });
  } finally {
    res.end();
  }
});

/* ---------------------------------------------------------------- projects */

app.get('/api/projects/:id/history', wrap(async (req, res) => {
  const session = historySession(req);
  if (!session) throw new Error('A browser history session is required.');
  res.json({ history: historyStatus(await projectDir(req.params.id), session) });
}));
app.post('/api/projects/:id/history/:direction', wrap(async (req, res) => {
  const session = historySession(req); const direction = req.params.direction;
  if (!session || !['undo', 'redo'].includes(direction) || typeof req.body?.expectedId !== 'string') throw new Error('A current undo or redo action is required.');
  const dir = await projectDir(req.params.id);
  const result = await restoreEdit(dir, session, direction as 'undo' | 'redo', req.body.expectedId);
  await emit(dir, `project.${direction}`, { label: result.label, files: result.files });
  res.json(result);
}));

app.get('/api/projects/:id/backup', wrap(async (req, res) => {
  const backup = await exportProjectBackup(req.params.id);
  res.set('content-disposition', `attachment; filename="muse-backup-${encodeURIComponent(req.params.id)}.json"`);
  res.json(backup);
}));

app.get('/api/projects/:id/connections', wrap(async (req, res) => {
  res.json({ connections: await readConnections(await projectDir(req.params.id)) });
}));
app.post('/api/projects/:id/connections/tags', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const tag = await createTag(dir, req.body);
  await emit(dir, 'connection.tag.created', { tagId: tag.id });
  res.json({ tag });
}));
app.put('/api/projects/:id/connections/tags/:tagId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const tag = await renameTag(dir, req.params.tagId, req.body);
  await emit(dir, 'connection.tag.renamed', { tagId: tag.id });
  res.json({ tag });
}));
app.post('/api/projects/:id/connections/attachments', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const attachment = await attachConnection(dir, req.body);
  await emit(dir, 'connection.attached', { attachmentId: attachment.id });
  res.json({ attachment });
}));
app.delete('/api/projects/:id/connections/attachments/:attachmentId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  await removeConnection(dir, req.params.attachmentId);
  await emit(dir, 'connection.removed', { attachmentId: req.params.attachmentId });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------ threads */

function parseTargetKey(value: string) {
  const split = value.indexOf(':');
  if (split < 1) throw new Error('target must look like kind:id');
  return { kind: value.slice(0, split) as 'canon', id: value.slice(split + 1) };
}

app.get('/api/projects/:id/threads', wrap(async (req, res) => {
  const target = typeof req.query.target === 'string' ? parseTargetKey(req.query.target) : undefined;
  res.json({ threads: await listThreads(await projectDir(req.params.id), target) });
}));

/**
 * Thread writes validate first and write atomically, so each is its own short undoable edit (a rejected one does
 * not clear undo history). They deliberately bypass `wrap`'s edit scope: a Muse reply's model call must never run
 * inside the project-wide edit lock, or every manuscript save would queue behind it.
 */
async function threadWrite<T>(req: express.Request, res: express.Response, dir: string, label: string, write: () => Promise<T>): Promise<T> {
  const session = historySession(req);
  const value = await recordRejectable(dir, session, label, ['threads/threads.json'], write);
  if (session) res.set('x-muse-history', encodeURIComponent(JSON.stringify(historyStatus(dir, session))));
  return value;
}

app.post('/api/projects/:id/threads/merge', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const thread = await threadWrite(req, res, dir, 'Combine notes', () => mergeThreads(dir, ids));
  await emit(dir, 'thread.merged', { threadId: thread.id, merged: ids.length });
  res.json({ thread });
}));

app.post('/api/projects/:id/threads', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  let thread = await threadWrite(req, res, dir, 'Add note', () => createThread(dir, { target: req.body?.target, text: req.body?.text, tagIds: req.body?.tagIds, links: req.body?.links, range: req.body?.range }));
  await emit(dir, 'thread.created', { threadId: thread.id, target: thread.target });
  if (hasMuseMention(thread.messages[0].text)) {
    thread = await museReply(req.params.id, dir, thread.id, req.body?.agentId, { record: (label, write) => threadWrite(req, res, dir, label, write) });
  }
  res.json({ thread });
}));

app.post('/api/projects/:id/threads/:tid/messages', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { thread: saved } = await threadWrite(req, res, dir, 'Add note', () => addMessage(dir, req.params.tid, { author: { kind: 'user' }, text: req.body?.text, expectedUpdatedAt: req.body?.expectedUpdatedAt }));
  const thread = hasMuseMention(String(req.body?.text ?? ''))
    ? await museReply(req.params.id, dir, saved.id, req.body?.agentId, { record: (label, write) => threadWrite(req, res, dir, label, write) })
    : saved;
  res.json({ thread });
}));

app.post('/api/projects/:id/threads/:tid/messages/:mid/retry', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const thread = await museReply(req.params.id, dir, req.params.tid, req.body?.agentId, {
    replacingMessageId: req.params.mid, record: (label, write) => threadWrite(req, res, dir, label, write),
  });
  res.json({ thread });
}));

app.put('/api/projects/:id/threads/:tid/connections', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { tagIds, links, expectedUpdatedAt } = req.body ?? {};
  const thread = await threadWrite(req, res, dir, 'Tag note', () => setConnections(dir, req.params.tid, { tagIds, links, expectedUpdatedAt }));
  res.json({ thread });
}));

app.put('/api/projects/:id/threads/:tid', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { status, trashed, expectedUpdatedAt } = req.body ?? {};
  const label = trashed !== undefined ? (trashed === true ? 'Trash note' : 'Restore note') : status === 'resolved' ? 'Resolve note' : 'Reopen note';
  const thread = await threadWrite(req, res, dir, label, async () => {
    let current = (await readThreads(dir)).threads.find((item) => item.id === req.params.tid);
    if (!current) throw new Error(`No such thread: ${req.params.tid}`);
    if (status !== undefined) current = await setStatus(dir, current.id, status, expectedUpdatedAt);
    if (trashed !== undefined) current = await setTrashed(dir, current.id, trashed === true, status === undefined ? expectedUpdatedAt : undefined);
    return current;
  });
  res.json({ thread });
}));

app.put('/api/projects/:id/threads/:tid/messages/:mid', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const thread = await threadWrite(req, res, dir, 'Edit note', () => editMessage(dir, req.params.tid, req.params.mid, { text: req.body?.text, expectedUpdatedAt: req.body?.expectedUpdatedAt }));
  res.json({ thread });
}));

app.delete('/api/projects/:id/threads/:tid', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  await threadWrite(req, res, dir, 'Delete note', () => deleteForever(dir, req.params.tid));
  res.json({ ok: true });
}));

app.get('/api/projects', wrap(async (_req, res) => res.json({ projects: await listProjects() })));

app.post('/api/projects', wrap(async (req, res) => {
  const name = String(req.body?.name ?? '').trim() || 'Untitled Story';
  const idea = String(req.body?.idea ?? '').trim();
  if (idea.length > PREMISE_WORKING_MAX) {
    res.status(400).json({ error: 'Idea is longer than 1200 characters.' });
    return;
  }
  res.json({ project: await createProject(name, idea) });
}));

app.post('/api/projects/:id/assets/images', wrap(async (req, res) => {
  const stored = await saveImageAsset(await projectDir(req.params.id), req.body ?? {});
  const image = {
    id: path.parse(stored.fileName).name,
    src: `/api/projects/${encodeURIComponent(req.params.id)}/assets/images/${stored.fileName}`,
    caption: '',
    tags: [],
  };
  await emit(await projectDir(req.params.id), 'asset.image.uploaded', {
    imageId: image.id,
    originalName: stored.originalName,
    size: stored.size,
  });
  res.json({ image });
}));

app.get('/api/projects/:id/assets/images/:fileName', wrap(async (req, res) => {
  const file = imageAssetPath(await projectDir(req.params.id), req.params.fileName);
  const bytes = await fs.readFile(file);
  res.type(path.extname(file)).set('cache-control', 'private, max-age=31536000, immutable').send(bytes);
}));

app.get('/api/projects/:id', wrap(async (req, res) => {
  const [project, agents, workspaces] = await Promise.all([
    readManifest(req.params.id),
    readAgents(req.params.id),
    readWorkspaces(req.params.id),
  ]);
  res.json({ project, agents, workspaces });
}));

/* --------------------------------------------------------------- documents */

app.get('/api/projects/:id/documents/:docId', wrap(async (req, res) => {
  const { meta, content } = await readDocument(req.params.id, req.params.docId);
  res.json({ meta, content });
}));

app.put('/api/projects/:id/documents/:docId', wrap(async (req, res) => {
  const content = String(req.body?.content ?? '');
  const meta = await writeDocument(req.params.id, req.params.docId, content);
  if (req.body?.log !== false) {
    await emit(await projectDir(req.params.id), 'document.saved', {
      documentId: meta.id,
      words: content.split(/\s+/).filter(Boolean).length,
    });
  }
  res.json({ meta, savedAt: new Date().toISOString() });
}));

app.post('/api/projects/:id/documents', wrap(async (req, res) => {
  const title = String(req.body?.title ?? 'Untitled').trim() || 'Untitled';
  const kind = (req.body?.kind ?? 'manuscript') as any;
  res.json({ meta: await createDocument(req.params.id, title, kind) });
}));

/* ------------------------------------------------------------------- canon */

// These routes own their locking/history boundary; preview is read-only.
app.post('/api/projects/:id/record-proposals/preview', wrap(async (req, res) => {
  res.json({ proposal: await previewRecordProposal(await projectDir(req.params.id), req.body) });
}));
app.post('/api/projects/:id/record-proposals/apply', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id); const session = historySession(req);
  const proposal = await applyRecordProposal(dir, session, req.body);
  if (session) res.set('x-muse-history', encodeURIComponent(JSON.stringify(historyStatus(dir, session))));
  res.json({ proposal });
}));

app.get('/api/projects/:id/canon', wrap(async (req, res) => {
  res.json({ canon: await readCanon(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/canon/entities', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const entity = await createCanonEntity(dir, req.body ?? {});
  await emit(dir, 'canon.entity.created', { entityId: entity.id, type: entity.type, name: entity.name });
  res.json({ entity });
}));

app.put('/api/projects/:id/canon/entities/:entityId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const entity = await updateCanonEntity(dir, req.params.entityId, req.body ?? {});
  await emit(dir, 'canon.entity.updated', { entityId: entity.id, type: entity.type, name: entity.name });
  res.json({ entity });
}));

app.post('/api/projects/:id/canon/facts', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const fact = await createCanonFact(dir, req.body ?? {});
  await emit(dir, 'canon.fact.created', { factId: fact.id, subject: fact.subject, status: fact.status });
  res.json({ fact });
}));

app.put('/api/projects/:id/canon/facts/:factId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const fact = await updateCanonFact(dir, req.params.factId, req.body ?? {});
  await emit(dir, 'canon.fact.updated', { factId: fact.id, status: fact.status });
  res.json({ fact });
}));

/* -------------------------------------------------------------------- plot */

app.get('/api/projects/:id/plot', wrap(async (req, res) => {
  res.json({ plot: await readPlot(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/plot/nodes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const node = await createPlotNode(dir, req.body ?? {});
  await emit(dir, 'plot.node.created', { nodeId: node.id, title: node.title, kind: node.kind });
  res.json({ node });
}));

app.put('/api/projects/:id/plot/nodes/:nodeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const node = await updatePlotNode(dir, req.params.nodeId, req.body ?? {});
  await emit(dir, 'plot.node.updated', { nodeId: node.id, title: node.title, kind: node.kind });
  res.json({ node });
}));

app.post('/api/projects/:id/plot/edges', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const edge = await createPlotEdge(dir, req.body ?? {});
  await emit(dir, 'plot.edge.created', { edgeId: edge.id, from: edge.from, to: edge.to, relation: edge.relation });
  res.json({ edge });
}));

app.put('/api/projects/:id/plot/edges/:edgeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const edge = await updatePlotEdge(dir, req.params.edgeId, req.body ?? {});
  await emit(dir, 'plot.edge.updated', { edgeId: edge.id, from: edge.from, to: edge.to, relation: edge.relation, label: edge.label });
  res.json({ edge });
}));

/* ------------------------------------------------------------------ scenes */

app.get('/api/projects/:id/scenes', wrap(async (req, res) => {
  res.json({ board: await readScenes(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/scenes/themes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const theme = await createSceneTheme(dir, req.body ?? {});
  await emit(dir, 'scene.theme.created', { themeId: theme.id, name: theme.name });
  res.json({ theme });
}));

app.put('/api/projects/:id/scenes/themes/:themeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const theme = await updateSceneTheme(dir, req.params.themeId, req.body ?? {});
  await emit(dir, 'scene.theme.updated', { themeId: theme.id, name: theme.name });
  res.json({ theme });
}));

app.post('/api/projects/:id/scenes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const scene = await createScene(dir, req.body ?? {});
  await emit(dir, 'scene.created', { sceneId: scene.id, title: scene.title, section: scene.section });
  res.json({ scene });
}));

app.put('/api/projects/:id/scenes/:sceneId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const scene = await updateScene(dir, req.params.sceneId, req.body ?? {});
  await emit(dir, 'scene.updated', {
    sceneId: scene.id,
    title: scene.title,
    status: scene.status,
    beats: scene.beats.length,
    dialogueLines: scene.dialogue.length,
  });
  res.json({ scene });
}));

/* -------------------------------------------------------------- references */

app.get('/api/vortex/editor', wrap(async (req, res) => {
  const projectId = String(req.query.project ?? '');
  const referenceId = String(req.query.reference ?? '');
  if (!/^[a-z0-9-]{1,100}$/i.test(projectId) || !/^[a-f0-9-]{36}$/i.test(referenceId)) throw new Error('Valid Muse page link required.');
  await openVortexPage(await projectDir(projectId), referenceId);
  const defaultVortex = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../Vortex/Vortex.html');
  const html = await fs.readFile(process.env.MUSE_VORTEX_HTML_PATH || defaultVortex, 'utf8');
  res.type('html').set('cache-control', 'no-store').send(html);
}));

app.get('/api/projects/:id/references', wrap(async (req, res) => {
  res.json({ references: await readReferences(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/references', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const reference = await createReference(dir, req.body ?? {});
  await emit(dir, 'reference.created', { referenceId: reference.id, kind: reference.kind, title: reference.title });
  res.json({ reference });
}));

app.post('/api/projects/:id/references/vortex-import', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const result = await importVortexPage(dir, req.params.id, req.body ?? {});
  if (!result.duplicate) await emit(dir, 'reference.created', { referenceId: result.reference.id, kind: 'image', title: result.reference.title });
  else if (result.upgraded) await emit(dir, 'reference.updated', { referenceId: result.reference.id, kind: 'image', title: result.reference.title });
  res.json(result);
}));

app.get('/api/projects/:id/references/:referenceId/vortex-edit', wrap(async (req, res) => {
  res.json(await openVortexPage(await projectDir(req.params.id), req.params.referenceId));
}));

app.post('/api/projects/:id/references/:referenceId/vortex-save', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const result = await saveVortexRevision(dir, req.params.id, req.params.referenceId, req.body ?? {});
  await emit(dir, 'reference.updated', { referenceId: result.reference.id, kind: 'image', title: result.reference.title });
  res.json(result);
}));

app.put('/api/projects/:id/references/:referenceId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const reference = await updateReference(dir, req.params.referenceId, req.body ?? {});
  await emit(dir, 'reference.updated', { referenceId: reference.id, kind: reference.kind, title: reference.title });
  res.json({ reference });
}));

app.delete('/api/projects/:id/references/:referenceId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const removed = await deleteReference(dir, req.params.referenceId);
  await removeVortexSource(dir, req.params.referenceId);
  const candidateFileNames = removed.images.flatMap((image) => {
    const fileName = managedImageFileName(image.src);
    return fileName ? [fileName] : [];
  });
  await deleteOrphanedImages(dir, candidateFileNames);
  await emit(dir, 'reference.deleted', { referenceId: removed.id, kind: removed.kind, title: removed.title });
  res.json({ reference: removed });
}));

/* ----------------------------------------------------------------- premise */

app.get('/api/projects/:id/premise', wrap(async (req, res) => {
  res.json({ premise: await readPremise(await projectDir(req.params.id)) });
}));

app.put('/api/projects/:id/premise', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const premise = await writePremise(dir, req.body ?? {});
  await emit(dir, 'premise.updated', { variants: premise.variants.length, hasWorking: Boolean(premise.working) });
  res.json({ premise });
}));

app.post('/api/projects/:id/premise/what-ifs', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const basis = String(req.body?.basis ?? '').trim().slice(0, PREMISE_WORKING_MAX);
  if (!basis) throw new Error('Write a premise or fill the logline slots before asking for what-ifs.');
  const whatIfs = await generateWhatIfs(await resolveProvider('default'), basis);
  await emit(dir, 'premise.what-ifs', { count: whatIfs.length });
  res.json({ whatIfs });
}));

/* ------------------------------------------------------------- constraints */

app.get('/api/projects/:id/constraints', wrap(async (req, res) => {
  res.json({ constraints: await readConstraints(await projectDir(req.params.id)) });
}));

app.put('/api/projects/:id/constraints', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const constraints = await writeConstraints(dir, req.body ?? {});
  const items = constraints.pinned?.items ?? [];
  await emit(dir, 'constraints.updated', { pinned: Boolean(constraints.pinned), done: items.filter((item) => item.done).length, total: items.length });
  res.json({ constraints });
}));

/* ------------------------------------------------------------------- goals */

app.get('/api/projects/:id/goals', wrap(async (req, res) => {
  res.json({ goals: await readGoals(await projectDir(req.params.id)) });
}));

app.put('/api/projects/:id/goals', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const goals = await writeGoals(dir, req.body ?? {});
  await emit(dir, 'goals.updated', {
    wordTarget: goals.sessionTarget.wordTarget,
    minutesTarget: goals.sessionTarget.minutesTarget,
    milestones: goals.milestones.length,
  });
  res.json({ goals });
}));

/* --------------------------------------------------------------- world-map */

app.get('/api/projects/:id/world-map', wrap(async (req, res) => {
  res.json({ worldMap: await readWorldMap(await projectDir(req.params.id)) });
}));

app.put('/api/projects/:id/world-map', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const previous = await readWorldMap(dir);
  const worldMap = await writeWorldMap(dir, req.body ?? {});
  if (previous.image && previous.image.src !== worldMap.image?.src) {
    const fileName = managedImageFileName(previous.image.src);
    if (fileName) await deleteOrphanedImages(dir, [fileName]);
  }
  await emit(dir, 'world-map.updated', { hasImage: Boolean(worldMap.image), visible: worldMap.visible });
  res.json({ worldMap });
}));

/* --------------------------------------------------------------- media */

app.get('/api/projects/:id/media/canvas', wrap(async (req, res) => {
  res.json({ mediaCanvas: await readMediaCanvas(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/media/nodes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { node, store } = await createMediaCanvasNode(dir, req.body?.expectedRevision, req.body?.node ?? {});
  await emit(dir, 'media.node.created', { nodeId: node.id, kind: node.kind });
  res.json({ node, mediaCanvas: store });
}));

app.put('/api/projects/:id/media/nodes/:nodeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { node, store } = await updateMediaCanvasNode(dir, req.body?.expectedRevision, req.params.nodeId, req.body?.patch ?? {});
  res.json({ node, mediaCanvas: store });
}));

app.delete('/api/projects/:id/media/nodes/:nodeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { removedNode, store } = await removeMediaCanvasNode(dir, req.query.expectedRevision, req.params.nodeId);
  if (removedNode.kind === 'image') {
    const fileName = managedImageFileName(removedNode.assetSrc);
    if (fileName) await deleteOrphanedImages(dir, [fileName]);
  } else {
    const fileName = managedMediaFileName(removedNode.assetSrc);
    if (fileName) await deleteOrphanedMedia(dir, [fileName]);
  }
  res.json({ mediaCanvas: store });
}));

app.post('/api/projects/:id/media/edges', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { edge, store } = await createMediaCanvasEdge(dir, req.body?.expectedRevision, req.body?.edge ?? {});
  res.json({ edge, mediaCanvas: store });
}));

app.delete('/api/projects/:id/media/edges/:edgeId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { store } = await removeMediaCanvasEdge(dir, req.query.expectedRevision, req.params.edgeId);
  res.json({ mediaCanvas: store });
}));

app.put('/api/projects/:id/media/camera', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { store } = await updateMediaCanvasCamera(dir, req.body?.expectedRevision, req.body?.camera ?? {});
  res.json({ mediaCanvas: store });
}));

app.get('/api/projects/:id/assets/media/:fileName', wrap(async (req, res) => {
  const file = mediaAssetPath(await projectDir(req.params.id), req.params.fileName);
  res.set('cache-control', 'private, max-age=31536000, immutable');
  res.sendFile(file, { acceptRanges: true }, (error) => {
    if (error && !res.headersSent) res.status(404).json({ error: 'media file not found' });
  });
}));

/* ---------------------------------------------------------------- progress */

app.get('/api/projects/:id/progress', wrap(async (req, res) => {
  res.json({ progress: await readProgress(await projectDir(req.params.id)) });
}));

/* ------------------------------------------------------------------ agents */

app.get('/api/projects/:id/agents', wrap(async (req, res) => res.json({ agents: await readAgents(req.params.id) })));

app.get('/api/projects/:id/resources', wrap(async (req, res) => res.json({ resources: (await projectResources(req.params.id)).map(resourceInfo) })));
app.post('/api/projects/:id/agents/save', wrap(async (req, res) => res.json({ agent: await saveAgent(req.params.id, req.body?.agent, req.body?.expectedRevision) })));
app.post('/api/projects/:id/agents/preview', wrap(async (req, res) => {
  const agent = parseManagedAgent(req.body?.agent);
  res.json({ context: await buildContext(req.params.id, agent, { question: String(req.body?.question ?? ''), documentId: req.body?.documentId }) });
}));
app.get('/api/projects/:id/agent-arrangements', wrap(async (req, res) => res.json({ arrangements: await readArrangements(req.params.id) })));
app.post('/api/projects/:id/agent-arrangements', wrap(async (req, res) => res.json({ arrangement: await saveArrangement(req.params.id, req.body?.name, req.body?.agentIds) })));
app.post('/api/projects/:id/agent-arrangements/:arrangementId/load', wrap(async (req, res) => res.json({ agents: await loadArrangement(req.params.id, req.params.arrangementId) })));

app.get('/api/projects/:id/editions', wrap(async (req, res) => res.json(await readEditions(req.params.id))));
app.put('/api/projects/:id/editions/:editionId', wrap(async (req, res) => res.json({ recipe: await saveEdition(req.params.id, req.params.editionId, req.body?.recipe) })));

app.get('/api/projects/:id/binder', wrap(async (req, res) => res.json({ recipe: await readBinder(req.params.id) })));
app.put('/api/projects/:id/binder', wrap(async (req, res) => res.json({ recipe: await saveBinder(req.params.id, req.body?.recipe) })));
app.post('/api/projects/:id/binder/preview', wrap(async (req, res) => res.json({ preview: await previewBinder(req.params.id, req.body?.recipe) })));
app.post('/api/projects/:id/binder/verify', wrap(async (req, res) => { await verifyBinderSnapshot(req.params.id, req.body?.snapshotHash, req.body?.recipe); res.json({ ok: true }); }));
app.post('/api/projects/:id/binder/package', wrap(async (req, res) => {
  if (typeof req.body?.snapshotHash !== 'string') throw new Error('Preview the project before packaging.');
  const zip = await packageBinder(req.params.id, req.body?.recipe, req.body.snapshotHash);
  res.set('content-type', 'application/zip');
  res.set('content-disposition', 'attachment; filename="muse-project.zip"');
  res.send(zip);
}));

app.put('/api/projects/:id/agents/:agentId/state', wrap(async (req, res) => {
  const mode = req.body?.mode;
  if (!['live', 'idle', 'frozen'].includes(mode)) throw new Error('mode must be live | idle | frozen');
  res.json({ agent: await withAgentLock(req.params.id, () => setAgentState(req.params.id, req.params.agentId, mode)) });
}));

app.post('/api/projects/:id/ask', wrap(async (req, res) => {
  const { agentId, documentId, selection, question, attachments, sharedExcerpt } = req.body ?? {};
  if (!agentId) throw new Error('agentId is required');
  const { focus, history } = validateFocus(req.body?.focus, req.body?.history);
  const run = await runAgent(req.params.id, {
    agentId,
    documentId,
    selection: selection && selection.text ? selection : null,
    question: String(question ?? '').trim() || 'Read this passage and tell me what you see.',
    attachments,
    sharedExcerpt,
    focus,
    history,
  });
  res.json({ run });
}));

/* ----------------------------------------------------------------- tickets */

app.get('/api/projects/:id/tickets', wrap(async (req, res) => {
  res.json({ tickets: await readTickets(await projectDir(req.params.id)) });
}));

app.post('/api/projects/:id/tickets', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const ticket = await createTicket(dir, req.body ?? {});
  await emit(dir, 'ticket.created', { ticketId: ticket.id, title: ticket.title, origin: ticket.origin });
  res.json({ ticket });
}));

app.put('/api/projects/:id/tickets/:ticketId', wrap(async (req, res) => {
  res.json({ ticket: await updateTicket(await projectDir(req.params.id), req.params.ticketId, req.body ?? {}) });
}));

app.delete('/api/projects/:id/tickets/:ticketId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const { ticket, trashed } = await deleteTicketWithNotes(dir, req.params.ticketId, ticketRecorder(req, res, dir));
  await emit(dir, 'ticket.deleted', { ticketId: ticket.id, title: ticket.title, trashedNotes: trashed });
  res.json({ ticket, trashed });
}));

// Tickets are built on the Notes Board from notes. The ticket itself stays out of undo history; moving notes in or out is undoable.
const ticketRecorder = (req: express.Request, res: express.Response, dir: string) =>
  <T>(label: string, write: () => Promise<T>) => threadWrite(req, res, dir, label, write);

app.post('/api/projects/:id/tickets/from-notes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const noteIds = Array.isArray(req.body?.noteIds) ? req.body.noteIds.map(String) : [];
  const result = await makeTicketFromNotes(dir, String(req.body?.title ?? ''), noteIds, ticketRecorder(req, res, dir));
  await emit(dir, 'ticket.created', { ticketId: result.ticket.id, title: result.ticket.title, origin: 'writer', notes: result.threads.length });
  res.json(result);
}));

app.post('/api/projects/:id/tickets/:ticketId/notes', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const noteIds = Array.isArray(req.body?.noteIds) ? req.body.noteIds.map(String) : [];
  res.json({ threads: await addNotesToTicket(dir, req.params.ticketId, noteIds, ticketRecorder(req, res, dir)) });
}));

app.delete('/api/projects/:id/tickets/:ticketId/notes/:noteId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  res.json({ thread: await releaseNoteFromTicket(dir, req.params.ticketId, req.params.noteId, ticketRecorder(req, res, dir)) });
}));

// Exporting is taking the ticket away, so it marks the ticket "out" (unless already returned or closed).
app.post('/api/projects/:id/tickets/:ticketId/export', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const format = String(req.body?.format ?? 'markdown');
  let ticket = await readTicket(dir, req.params.ticketId);
  const rendered = renderExport(ticket.title, await ticketMarkdown(dir, ticket), format);
  if (ticket.status === 'open') ticket = await setTicketStatus(dir, ticket.id, 'out');
  await emit(dir, 'ticket.exported', { ticketId: ticket.id, format });
  res.set('content-type', rendered.mimeType);
  res.set('content-disposition', `attachment; filename="${encodeURIComponent(ticketFileName(ticket.title, rendered.fileName.split('.').pop() ?? 'md'))}"`);
  res.set('x-muse-ticket-status', ticket.status);
  res.send(rendered.body);
}));

app.post('/api/projects/:id/tickets/:ticketId/returns', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const ticket = await attachTicketReturn(dir, req.params.ticketId, String(req.body?.sourceId ?? ''));
  await emit(dir, 'ticket.returned', { ticketId: ticket.id, sourceId: req.body?.sourceId });
  res.json({ ticket });
}));

app.delete('/api/projects/:id/tickets/:ticketId/returns/:sourceId', wrap(async (req, res) => {
  res.json({ ticket: await detachTicketReturn(await projectDir(req.params.id), req.params.ticketId, req.params.sourceId) });
}));

/* ----------------------------------------------------------------- patches */

app.post('/api/projects/:id/patches/apply', wrap(async (req, res) => {
  const { documentId, patch } = req.body ?? {};
  if (!documentId || !patch) throw new Error('documentId and patch are required');
  const { content } = await readDocument(req.params.id, documentId);
  const result = applyPatch(content, patch);
  const dir = await projectDir(req.params.id);
  if (!result.ok) {
    await emit(dir, 'patch.rejected', { patchId: patch.id, reason: result.reason });
    res.status(409).json({ error: result.message, reason: result.reason });
    return;
  }
  await snapshot(req.params.id, documentId, content, `before patch ${patch.id}`);
  await writeDocument(req.params.id, documentId, result.text);
  await emit(dir, 'patch.accepted', { patchId: patch.id, documentId, reason: patch.reason });
  await emit(dir, 'document.saved', {
    documentId,
    words: result.text.split(/\s+/).filter(Boolean).length,
    patchId: patch.id,
  });
  res.json({ content: result.text });
}));

app.post('/api/projects/:id/patches/reject', wrap(async (req, res) => {
  await emit(await projectDir(req.params.id), 'patch.rejected', { patchId: req.body?.patchId });
  res.json({ ok: true });
}));

/* ------------------------------------------------- quick manuscript export */

app.post('/api/projects/:id/export', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const documentId = String(req.body?.documentId ?? '');
  const format = String(req.body?.format ?? 'markdown');
  let content: string;
  let meta: { id: string; title: string };
  if (req.body?.content !== undefined) {
    // Explicit visible-draft export: the browser sends the exact text it shows.
    // The document must exist, but nothing on disk is ever written or changed.
    meta = await readManifest(req.params.id).then((m) => {
      const found = m.documents.find((d) => d.id === documentId);
      if (!found) throw new Error(`No such document: ${documentId}`);
      return { id: found.id, title: found.title };
    });
    content = String(req.body.content);
  } else {
    const doc = await readDocument(req.params.id, documentId);
    meta = { id: doc.meta.id, title: doc.meta.title };
    content = doc.content;
  }
  const rendered = renderExport(meta.title, content, format);
  const hash = createHash('sha256').update(content, 'utf8').digest('hex');
  await emit(dir, 'document.exported', {
    documentId: meta.id,
    title: meta.title,
    format,
    rendererVersion: 1,
    sourceRevisionHash: hash,
    bytes: Buffer.byteLength(rendered.body, 'utf8'),
    visibleDraft: req.body?.content !== undefined,
  });
  res.set('content-type', rendered.mimeType);
  res.set('content-disposition', `attachment; filename="${encodeURIComponent(rendered.fileName)}"`);
  res.send(rendered.body);
}));

/* ------------------------------------------------------------------ sources */

app.get('/api/projects/:id/sources', wrap(async (req, res) => {
  res.json({ sources: await readSources(await projectDir(req.params.id)) });
}));

app.put('/api/projects/:id/sources/:sourceId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const source = await updateSourceMetadata(dir, req.params.sourceId, {
    title: req.body?.title,
    classification: req.body?.classification,
    authority: req.body?.authority,
  });
  await emit(dir, 'source.metadata.updated', {
    sourceId: source.id,
    title: source.title,
    classification: source.classification,
    authority: source.authority,
  });
  res.json({ source });
}));

app.post('/api/projects/:id/sources/:sourceId/reextract', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const source = await reextractSource(dir, req.params.sourceId);
  await emit(dir, 'source.reextracted', {
    sourceId: source.id,
    sourceHash: source.sourceHash,
    extractionStatus: source.extractionStatus,
    chunks: source.chunkCount,
  });
  res.json({ source });
}));

app.delete('/api/projects/:id/sources/:sourceId', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const source = await deleteSource(dir, req.params.sourceId);
  await emit(dir, 'source.deleted', { sourceId: source.id, title: source.title });
  res.json({ source });
}));

// Extracted text only: the pane's reading view never exposes original bytes.
app.get('/api/projects/:id/sources/:sourceId/text', wrap(async (req, res) => {
  res.set('content-type', 'text/plain; charset=utf-8');
  res.send(await readSourceText(await projectDir(req.params.id), req.params.sourceId));
}));

app.post('/api/projects/:id/sources/search', wrap(async (req, res) => {
  const dir = await projectDir(req.params.id);
  const hits = await searchSources(dir, {
    query: String(req.body?.query ?? ''),
    sourceIds: Array.isArray(req.body?.sourceIds) ? req.body.sourceIds.map(String) : undefined,
    classifications: Array.isArray(req.body?.classifications) ? req.body.classifications : undefined,
    authorities: Array.isArray(req.body?.authorities) ? req.body.authorities : undefined,
    limit: Number(req.body?.limit) || undefined,
  });
  await emit(dir, 'source.searched', { query: String(req.body?.query ?? ''), results: hits.length });
  res.json({ hits });
}));

/* ------------------------------------------------------- events, workspaces */

app.get('/api/projects/:id/events', wrap(async (req, res) => {
  const limit = Math.min(1000, Number(req.query.limit ?? 200) || 200);
  res.json({ events: await readEvents(await projectDir(req.params.id), limit) });
}));

app.post('/api/projects/:id/events', wrap(async (req, res) => {
  const { type, payload, actor } = req.body ?? {};
  if (!type) throw new Error('type is required');
  res.json({ event: await emit(await projectDir(req.params.id), String(type), payload, actor) });
}));

app.get('/api/projects/:id/workspaces', wrap(async (req, res) => res.json({ workspaces: await readWorkspaces(req.params.id) })));

app.post('/api/projects/:id/workspaces', wrap(async (req, res) => res.json({ workspace: await saveWorkspace(req.params.id, req.body ?? {}) })));

const PORT = Number(process.env.MUSE_PORT ?? 5178);
if (process.env.MUSE_WEB_DIR) {
  const webRoot = path.resolve(process.env.MUSE_WEB_DIR);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Unknown API route' }); });
  app.use(express.static(webRoot, { dotfiles: 'deny' }));
  app.get('*', (_req, res) => res.sendFile(path.join(webRoot, 'index.html')));
}
// Body-parser and other uncaught errors reach here; answer in JSON the UI can read, never Express HTML.
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large') return void res.status(413).json({ error: 'That upload is larger than the server accepts.', code: 'body_too_large' });
  if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'The request body is not valid JSON.', code: 'bad_json' });
  const reply = classifyError(err); if (reply.log) console.error('[muse] request failed:', req.method, req.originalUrl, err);
  res.status(reply.status).json(reply.body);
});
// Loopback by default because the API has no authentication.
const HOST = process.env.MUSE_HOST || '127.0.0.1';
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
app.listen(PORT, HOST, () => {
  console.log(`[muse] project runtime listening on http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}`);
  if (!LOOPBACK) console.warn(`[muse] MUSE_HOST=${HOST} exposes the runtime API to your network. It has no login: anyone who can reach this address can read and change your projects.`);
});
