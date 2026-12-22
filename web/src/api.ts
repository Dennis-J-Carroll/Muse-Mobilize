import type { EditionRecipe, EditionStore, EditionCatalog } from '../../shared/story-edition';
import type { Ticket, TicketDraft } from '../../shared/tickets';
import { historySession, updateHistory, useEditHistory, type HistoryStatus } from './editHistory';
import type {
  AgentDef, AgentRun, CanonEntity, CanonEntityType, CanonFact, CanonStatus, CanonStore, CharacterProfile,
  DocumentMeta, MuseEvent, Patch, ProjectManifest,
  ConstraintStore, GoalStore, PremiseStore, ProgressProjection, ReferenceStore, StoryReference,
  LocalModelInstallResult, LocalModelProgress, PlotEdge, PlotEdgeRelation, PlotGraph, PlotNode, PlotNodeKind, PlotWorldRef,
  ProviderCheckResult, ProviderStatus, Scene, SceneBoard, SceneStatus, SceneTheme, Selection, SettingsView, StoryImage, WorkspaceDef, WorldMap, WorldProfile,
} from './types';
import type { StorySource, SourceSearchHit, SourceClassification, SourceAuthority } from './sources';
import { SOURCE_TOO_LARGE_MESSAGE, sourceFileTooLarge } from './sources';
import type { ConnectionStore, ConnectionTarget, StoryAttachment, StoryTag } from '../../shared/connections';
import type { Thread } from '../../shared/threads';
import type { VortexPageTransfer } from '../../shared/vortexTransfer';
import type { ResourceInfo, BinderRecipe } from '../../shared/project-tools';
import type { RecordProposal, RecordProposalInput } from '../../shared/record-proposals';

export interface AgentArrangement { id: string; name: string; agents: AgentDef[] }
export interface BinderPreview { html: string; included: number; omitted: number; warnings: string[]; receipt: { snapshotHash: string; capturedAt: string } }

async function filePayload(file: File, meta: Record<string, unknown> = {}): Promise<{ name: string; data: string } & Record<string, unknown>> {
  const buffer = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { name: file.name, data: btoa(binary), ...meta };
}

function imagePayload(file: File): Promise<{ name: string; mimeType: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      if (comma === -1) return reject(new Error(`Could not read ${file.name}.`));
      resolve({ name: file.name, mimeType: file.type, data: result.slice(comma + 1) });
    };
    reader.readAsDataURL(file);
  });
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const mutating = Boolean(init?.method && init.method !== 'GET');
  if (mutating) useEditHistory.setState((s) => ({ pending: s.pending + 1 }));
  try {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-muse-history-session': historySession(), ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Runtime returned non-JSON (${res.status}). Is the server running?`);
  }
  if (!res.ok) throw Object.assign(new Error(json.error ?? `Request failed (${res.status})`), json);
  const captured = res.headers?.get?.('x-muse-history');
  const projectId = /^\/api\/projects\/([^/]+)/.exec(path)?.[1];
  if (captured && projectId) updateHistory(projectId, JSON.parse(decodeURIComponent(captured)));
  return json as T;
  } finally { if (mutating) useEditHistory.setState((s) => ({ pending: Math.max(0, s.pending - 1) })); }
}

export const api = {
  previewRecordProposal: (id: string, input: RecordProposalInput) => req<{ proposal: RecordProposal }>(`/api/projects/${id}/record-proposals/preview`, { method: 'POST', body: JSON.stringify(input) }),
  applyRecordProposal: (id: string, proposal: RecordProposal) => req<{ proposal: RecordProposal }>(`/api/projects/${id}/record-proposals/apply`, { method: 'POST', body: JSON.stringify(proposal) }),
  history: (id: string) => req<{ history: HistoryStatus }>(`/api/projects/${id}/history`),
  restoreEdit: (id: string, direction: 'undo' | 'redo', expectedId: string) => req<{ history: HistoryStatus; label: string; files: string[] }>(`/api/projects/${id}/history/${direction}`, { method: 'POST', body: JSON.stringify({ expectedId }) }),
  resources: (id: string) => req<{ resources: ResourceInfo[] }>(`/api/projects/${id}/resources`),
  saveAgent: (id: string, agent: AgentDef, expectedRevision: string | null) => req<{ agent: AgentDef }>(`/api/projects/${id}/agents/save`, { method: 'POST', body: JSON.stringify({ agent, expectedRevision }) }),
  previewAgent: (id: string, agent: AgentDef, question: string) => req<{ context: { sections: { name: string; body: string }[]; summary: string[] } }>(`/api/projects/${id}/agents/preview`, { method: 'POST', body: JSON.stringify({ agent, question }) }),
  arrangements: (id: string) => req<{ arrangements: AgentArrangement[] }>(`/api/projects/${id}/agent-arrangements`),
  saveArrangement: (id: string, name: string, agentIds: string[]) => req<{ arrangement: AgentArrangement }>(`/api/projects/${id}/agent-arrangements`, { method: 'POST', body: JSON.stringify({ name, agentIds }) }),
  loadArrangement: (id: string, arrangementId: string) => req<{ agents: AgentDef[] }>(`/api/projects/${id}/agent-arrangements/${arrangementId}/load`, { method: 'POST' }),
  editions: (id: string) => req<EditionStore>(`/api/projects/${id}/editions`),
  editionCatalog: (id: string) => req<EditionCatalog>(`/api/projects/${id}/editions/catalog`),
  saveEdition: (id: string, recipe: EditionRecipe) => req<{ recipe: EditionRecipe }>(`/api/projects/${id}/editions/${recipe.id}`, { method: 'PUT', body: JSON.stringify({ recipe }) }),
  binder: (id: string) => req<{ recipe: BinderRecipe | null }>(`/api/projects/${id}/binder`),
  saveBinder: (id: string, recipe: BinderRecipe) => req<{ recipe: BinderRecipe }>(`/api/projects/${id}/binder`, { method: 'PUT', body: JSON.stringify({ recipe }) }),
  previewBinder: (id: string, recipe: BinderRecipe) => req<{ preview: BinderPreview }>(`/api/projects/${id}/binder/preview`, { method: 'POST', body: JSON.stringify({ recipe }) }),
  verifyBinder: (id: string, snapshotHash: string, recipe: BinderRecipe) => req<{ ok: true }>(`/api/projects/${id}/binder/verify`, { method: 'POST', body: JSON.stringify({ snapshotHash, recipe }) }),
  connections: (id: string) => req<{ connections: ConnectionStore }>(`/api/projects/${id}/connections`),
  threads: (id: string) => req<{ threads: Thread[] }>(`/api/projects/${id}/threads`),
  createThread: (id: string, body: { target: ConnectionTarget; text: string; agentId?: string; tagIds?: string[]; links?: ConnectionTarget[]; range?: { start: number; end: number; quote: string } }) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads`, { method: 'POST', body: JSON.stringify(body) }),
  replyThread: (id: string, threadId: string, body: { text: string; agentId?: string; expectedUpdatedAt?: string }) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/${threadId}/messages`, { method: 'POST', body: JSON.stringify(body) }),
  retryThreadMessage: (id: string, threadId: string, messageId: string) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/${threadId}/messages/${messageId}/retry`, { method: 'POST', body: '{}' }),
  updateThread: (id: string, threadId: string, body: { status?: 'open' | 'resolved'; trashed?: boolean; expectedUpdatedAt?: string }) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/${threadId}`, { method: 'PUT', body: JSON.stringify(body) }),
  editThreadMessage: (id: string, threadId: string, messageId: string, body: { text: string; expectedUpdatedAt?: string }) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/${threadId}/messages/${messageId}`, { method: 'PUT', body: JSON.stringify(body) }),
  updateThreadConnections: (id: string, threadId: string, body: { tagIds?: string[]; links?: ConnectionTarget[]; expectedUpdatedAt?: string }) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/${threadId}/connections`, { method: 'PUT', body: JSON.stringify(body) }),
  mergeThreads: (id: string, ids: string[]) =>
    req<{ thread: Thread }>(`/api/projects/${id}/threads/merge`, { method: 'POST', body: JSON.stringify({ ids }) }),
  deleteThread: (id: string, threadId: string) =>
    req<{ ok: true }>(`/api/projects/${id}/threads/${threadId}`, { method: 'DELETE' }),
  createTag: (id: string, label: string) => req<{ tag: StoryTag }>(`/api/projects/${id}/connections/tags`, { method: 'POST', body: JSON.stringify({ label }) }),
  renameTag: (id: string, tagId: string, label: string) => req<{ tag: StoryTag }>(`/api/projects/${id}/connections/tags/${tagId}`, { method: 'PUT', body: JSON.stringify({ label }) }),
  attachConnection: (id: string, body: { target: ConnectionTarget; tagId?: string; entity?: ConnectionTarget; range?: { start: number; end: number; quote: string } }) =>
    req<{ attachment: StoryAttachment }>(`/api/projects/${id}/connections/attachments`, { method: 'POST', body: JSON.stringify(body) }),
  removeConnection: (id: string, attachmentId: string) => req<{ ok: true }>(`/api/projects/${id}/connections/attachments/${attachmentId}`, { method: 'DELETE' }),
  restoreBackup: (backup: string) => req<{ project: ProjectManifest }>('/api/projects/restore', { method: 'POST', body: backup }),
  listProjects: () => req<{ projects: ProjectManifest[] }>('/api/projects'),
  createProject: (name: string, idea?: string) =>
    req<{ project: ProjectManifest }>('/api/projects', { method: 'POST', body: JSON.stringify(idea ? { name, idea } : { name }) }),
  openProject: (id: string) =>
    req<{ project: ProjectManifest; agents: AgentDef[]; workspaces: WorkspaceDef[] }>(`/api/projects/${id}`),
  uploadImage: async (id: string, file: File) =>
    req<{ image: StoryImage }>(`/api/projects/${id}/assets/images`, {
      method: 'POST',
      body: JSON.stringify(await imagePayload(file)),
    }),

  readDoc: (id: string, docId: string) =>
    req<{ meta: DocumentMeta; content: string }>(`/api/projects/${id}/documents/${docId}`),
  writeDoc: (id: string, docId: string, content: string, log = true) =>
    req<{ meta: DocumentMeta; savedAt: string }>(`/api/projects/${id}/documents/${docId}`, {
      method: 'PUT',
      body: JSON.stringify({ content, log }),
    }),
  createDoc: (id: string, title: string, kind: DocumentMeta['kind']) =>
    req<{ meta: DocumentMeta }>(`/api/projects/${id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ title, kind }),
    }),

  canon: (id: string) => req<{ canon: CanonStore }>(`/api/projects/${id}/canon`),
  createCanonEntity: (id: string, body: { type: CanonEntityType; name: string; aliases?: string[]; summary?: string; character?: CharacterProfile; world?: WorldProfile }) =>
    req<{ entity: CanonEntity }>(`/api/projects/${id}/canon/entities`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCanonEntity: (id: string, entityId: string, patch: Partial<Pick<CanonEntity, 'name' | 'aliases' | 'summary' | 'character' | 'world'>>) =>
    req<{ entity: CanonEntity }>(`/api/projects/${id}/canon/entities/${entityId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  createCanonFact: (id: string, body: Omit<CanonFact, 'id' | 'createdAt' | 'updatedAt'> & { status?: CanonStatus }) =>
    req<{ fact: CanonFact }>(`/api/projects/${id}/canon/facts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCanonFact: (id: string, factId: string, patch: Partial<CanonFact>) =>
    req<{ fact: CanonFact }>(`/api/projects/${id}/canon/facts/${factId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  plot: (id: string) => req<{ plot: PlotGraph }>(`/api/projects/${id}/plot`),
  createPlotNode: (id: string, body: {
    title: string; summary?: string; kind?: PlotNodeKind; section?: string; position?: { x: number; y: number };
    details?: Partial<PlotNode['details']>; documentId?: string; worldRefs?: PlotWorldRef[]; images?: StoryImage[];
  }) => req<{ node: PlotNode }>(`/api/projects/${id}/plot/nodes`, { method: 'POST', body: JSON.stringify(body) }),
  updatePlotNode: (id: string, nodeId: string, patch: Partial<Pick<PlotNode, 'title' | 'summary' | 'kind' | 'section' | 'position' | 'details' | 'documentId' | 'worldRefs' | 'images'>>) =>
    req<{ node: PlotNode }>(`/api/projects/${id}/plot/nodes/${nodeId}`, { method: 'PUT', body: JSON.stringify(patch) }),
  createPlotEdge: (id: string, body: { from: string; to: string; relation?: PlotEdgeRelation; label?: string }) =>
    req<{ edge: PlotEdge }>(`/api/projects/${id}/plot/edges`, { method: 'POST', body: JSON.stringify(body) }),
  updatePlotEdge: (id: string, edgeId: string, patch: Partial<Pick<PlotEdge, 'relation' | 'label'>>) =>
    req<{ edge: PlotEdge }>(`/api/projects/${id}/plot/edges/${edgeId}`, { method: 'PUT', body: JSON.stringify(patch) }),

  scenes: (id: string) => req<{ board: SceneBoard }>(`/api/projects/${id}/scenes`),
  createSceneTheme: (id: string, body: { name: string; description?: string }) =>
    req<{ theme: SceneTheme }>(`/api/projects/${id}/scenes/themes`, { method: 'POST', body: JSON.stringify(body) }),
  updateSceneTheme: (id: string, themeId: string, patch: Partial<Pick<SceneTheme, 'name' | 'description' | 'question' | 'motif'>>) =>
    req<{ theme: SceneTheme }>(`/api/projects/${id}/scenes/themes/${themeId}`, { method: 'PUT', body: JSON.stringify(patch) }),
  createScene: (id: string, body: {
    title: string; summary?: string; section?: string; purpose?: string; status?: SceneStatus; order?: number;
    documentId?: string; assets?: Scene['assets']; beats?: Scene['beats']; dialogue?: Scene['dialogue'];
  }) => req<{ scene: Scene }>(`/api/projects/${id}/scenes`, { method: 'POST', body: JSON.stringify(body) }),
  updateScene: (id: string, sceneId: string, patch: Partial<Pick<Scene, 'title' | 'summary' | 'section' | 'purpose' | 'status' | 'order' | 'documentId' | 'assets' | 'beats' | 'dialogue'>>) =>
    req<{ scene: Scene }>(`/api/projects/${id}/scenes/${sceneId}`, { method: 'PUT', body: JSON.stringify(patch) }),

  references: (id: string) => req<{ references: ReferenceStore }>(`/api/projects/${id}/references`),
  importVortexPage: (id: string, transfer: VortexPageTransfer) =>
    req<{ reference: StoryReference; duplicate: boolean; upgraded?: boolean }>(`/api/projects/${id}/references/vortex-import`, { method: 'POST', body: JSON.stringify(transfer) }),
  createReference: (id: string, body: Omit<StoryReference, 'id' | 'createdAt' | 'updatedAt'>) =>
    req<{ reference: StoryReference }>(`/api/projects/${id}/references`, { method: 'POST', body: JSON.stringify(body) }),
  updateReference: (id: string, referenceId: string, patch: Partial<Omit<StoryReference, 'id' | 'createdAt' | 'updatedAt'>>) =>
    req<{ reference: StoryReference }>(`/api/projects/${id}/references/${referenceId}`, { method: 'PUT', body: JSON.stringify(patch) }),
  deleteReference: (id: string, referenceId: string) =>
    req<{ reference: StoryReference }>(`/api/projects/${id}/references/${referenceId}`, { method: 'DELETE' }),

  tickets: (id: string) => req<{ tickets: Ticket[] }>(`/api/projects/${id}/tickets`),
  createTicket: (id: string, draft: TicketDraft) => req<{ ticket: Ticket }>(`/api/projects/${id}/tickets`, { method: 'POST', body: JSON.stringify(draft) }),
  updateTicket: (id: string, ticketId: string, draft: Partial<TicketDraft>) => req<{ ticket: Ticket }>(`/api/projects/${id}/tickets/${ticketId}`, { method: 'PUT', body: JSON.stringify(draft) }),
  deleteTicket: (id: string, ticketId: string) => req<{ ticket: Ticket; trashed: number }>(`/api/projects/${id}/tickets/${ticketId}`, { method: 'DELETE' }),
  ticketFromNotes: (id: string, title: string, noteIds: string[]) => req<{ ticket: Ticket; threads: Thread[] }>(`/api/projects/${id}/tickets/from-notes`, { method: 'POST', body: JSON.stringify({ title, noteIds }) }),
  addTicketNotes: (id: string, ticketId: string, noteIds: string[]) => req<{ threads: Thread[] }>(`/api/projects/${id}/tickets/${ticketId}/notes`, { method: 'POST', body: JSON.stringify({ noteIds }) }),
  releaseTicketNote: (id: string, ticketId: string, noteId: string) => req<{ thread: Thread }>(`/api/projects/${id}/tickets/${ticketId}/notes/${noteId}`, { method: 'DELETE' }),
  attachTicketReturn: (id: string, ticketId: string, sourceId: string) => req<{ ticket: Ticket }>(`/api/projects/${id}/tickets/${ticketId}/returns`, { method: 'POST', body: JSON.stringify({ sourceId }) }),
  detachTicketReturn: (id: string, ticketId: string, sourceId: string) => req<{ ticket: Ticket }>(`/api/projects/${id}/tickets/${ticketId}/returns/${sourceId}`, { method: 'DELETE' }),
  exportTicket: async (id: string, ticketId: string, format: 'markdown' | 'txt' | 'docx') => {
    const res = await fetch(`/api/projects/${id}/tickets/${ticketId}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-muse-history-session': historySession() },
      body: JSON.stringify({ format }),
    });
    if (!res.ok) {
      let message = `Export failed (${res.status})`;
      try { message = (await res.json()).error ?? message; } catch { /* keep default */ }
      throw new Error(message);
    }
    const captured = res.headers.get('x-muse-history');
    if (captured) updateHistory(id, JSON.parse(decodeURIComponent(captured)));
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
    return { blob: await res.blob(), fileName: name ? decodeURIComponent(name) : `ticket.${format === 'markdown' ? 'md' : format}` };
  },

  sources: (id: string) => req<{ sources: StorySource[] }>(`/api/projects/${id}/sources`),
  importSource: async (id: string, file: File, meta: { classification?: SourceClassification; authority?: SourceAuthority }) => {
    // Refuse before filePayload reads and base64-encodes the whole file.
    if (sourceFileTooLarge(file)) throw new Error(SOURCE_TOO_LARGE_MESSAGE);
    return req<{ source: StorySource; duplicate: boolean }>(`/api/projects/${id}/sources`, {
      method: 'POST',
      body: JSON.stringify(await filePayload(file, meta)),
    });
  },
  updateSource: (id: string, sourceId: string, patch: { title?: string; classification?: SourceClassification; authority?: SourceAuthority }) =>
    req<{ source: StorySource }>(`/api/projects/${id}/sources/${sourceId}`, { method: 'PUT', body: JSON.stringify(patch) }),
  reextractSource: (id: string, sourceId: string) =>
    req<{ source: StorySource }>(`/api/projects/${id}/sources/${sourceId}/reextract`, { method: 'POST' }),
  deleteSource: (id: string, sourceId: string) =>
    req<{ source: StorySource }>(`/api/projects/${id}/sources/${sourceId}`, { method: 'DELETE' }),
  sourceText: async (id: string, sourceId: string) => {
    const res = await fetch(`/api/projects/${id}/sources/${sourceId}/text`);
    if (!res.ok) throw new Error(`Could not open source (${res.status})`);
    return res.text();
  },
  searchSources: (id: string, body: { query: string; classifications?: SourceClassification[]; authorities?: SourceAuthority[]; sourceIds?: string[]; limit?: number }) =>
    req<{ hits: SourceSearchHit[] }>(`/api/projects/${id}/sources/search`, { method: 'POST', body: JSON.stringify(body) }),
  exportDocument: async (id: string, documentId: string, format: 'markdown' | 'txt' | 'docx', visibleContent?: string) => {
    const res = await fetch(`/api/projects/${id}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId, format, ...(visibleContent !== undefined ? { content: visibleContent } : {}) }),
    });
    if (!res.ok) {
      let message = `Export failed (${res.status})`;
      try { message = (await res.json()).error ?? message; } catch { /* keep default */ }
      throw new Error(message);
    }
    return res.blob();
  },

  constraints: (id: string) => req<{ constraints: ConstraintStore }>(`/api/projects/${id}/constraints`),
  updateConstraints: (id: string, constraints: ConstraintStore) =>
    req<{ constraints: ConstraintStore }>(`/api/projects/${id}/constraints`, { method: 'PUT', body: JSON.stringify(constraints) }),
  premise: (id: string) => req<{ premise: PremiseStore }>(`/api/projects/${id}/premise`),
  updatePremise: (id: string, premise: PremiseStore) =>
    req<{ premise: PremiseStore }>(`/api/projects/${id}/premise`, { method: 'PUT', body: JSON.stringify(premise) }),
  premiseWhatIfs: (id: string, basis: string) =>
    req<{ whatIfs: string[] }>(`/api/projects/${id}/premise/what-ifs`, { method: 'POST', body: JSON.stringify({ basis }) }),
  goals: (id: string) => req<{ goals: GoalStore }>(`/api/projects/${id}/goals`),
  updateGoals: (id: string, patch: Partial<Pick<GoalStore, 'sessionTarget' | 'milestones'>>) =>
    req<{ goals: GoalStore }>(`/api/projects/${id}/goals`, { method: 'PUT', body: JSON.stringify(patch) }),
  worldMap: (id: string) => req<{ worldMap: WorldMap }>(`/api/projects/${id}/world-map`),
  updateWorldMap: (id: string, patch: Partial<Omit<WorldMap, 'version'>>) =>
    req<{ worldMap: WorldMap }>(`/api/projects/${id}/world-map`, { method: 'PUT', body: JSON.stringify(patch) }),
  progress: (id: string) => req<{ progress: ProgressProjection }>(`/api/projects/${id}/progress`),

  setAgentState: (id: string, agentId: string, mode: string) =>
    req<{ agent: AgentDef }>(`/api/projects/${id}/agents/${agentId}/state`, {
      method: 'PUT',
      body: JSON.stringify({ mode }),
    }),

  ask: (id: string, body: { agentId: string; documentId?: string; selection?: Selection | null; question: string; sharedExcerpt?: string; focus?: { sourceId?: string; ticketId?: string }; history?: { question: string; answer: string }[] }) =>
    req<{ run: AgentRun }>(`/api/projects/${id}/ask`, { method: 'POST', body: JSON.stringify(body) }),

  applyPatch: (id: string, documentId: string, patch: Patch) =>
    req<{ content: string }>(`/api/projects/${id}/patches/apply`, {
      method: 'POST',
      body: JSON.stringify({ documentId, patch }),
    }),
  rejectPatch: (id: string, patchId: string) =>
    req<{ ok: true }>(`/api/projects/${id}/patches/reject`, { method: 'POST', body: JSON.stringify({ patchId }) }),

  events: (id: string, limit = 120) => req<{ events: MuseEvent[] }>(`/api/projects/${id}/events?limit=${limit}`),
  emit: (id: string, type: string, payload?: Record<string, unknown>) =>
    req<{ event: MuseEvent }>(`/api/projects/${id}/events`, { method: 'POST', body: JSON.stringify({ type, payload }) }),

  workspaces: (id: string) => req<{ workspaces: WorkspaceDef[] }>(`/api/projects/${id}/workspaces`),
  saveWorkspace: (id: string, ws: WorkspaceDef) =>
    req<{ workspace: WorkspaceDef }>(`/api/projects/${id}/workspaces`, { method: 'POST', body: JSON.stringify(ws) }),

  settings: () => req<{ settings: SettingsView; providers: ProviderStatus[] }>('/api/settings'),
  saveSettings: (patch: Record<string, string>) =>
    req<{ settings: SettingsView; providers: ProviderStatus[] }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  testProvider: (providerId: string) =>
    req<{ result: ProviderCheckResult }>(`/api/providers/${encodeURIComponent(providerId)}/test`, { method: 'POST' }),
  async installLocalModel(modelId: string, onProgress: (progress: LocalModelProgress) => void) {
    const res = await fetch(`/api/local-models/${encodeURIComponent(modelId)}/install`, { method: 'POST' });
    if (!res.ok) throw new Error(`Local model install failed (${res.status})`);
    if (!res.body) throw new Error('Runtime returned no install progress stream.');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result: LocalModelInstallResult | undefined;
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'progress') onProgress({ status: event.status, percent: event.percent });
        if (event.type === 'error') throw new Error(event.error);
        if (event.type === 'complete') result = { id: event.id, model: event.model };
      }
      if (done) break;
    }
    if (!result) throw new Error('Local model install ended before activation.');
    return result;
  },
};
