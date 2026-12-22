import { applyDock, type DockTarget } from './dockLayout';
import { emptyValueHistory, rememberValue, travelValue, updateHistory, useEditHistory, type ValueHistory } from './editHistory';
import { create } from 'zustand';
import type { ReactNode } from 'react';
import { api } from './api';
import { reconcileDeskPanes, type DeskPane } from './desks';
import { placementBounds, sideBySideBounds, type CardPlacement } from './cardPlacement';
import type { WorkspaceViewport } from './workspaceLayout';
import { draftJournal, draftKey, documentDraftScope, type DraftEntry } from './draftRecovery';
import { recordWriteBlocked } from './recordProposalGuard';
import type {
  AgentDef, AgentRun, CanonEntity, CanonEntityType, CanonFact, CanonStatus, CanonStore, CharacterProfile,
  ConstraintItem, ConstraintStore, FloatingPanel, GoalStore, PremiseStore, ProgressProjection, ReferenceStore, StoryReference,
  LocalModelInstallResult, LocalModelProgress, MuseEvent, Pane, PaneType, Patch, ProjectManifest,
  PlotEdge, PlotEdgeRelation, PlotGraph, PlotNode, PlotNodeKind, PlotWorldRef,
  ProviderCheckResult, ProviderStatus, Region, Scene, SceneBoard, SceneStatus, SceneTheme, Selection, SettingsView, StoryImage, WorkspaceDef, WorldMap, WorldProfile,
} from './types';
import type { StorySource, SourceSearchHit, SourceClassification, SourceAuthority } from './sources';
import { SOURCE_TOO_LARGE_MESSAGE, sourceFileTooLarge } from './sources';

interface DocState {
  content: string;
  dirty: boolean;
  savedAt?: string;
  title: string;
  baseContent?: string;
  journalRevision?: string;
  recovery?: DraftEntry<string>;
  applyingPatch?: boolean;
  history?: ValueHistory<string>;
}

/** Writer-attached source/ticket for one question, plus the recent exchanges asked with the same attachment. */
export interface AskFocus { key: string; focus: { sourceId?: string; ticketId?: string }; history: { question: string; answer: string }[] }

interface State {
  ready: boolean;
  error: string | null;
  notice: string | null;

  projects: ProjectManifest[];
  project: ProjectManifest | null;
  agents: AgentDef[];
  workspaces: WorkspaceDef[];
  activeWorkspace: string | null;

  docs: Record<string, DocState>;
  panes: Pane[];
  floatingPanels: FloatingPanel[];
  floatingEditorContents: Record<string, ReactNode>;
  rightWidth: number;
  bottomHeight: number;

  selection: Selection | null;
  runs: Record<string, AgentRun[]>;
  busy: Record<string, boolean>;
  events: MuseEvent[];
  canon: CanonStore | null;
  plot: PlotGraph | null;
  sceneBoard: SceneBoard | null;
  references: ReferenceStore | null;
  goals: GoalStore | null;
  premise: PremiseStore | null;
  constraints: ConstraintStore | null;
  progress: ProgressProjection | null;
  worldMap: WorldMap | null;
  worldFocusEntityId: string | null;
  plotFocusNodeId: string | null;
  sceneFocusId: string | null;
  sources: StorySource[] | null;
  sourcesLoadError: { code?: string; message: string } | null;
  sourceHits: SourceSearchHit[] | null;
  sourceHitsFor: string | null;
  sourcesBusy: boolean;

  settings: SettingsView | null;
  providers: ProviderStatus[];

  bootstrap: () => Promise<void>;
  /** Resolves to the new story's id once it exists on the server, even if opening it then failed; null if nothing was created. */
  newProject: (name: string, idea?: string) => Promise<string | null>;
  /** Open a story this session just created, with its premise when it began from an idea. */
  startNewProject: (id: string, idea?: string) => Promise<void>;
  openProject: (id: string) => Promise<void>;
  uploadStoryImage: (file: File) => Promise<StoryImage>;

  loadDoc: (docId: string) => Promise<void>;
  editDoc: (docId: string, content: string, history?: ValueHistory<string>) => void;
  travelDoc: (docId: string, direction: 'undo' | 'redo') => void;
  restoreSavedEdit: (direction: 'undo' | 'redo') => Promise<void>;
  flushDoc: (docId: string) => Promise<void>;
  resolveDocRecovery: (docId: string, choice: 'restore' | 'discard') => void;

  openPane: (type: PaneType, opts?: { bindingId?: string; title?: string; region?: Region; focus?: boolean }) => void;
  closePane: (paneId: string) => void;
  setPaneSize: (paneId: string, mode: Pane['sizeMode']) => void;
  resizePane: (paneId: string, width: number, height: number) => void;
  floatPane: (paneId: string, bounds: { x: number; y: number; width: number; height: number }) => void;
  returnPaneToLayout: (paneId: string) => void;
  /** Dock a pane beside another (or at the end of a region) at the given size. */
  dockPane: (paneId: string, target: DockTarget) => void;
  raisePane: (paneId: string) => void;
  tileDocuments: () => void;
  restoreDeskPanes: (panes: DeskPane[]) => void;
  openFloatingPanel: (cfg: { id: string; paneType: PaneType; title: string; width?: number; height?: number }) => void;
  closeFloatingPanel: (id: string) => void;
  dockFloatingPanel: (id: string) => void;
  undockFloatingPanel: (id: string) => void;
  moveFloatingPanel: (id: string, x: number, y: number) => void;
  resizeFloatingPanel: (id: string, bounds: { x: number; y: number; width: number; height: number }) => void;
  focusFloatingPanel: (id: string) => void;
  placeFloatingPanel: (id: string, placement: CardPlacement, viewport: WorkspaceViewport) => void;
  arrangeFloatingPanels: (viewport: WorkspaceViewport) => void;
  setRightWidth: (w: number) => void;
  setBottomHeight: (h: number) => void;
  applyWorkspace: (id: string) => Promise<void>;
  saveWorkspaceAs: (name: string) => Promise<void>;

  setSelection: (sel: Selection | null) => void;
  ask: (agentId: string, question: string, useSelection: boolean, sharedExcerpt?: string, focus?: AskFocus) => Promise<boolean>;
  acceptPatch: (patch: Patch, override?: string) => Promise<void>;
  rejectPatch: (agentId: string, patch: Patch) => Promise<void>;
  cycleAgentState: (agentId: string) => Promise<void>;

  loadCanon: () => Promise<void>;
  createCanonEntity: (input: { type: CanonEntityType; name: string; aliases?: string[]; summary?: string; character?: CharacterProfile; world?: WorldProfile }) => Promise<CanonEntity | null>;
  updateCanonEntity: (entityId: string, patch: Partial<Pick<CanonEntity, 'name' | 'aliases' | 'summary' | 'character' | 'world'>>) => Promise<CanonEntity | null>;
  createCanonFact: (input: Omit<CanonFact, 'id' | 'createdAt' | 'updatedAt'> & { status?: CanonStatus }) => Promise<CanonFact | null>;
  updateCanonFact: (factId: string, patch: Partial<CanonFact>) => Promise<void>;

  loadPlot: () => Promise<void>;
  createPlotNode: (input: {
    title: string; summary?: string; kind?: PlotNodeKind; section?: string; position?: { x: number; y: number };
    details?: Partial<PlotNode['details']>; documentId?: string; worldRefs?: PlotWorldRef[]; images?: StoryImage[];
  }) => Promise<PlotNode | null>;
  updatePlotNode: (nodeId: string, patch: Partial<Pick<PlotNode, 'title' | 'summary' | 'kind' | 'section' | 'position' | 'details' | 'documentId' | 'worldRefs' | 'images'>>) => Promise<PlotNode | null>;
  createPlotEdge: (input: { from: string; to: string; relation?: PlotEdgeRelation; label?: string }) => Promise<PlotEdge | null>;
  updatePlotEdge: (edgeId: string, patch: Partial<Pick<PlotEdge, 'relation' | 'label'>>) => Promise<PlotEdge | null>;

  loadScenes: () => Promise<void>;
  createSceneTheme: (input: { name: string; description?: string }) => Promise<SceneTheme | null>;
  updateSceneTheme: (themeId: string, patch: Partial<Pick<SceneTheme, 'name' | 'description' | 'question' | 'motif'>>) => Promise<SceneTheme | null>;
  createScene: (input: {
    title: string; summary?: string; section?: string; purpose?: string; status?: SceneStatus; order?: number;
    documentId?: string; assets?: Scene['assets']; beats?: Scene['beats']; dialogue?: Scene['dialogue'];
  }) => Promise<Scene | null>;
  updateScene: (sceneId: string, patch: Partial<Pick<Scene, 'title' | 'summary' | 'section' | 'purpose' | 'status' | 'order' | 'documentId' | 'assets' | 'beats' | 'dialogue'>>) => Promise<Scene | null>;

  loadReferences: () => Promise<void>;
  createReference: (input: Omit<StoryReference, 'id' | 'createdAt' | 'updatedAt'>) => Promise<StoryReference | null>;
  updateReference: (referenceId: string, patch: Partial<Omit<StoryReference, 'id' | 'createdAt' | 'updatedAt'>>) => Promise<StoryReference | null>;
  deleteReference: (referenceId: string) => Promise<boolean>;
  loadGoals: () => Promise<void>;
  loadPremise: () => Promise<void>;
  loadConstraints: () => Promise<void>;
  /** Optimistic and queued, like updatePremise. */
  updateConstraints: (next: (current: ConstraintStore) => ConstraintStore) => Promise<ConstraintStore | null>;
  /** Replace the pinned set with fresh, unticked items. */
  pinConstraints: (items: ConstraintItem[]) => Promise<ConstraintStore | null>;
  /** Canon entities for rolling; loads canon on demand and falls back to [] (craft deck) if it cannot. */
  canonForRolling: () => Promise<CanonEntity[]>;
  /** Optimistic: the pane updates at once; a failed save rolls back and reports. */
  updatePremise: (next: (current: PremiseStore) => PremiseStore) => Promise<PremiseStore | null>;
  premiseWhatIfs: (basis: string) => Promise<string[] | null>;
  updateGoals: (patch: GoalPatch | ((current: GoalStore) => GoalPatch)) => Promise<GoalStore | null>;
  loadWorldMap: () => Promise<void>;
  updateWorldMap: (patch: Partial<Omit<WorldMap, 'version'>>) => Promise<WorldMap | null>;
  loadProgress: () => Promise<void>;
  loadSources: () => Promise<void>;
  importSource: (file: File, meta?: { classification?: SourceClassification; authority?: SourceAuthority }) => Promise<StorySource | null>;
  updateSource: (sourceId: string, patch: { title?: string; classification?: SourceClassification; authority?: SourceAuthority }) => Promise<void>;
  reextractSource: (sourceId: string) => Promise<void>;
  deleteSource: (sourceId: string) => Promise<boolean>;
  searchSources: (query: string, filters?: { classifications?: SourceClassification[]; authorities?: SourceAuthority[] }) => Promise<void>;

  refreshEvents: () => Promise<void>;
  loadSettings: () => Promise<void>;
  saveSettings: (patch: Record<string, string>) => Promise<void>;
  testProvider: (providerId: string) => Promise<ProviderCheckResult>;
  installLocalModel: (modelId: string, onProgress: (progress: LocalModelProgress) => void) => Promise<LocalModelInstallResult>;
  setNotice: (n: string | null) => void;
}

const saveTimers: Record<string, ReturnType<typeof setTimeout>> = {};
const docSaveQueues = new Map<string, Promise<void>>();
let projectOpenRequest = 0;
let paneSeq = 0;
let projectSession = 0;
export const getProjectSession = () => projectSession;
type GoalPatch = Partial<Pick<GoalStore, 'sessionTarget' | 'milestones'>>;
const goalUpdateQueues = new Map<number, Promise<void>>();
const premiseQueues = new Map<number, Promise<void>>();
const constraintQueues = new Map<number, Promise<void>>();

const titleFor = (type: PaneType, s: State, bindingId?: string): string => {
  if (type === 'agent') return s.agents.find((a) => a.id === bindingId)?.name ?? 'Agent';
  if (type === 'events') return 'Activity';
  if (type === 'review') return 'Review';
  if (type === 'canon') return 'Canon';
  if (type === 'characters') return 'Cast';
  if (type === 'world') return 'World Atlas';
  if (type === 'plot') return 'Plot Through-line';
  if (type === 'scenes') return 'Scene Board';
  if (type === 'dialogue') return 'Dialogue Table';
  if (type === 'themes') return 'Theme Threads';
  if (type === 'references') return 'Reference Board';
  if (type === 'goals') return 'Writing Goals';
  if (type === 'premise') return 'Premise';
  if (type === 'constraints') return 'Constraints';
  if (type === 'threads') return 'Notes Board';
  if (type === 'progress') return 'Manuscript Progress';
  if (type === 'sources') return 'Sources';
  if (type === 'tickets') return 'Tickets';
  return s.docs[bindingId ?? '']?.title ?? s.project?.documents.find((d) => d.id === bindingId)?.title ?? 'Document';
};

/** Why the open story cannot be left yet, or null when switching is safe. */
function projectSwitchBlocked(project: ProjectManifest | null): string | null {
  return project && draftJournal.hasProjectIssues(project.id)
    ? 'Browser recovery is unavailable for some edits. Save or copy your unfinished writing before switching projects.'
    : null;
}

export const useStore = create<State>((set, get) => ({
  ready: false,
  error: null,
  notice: null,
  projects: [],
  project: null,
  agents: [],
  workspaces: [],
  activeWorkspace: null,
  docs: {},
  panes: [],
  floatingPanels: [],
  floatingEditorContents: {},
  rightWidth: 400,
  bottomHeight: 210,
  selection: null,
  runs: {},
  busy: {},
  events: [],
  canon: null,
  plot: null,
  sceneBoard: null,
  references: null,
  goals: null,
  premise: null,
  constraints: null,
  worldMap: null,
  progress: null,
  worldFocusEntityId: null,
  plotFocusNodeId: null,
  sceneFocusId: null,
  sources: null,
  sourcesLoadError: null,
  sourceHits: null,
  sourceHitsFor: null,
  sourcesBusy: false,
  settings: null,
  providers: [],

  setNotice: (notice) => set({ notice }),

  async bootstrap() {
    try {
      const [{ projects }, cfg] = await Promise.all([api.listProjects(), api.settings()]);
      set({ projects, settings: cfg.settings, providers: cfg.providers });
      let last: string | null = null;
      try { last = localStorage.getItem('muse:lastProject'); } catch { /* Loading a project must work without browser storage. */ }
      const target = projects.find((p) => p.id === last) ?? projects[0];
      if (target) await get().openProject(target.id);
      set({ ready: true });
    } catch (err: any) {
      set({ ready: true, error: err.message });
    }
  },

  async newProject(name, idea) {
    set({ error: null });
    // Refuse before creating: a story that cannot then be opened invites a second, duplicate attempt.
    const blocked = projectSwitchBlocked(get().project);
    if (blocked) {
      set({ error: blocked });
      return null;
    }
    let project: ProjectManifest;
    try {
      ({ project } = await api.createProject(name, idea || undefined));
    } catch (err: any) {
      set({ error: err.message });
      return null;
    }
    set({ projects: [project, ...get().projects] });
    await get().startNewProject(project.id, idea);
    return project.id;
  },

  async startNewProject(id, idea) {
    await get().openProject(id);
    if (idea && get().project?.id === id) get().openPane('premise', { title: 'Premise', region: 'right' });
  },

  async openProject(id) {
    const request = ++projectOpenRequest;
    try {
      const blocked = projectSwitchBlocked(get().project);
      if (blocked) {
        set({ error: blocked });
        return;
      }
      const { project, agents, workspaces } = await api.openProject(id);
      if (request !== projectOpenRequest) return;
      if (get().project && draftJournal.hasProjectIssues(get().project!.id)) {
        set({ error: 'Browser recovery failed while opening the next project. Your current writing remains open; save it before switching.' });
        return;
      }
      Object.values(saveTimers).forEach(clearTimeout);
      Object.keys(saveTimers).forEach((key) => delete saveTimers[key]);
      projectSession += 1;
      try { localStorage.setItem('muse:lastProject', id); } catch { /* Recovery reports unavailable browser storage when writing. */ }
      set({ project, agents, workspaces, docs: {}, panes: [], floatingPanels: [], floatingEditorContents: {}, runs: {}, events: [], canon: null, plot: null, sceneBoard: null, references: null, goals: null, premise: null, constraints: null, progress: null,  worldMap: null,
  worldFocusEntityId: null,
  plotFocusNodeId: null,
  sceneFocusId: null,
  sources: null,
  sourcesLoadError: null,
  sourceHits: null,
  sourceHitsFor: null,
  sourcesBusy: false, selection: null, error: null });
      const drafting = workspaces.find((w) => w.id === 'drafting') ?? workspaces[0];
      if (drafting) await get().applyWorkspace(drafting.id);
      else {
        const first = project.documents[0];
        if (first) get().openPane('editor', { bindingId: first.id });
      }
      await get().refreshEvents();
    } catch (err: any) {
      if (request === projectOpenRequest) set({ error: err.message });
    }
  },

  async uploadStoryImage(file) {
    const session = projectSession;
    const project = get().project;
    if (!project) throw new Error('Open a project before uploading images');
    const { image } = await api.uploadImage(project.id, file);
    if (get().project !== project || projectSession !== session) throw new Error('Project changed before image upload completed');
    return image;
  },

  async loadDoc(docId) {
    const { project, docs } = get();
    if (!project || docs[docId]) return;
    const session = projectSession;
    const { meta, content } = await api.readDoc(project.id, docId);
    // Opening a saved desk can mount and request the same document together.
    // A later read must not overwrite the first loaded/edited draft or cross stories.
    if (get().project !== project || projectSession !== session || get().docs[docId]) return;
    const scope = documentDraftScope(project.id, docId);
    const entry = draftJournal.read<string>(scope);
    const recovery = entry && typeof entry.value === 'string' && typeof entry.base === 'string' && entry.value !== content ? entry : undefined;
    if (entry?.value === content) draftJournal.clear(scope, entry.revision);
    set({ docs: { ...get().docs, [docId]: { content, baseContent: content, dirty: false, title: meta.title, recovery } } });
  },

  /** Autosave. The draft is sovereign: we never block typing on the network. */
  editDoc(docId, content, history) {
    const project = get().project;
    const cur = get().docs[docId];
    if (!project || !cur || cur.recovery || useEditHistory.getState().restoring || cur.content === content) return;
    const session = projectSession;
    const scope = documentDraftScope(project.id, docId);
    const entry = draftJournal.write(scope, cur.baseContent ?? cur.content, content);
    set({ docs: { ...get().docs, [docId]: { ...cur, content, dirty: true, journalRevision: entry.revision, history: history ?? rememberValue(cur.history ?? emptyValueHistory(), cur.content, Date.now(), Math.abs(content.length - cur.content.length) > 1) } } });
    const key = draftKey(scope);
    clearTimeout(saveTimers[key]);
    saveTimers[key] = setTimeout(() => {
      delete saveTimers[key];
      if (get().project === project && projectSession === session) void get().flushDoc(docId);
    }, 900);
  },

  travelDoc(docId, direction) {
    const doc = get().docs[docId];
    if (!doc || doc.recovery || doc.applyingPatch) return;
    const next = travelValue<string>(doc.history ?? emptyValueHistory(), doc.content, direction);
    if (next) { get().editDoc(docId, next.value, next.history); set({ selection: null }); }
  },

  async restoreSavedEdit(direction) {
    const state = get(); const project = state.project;
    if (!project || useEditHistory.getState().restoring || useEditHistory.getState().pending) return;
    if (state.floatingPanels.length || Object.values(state.docs).some((doc) => doc.recovery || doc.applyingPatch) || draftJournal.hasProjectIssues(project.id)) {
      set({ error: 'Save or cancel open card forms and resolve recovered drafts before undoing saved changes.' }); return;
    }
    // Discard reads started before restoration so they cannot paint stale cards
    // over the restored project after the fresh reads finish.
    const session = ++projectSession;
    const current = () => get().project === project && projectSession === session;
    useEditHistory.setState({ restoring: true });
    try {
      for (const id of Object.keys(state.docs)) await get().flushDoc(id);
      if (!current()) return;
      if (Object.values(get().docs).some((doc) => doc.dirty)) throw new Error('Save your writing before undoing saved changes.');
      const { history } = await api.history(project.id); updateHistory(project.id, history);
      const entry = history[direction]; if (!entry || !current()) return;
      const result = await api.restoreEdit(project.id, direction, entry.id);
      updateHistory(project.id, result.history);
      if (!current()) return;
      const [opened, canon, plot, scenes, references, goals, world, sources] = await Promise.all([
        api.openProject(project.id), api.canon(project.id), api.plot(project.id), api.scenes(project.id), api.references(project.id), api.goals(project.id), api.worldMap(project.id), api.sources(project.id),
      ]);
      const docs = { ...get().docs };
      for (const id of Object.keys(docs)) {
        const meta = opened.project.documents.find((doc) => doc.id === id);
        if (!meta) { delete docs[id]; continue; }
        if (result.files.includes(meta.path)) {
          const saved = await api.readDoc(project.id, id);
          docs[id] = { title: saved.meta.title, content: saved.content, baseContent: saved.content, dirty: false };
        }
      }
      if (!current()) return;
      set({ docs, project: result.files.includes('project.json') ? opened.project : project, agents: opened.agents, workspaces: opened.workspaces,
        canon: canon.canon, plot: plot.plot, sceneBoard: scenes.board, references: references.references, goals: goals.goals, worldMap: world.worldMap, sources: sources.sources, selection: null,
        panes: get().panes.filter((pane) => pane.binding?.type !== 'document' || opened.project.documents.some((doc) => doc.id === pane.binding?.id)),
        notice: `${direction === 'undo' ? 'Undid' : 'Redid'}: ${result.label}.`, error: null });
      // Notes live in their own store; it imports this one, so it is loaded lazily here.
      if (result.files.includes('threads/threads.json')) await import('./threads').then((m) => m.useThreads.getState().refresh());
      if (result.files.includes('constraints/constraints.json')) {
        const { constraints } = await api.constraints(project.id);
        if (current()) set({ constraints });
      }
      if (result.files.includes('premise/premise.json')) {
        const { premise } = await api.premise(project.id);
        if (current()) set({ premise });
      }
      if (result.files.includes('threads/threads.json')) {
        // Loaded lazily: threads.ts imports this store, so a static import here would be circular.
        const { useThreads } = await import('./threads');
        await useThreads.getState().refresh();
      }
      await get().refreshEvents();
    } catch (error: any) { if (current()) set({ error: error.message }); }
    finally { useEditHistory.setState({ restoring: false }); }
  },

  async flushDoc(docId) {
    const { project, docs } = get();
    const doc = docs[docId];
    if (!project || !doc || !doc.dirty || doc.recovery || doc.applyingPatch) return;
    const session = projectSession;
    const scope = documentDraftScope(project.id, docId);
    const key = draftKey(scope);
    clearTimeout(saveTimers[key]);
    delete saveTimers[key];
    const save = async () => {
      // A queued save may outlive the desk that requested it. Its journal remains recoverable.
      if (get().project !== project || projectSession !== session) return;
      try {
        const { savedAt } = await api.writeDoc(project.id, docId, doc.content);
        if (get().project !== project || projectSession !== session) {
          if (doc.journalRevision) draftJournal.clear(scope, doc.journalRevision);
          return;
        }
        const latest = get().docs[docId];
        if (!latest) return;
        const unchanged = latest.journalRevision === doc.journalRevision && latest.content === doc.content;
        if (unchanged && doc.journalRevision) draftJournal.clear(scope, doc.journalRevision);
        else if (latest.journalRevision) draftJournal.rebase(scope, latest.journalRevision, doc.content);
        set({ docs: { ...get().docs, [docId]: { ...latest, baseContent: doc.content, dirty: !unchanged, savedAt } } });
      } catch (err: any) {
        if (get().project === project && projectSession === session) set({ error: `Could not save: ${err.message}` });
      }
    };
    const previous = docSaveQueues.get(key);
    const queued = previous ? previous.then(save) : save();
    docSaveQueues.set(key, queued);
    await queued;
    if (docSaveQueues.get(key) === queued) docSaveQueues.delete(key);
  },

  resolveDocRecovery(docId, choice) {
    const { project, docs } = get();
    const doc = docs[docId];
    if (!project || !doc?.recovery) return;
    const recovery = doc.recovery;
    if (choice === 'discard') {
      draftJournal.clear(documentDraftScope(project.id, docId), recovery.revision);
      set({ docs: { ...docs, [docId]: { ...doc, recovery: undefined } } });
      return;
    }
    set({ docs: { ...docs, [docId]: { ...doc, recovery: undefined } } });
    get().editDoc(docId, recovery.value);
  },

  openPane(type, opts = {}) {
    const s = get();
    const bindingId = opts.bindingId;
    const existing = s.panes.find((p) => p.type === type && p.binding?.id === bindingId);
    if (existing) {
      set({ panes: s.panes.map((p) => (p.id === existing.id ? { ...p, sessionOnly: false, sizeMode: opts.focus ? 'maximized' : 'normal' } : opts.focus && p.sizeMode === 'maximized' ? { ...p, sizeMode: 'normal' } : p)) });
      return;
    }
    const region: Region = opts.region ?? (type === 'agent' || type === 'canon' ? 'right' : type === 'editor' || type === 'characters' || type === 'world' || type === 'plot' || type === 'scenes' || type === 'dialogue' || type === 'themes' || type === 'references' || type === 'goals' || type === 'progress' || type === 'sources' || type === 'premise' || type === 'constraints' || type === 'threads' || type === 'tickets' ? 'main' : 'bottom');
    const pane: Pane = {
      id: `pane-${++paneSeq}-${type}-${bindingId ?? ''}`,
      type,
      title: opts.title ?? titleFor(type, s, bindingId),
      region,
      binding: bindingId ? { type: type === 'agent' ? 'agent' : 'document', id: bindingId } : undefined,
      sizeMode: opts.focus ? 'maximized' : 'normal',
    };
    set({
      panes: [
        ...s.panes.map((item) => (opts.focus && item.sizeMode === 'maximized' ? { ...item, sizeMode: 'normal' as const } : item)),
        pane,
      ],
    });
    if (pane.binding?.type === 'document') void get().loadDoc(pane.binding.id);
    if (s.project) void api.emit(s.project.id, 'workspace.pane.opened', { type, binding: bindingId });
  },

  closePane(paneId) {
    const s = get();
    const pane = s.panes.find((p) => p.id === paneId);
    set({ panes: s.panes.filter((p) => p.id !== paneId) });
    if (s.project && pane) void api.emit(s.project.id, 'workspace.pane.closed', { type: pane.type });
  },

  setPaneSize(paneId, mode) {
    set({
      panes: get().panes.map((p) =>
        p.id === paneId ? { ...p, sizeMode: mode } : p.sizeMode === 'maximized' && mode === 'maximized' ? { ...p, sizeMode: 'normal' } : p,
      ),
    });
  },

  resizePane(paneId, width, height) {
    set({
      panes: get().panes.map((p) =>
        p.id === paneId ? p.floating
          ? { ...p, floating: { ...p.floating, width: Math.max(320, width), height: Math.max(200, height) } }
          : { ...p, size: { width: Math.max(320, width), height: Math.max(200, height) } } : p,
      ),
    });
  },

  floatPane(paneId, bounds) {
    const layer = Math.max(0, ...get().panes.map((pane) => pane.floating?.layer ?? 0));
    set({ panes: get().panes.map((pane) => pane.id === paneId
      ? { ...pane, sizeMode: 'normal', floating: { ...bounds, layer: pane.floating?.layer ?? layer + 1 } }
      : pane) });
  },

  dockPane(paneId, target) {
    set({ panes: applyDock(get().panes, paneId, target) });
  },

  returnPaneToLayout(paneId) {
    set({ panes: get().panes.map((pane) => pane.id === paneId ? { ...pane, floating: undefined, sizeMode: 'normal' } : pane) });
  },

  raisePane(paneId) {
    const panes = get().panes;
    const pane = panes.find((item) => item.id === paneId);
    const layer = Math.max(0, ...panes.map((item) => item.floating?.layer ?? 0));
    if (!pane?.floating || pane.floating.layer === layer) return;
    set({ panes: panes.map((item) => item.id === paneId ? { ...item, floating: { ...pane.floating!, layer: layer + 1 } } : item) });
  },

  tileDocuments() {
    set({ panes: get().panes.map((pane) => pane.binding?.type === 'document'
      ? { ...pane, sizeMode: 'normal', floating: undefined }
      : pane.sizeMode === 'maximized' ? { ...pane, sizeMode: 'normal' } : pane) });
  },

  restoreDeskPanes(layout) {
    const s = get();
    const valid = layout.filter((pane) => !pane.binding || (pane.binding.type === 'document'
      ? s.project?.documents.some((doc) => doc.id === pane.binding!.id)
      : s.agents.some((agent) => agent.id === pane.binding!.id)));
    const panes = reconcileDeskPanes(s.panes, valid, () => `pane-${++paneSeq}-desk`);
    set({ panes });
    for (const pane of panes) if (pane.binding?.type === 'document') void get().loadDoc(pane.binding.id);
  },

  openFloatingPanel(cfg) {
    const s = get();
    const existing = s.floatingPanels.find((p) => p.id === cfg.id);
    if (existing) {
      set({
        floatingPanels: [
          ...s.floatingPanels.filter((p) => p.id !== cfg.id),
          { ...existing, docked: false },
        ],
      });
      return;
    }
    const width = cfg.width ?? 560;
    const height = cfg.height ?? 640;
    const openIndex = s.floatingPanels.length;
    const cascade = (openIndex % 6) * 28;
    const usedSlots = new Set(s.floatingPanels.map((p) => p.slot).filter((n): n is number => n !== null));
    let slot: number | null = null;
    for (let n = 1; n <= 9; n++) {
      if (!usedSlots.has(n)) { slot = n; break; }
    }
    const panel: FloatingPanel = {
      id: cfg.id,
      paneType: cfg.paneType,
      title: cfg.title,
      x: 160 + cascade,
      y: 90 + cascade,
      width,
      height,
      docked: false,
      slot,
    };
    set({ floatingPanels: [...s.floatingPanels, panel] });
  },

  closeFloatingPanel(id) {
    const contents = { ...get().floatingEditorContents };
    delete contents[id];
    set({ floatingPanels: get().floatingPanels.filter((p) => p.id !== id), floatingEditorContents: contents });
  },

  dockFloatingPanel(id) {
    set({ floatingPanels: get().floatingPanels.map((p) => (p.id === id ? { ...p, docked: true } : p)) });
  },

  undockFloatingPanel(id) {
    const s = get();
    const panel = s.floatingPanels.find((p) => p.id === id);
    if (!panel) return;
    set({
      floatingPanels: [
        ...s.floatingPanels.filter((p) => p.id !== id),
        { ...panel, docked: false },
      ],
    });
  },

  moveFloatingPanel(id, x, y) {
    set({ floatingPanels: get().floatingPanels.map((p) => (p.id === id ? { ...p, x, y, placement: undefined } : p)) });
  },

  resizeFloatingPanel(id, bounds) {
    set({ floatingPanels: get().floatingPanels.map(panel => panel.id === id ? { ...panel, ...bounds, placement: undefined } : panel) });
  },

  focusFloatingPanel(id) {
    const s = get();
    if (s.floatingPanels.at(-1)?.id === id) return;
    const panel = s.floatingPanels.find((p) => p.id === id);
    if (!panel) return;
    set({
      floatingPanels: [
        ...s.floatingPanels.filter((p) => p.id !== id),
        panel,
      ],
    });
  },

  placeFloatingPanel(id, placement, viewport) {
    const s = get();
    const panel = s.floatingPanels.find((p) => p.id === id);
    if (!panel) return;
    set({
      floatingPanels: [
        ...s.floatingPanels.filter((p) => p.id !== id),
        { ...panel, ...placementBounds(placement, viewport), placement },
      ],
    });
  },

  arrangeFloatingPanels(viewport) {
    const panels = get().floatingPanels;
    const docked = panels.filter((p) => p.docked);
    const undocked = panels.filter((p) => !p.docked);
    const columns = sideBySideBounds(undocked.length, viewport);
    set({
      floatingPanels: [
        ...docked,
        ...undocked.map((p, i) => ({ ...p, ...columns[i], placement: 'side-by-side' as const })),
      ],
    });
  },

  setRightWidth: (w) => set({ rightWidth: Math.max(0, Math.min(900, w)) }),
  setBottomHeight: (h) => set({ bottomHeight: Math.max(0, Math.min(700, h)) }),

  async applyWorkspace(id) {
    const s = get();
    const ws = s.workspaces.find((w) => w.id === id);
    if (!ws || !s.project) return;
    const panes: Pane[] = ws.panes
      .filter((p) => {
        if (p.binding?.type === 'document') return s.project!.documents.some((d) => d.id === p.binding!.id);
        if (p.binding?.type === 'agent') return s.agents.some((a) => a.id === p.binding!.id);
        return true;
      })
      .map((p, i) => ({
        id: `pane-${++paneSeq}-${p.type}-${i}`,
        type: p.type,
        title: titleFor(p.type, s, p.binding?.id),
        region: p.region,
        binding: p.binding,
        sizeMode: 'normal' as const,
      }));
    set({ panes, activeWorkspace: id });
    await Promise.all(
      panes.filter((p) => p.binding?.type === 'document').map((p) => get().loadDoc(p.binding!.id)),
    );
    // Titles resolve only after documents load.
    set({ panes: get().panes.map((p) => ({ ...p, title: titleFor(p.type, get(), p.binding?.id) })) });
  },

  async saveWorkspaceAs(name) {
    const s = get();
    if (!s.project) return;
    const ws: WorkspaceDef = {
      id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      panes: s.panes.filter(p => !p.sessionOnly).map((p) => ({ id: p.id, type: p.type, region: p.region, binding: p.binding })),
    };
    const { workspace } = await api.saveWorkspace(s.project.id, ws);
    const others = s.workspaces.filter((w) => w.id !== workspace.id);
    set({ workspaces: [...others, workspace], activeWorkspace: workspace.id, notice: `Workspace “${name}” saved.` });
    await get().refreshEvents();
  },

  setSelection(selection) {
    set({ selection });
  },

  async ask(agentId, question, useSelection, sharedExcerpt, focus) {
    const s = get();
    if (!s.project || s.busy[agentId]) return false;
    const session = projectSession;
    const current = () => get().project?.id === s.project?.id && projectSession === session;
    const editorPane = s.panes.find((p) => p.type === 'editor' || p.type === 'notes');
    const documentId = (useSelection ? s.selection?.documentId : undefined) ?? editorPane?.binding?.id ?? s.project.documents[0]?.id;
    set({ busy: { ...s.busy, [agentId]: true }, error: null });
    try {
      if (s.agents.find((a) => a.id === agentId)?.access && useSelection && s.selection) {
        await get().flushDoc(s.selection.documentId);
        if (!current()) return false;
        const doc = get().docs[s.selection.documentId];
        if (doc?.dirty || doc?.recovery) throw new Error('Save the selected document and resolve recovered drafts before asking.');
      }
      const { run } = await api.ask(s.project.id, {
        agentId,
        documentId,
        selection: useSelection ? s.selection : null,
        question,
        sharedExcerpt,
        ...(focus ? { focus: focus.focus, history: focus.history } : {}),
      });
      if (!current()) return false;
      set({ runs: { ...get().runs, [agentId]: [...(get().runs[agentId] ?? []), focus ? { ...run, focusKey: focus.key } : run] } });
      return !run.error;
    } catch (err: any) {
      if (current()) set({ error: err.message });
      return false;
    } finally {
      if (current()) { set({ busy: { ...get().busy, [agentId]: false } }); await get().refreshEvents(); }
    }
  },

  async acceptPatch(patch, override) {
    const s = get();
    if (!s.project) return;
    const session = projectSession;
    const current = () => get().project === s.project && projectSession === session;
    const applied = override !== undefined ? { ...patch, afterText: override } : patch;
    try {
      if (!get().docs[patch.documentId]) await get().loadDoc(patch.documentId);
      if (!current()) return;
      await get().flushDoc(patch.documentId);
      if (!current()) return;
      const before = get().docs[patch.documentId];
      if (!before || before.dirty || before.recovery || before.applyingPatch) {
        set({ error: 'Save your writing and resolve recovered drafts before applying a patch.' });
        return;
      }
      set({ docs: { ...get().docs, [patch.documentId]: { ...before, applyingPatch: true } } });
      const { content } = await api.applyPatch(s.project.id, patch.documentId, applied);
      if (!current()) return;
      const cur = get().docs[patch.documentId];
      if (!cur) return;
      const scope = documentDraftScope(s.project.id, patch.documentId);
      clearTimeout(saveTimers[draftKey(scope)]);
      delete saveTimers[draftKey(scope)];
      const changed = cur.content !== before.content || cur.journalRevision !== before.journalRevision;
      const recovery = changed ? draftJournal.write(scope, before.content, cur.content) : undefined;
      if (!changed && cur.journalRevision) draftJournal.clear(scope, cur.journalRevision);
      set({
        docs: { ...get().docs, [patch.documentId]: { ...cur, content, baseContent: content, dirty: false, applyingPatch: false, recovery, journalRevision: undefined, history: rememberValue(cur.history ?? emptyValueHistory(), before.content, Date.now(), true) } },
        runs: markPatch(get().runs, patch.id, 'accepted'),
        notice: changed ? 'Patch applied. Review the keystrokes made during acceptance in draft recovery.' : 'Patch applied.',
      });
    } catch (err: any) {
      if (!current()) return;
      const cur = get().docs[patch.documentId];
      if (cur) set({ docs: { ...get().docs, [patch.documentId]: { ...cur, applyingPatch: false } } });
      set({ runs: markPatch(get().runs, patch.id, 'stale'), error: err.message });
      if (cur?.dirty) void get().flushDoc(patch.documentId);
    }
    if (current()) await get().refreshEvents();
  },

  async rejectPatch(_agentId, patch) {
    const s = get();
    if (!s.project) return;
    await api.rejectPatch(s.project.id, patch.id);
    set({ runs: markPatch(get().runs, patch.id, 'rejected') });
    await get().refreshEvents();
  },

  async cycleAgentState(agentId) {
    const s = get();
    if (!s.project) return;
    const agent = s.agents.find((a) => a.id === agentId);
    if (!agent) return;
    const order = ['idle', 'live', 'frozen'] as const;
    const next = order[(order.indexOf(agent.state.mode as any) + 1) % order.length];
    const { agent: updated } = await api.setAgentState(s.project.id, agentId, next);
    set({ agents: s.agents.map((a) => (a.id === agentId ? { ...a, state: updated.state } : a)) });
    await get().refreshEvents();
  },

  async loadCanon() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { canon } = await api.canon(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ canon });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load canon: ${err.message}` });
    }
  },

  async createCanonEntity(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { entity } = await api.createCanonEntity(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const canon = get().canon ?? { version: 1, entities: [], facts: [] };
      set({ canon: { ...canon, entities: [...canon.entities, entity] }, notice: `${entity.name} added to canon.` });
      await get().refreshEvents();
      return entity;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updateCanonEntity(entityId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    if (recordWriteBlocked(s.project.id, 'canon', entityId)) { set({ notice: 'Wait for the reviewed field change to finish, then try again.' }); return null; }
    try {
      const { entity } = await api.updateCanonEntity(s.project.id, entityId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const canon = get().canon;
      if (canon) set({ canon: { ...canon, entities: canon.entities.map((item) => (item.id === entityId ? entity : item)) }, notice: `${entity.name} updated.` });
      await get().refreshEvents();
      return entity;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async createCanonFact(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { fact } = await api.createCanonFact(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const canon = get().canon ?? { version: 1, entities: [], facts: [] };
      set({ canon: { ...canon, facts: [...canon.facts, fact] }, notice: 'Fact captured as proposed.' });
      await get().refreshEvents();
      return fact;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updateCanonFact(factId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { fact } = await api.updateCanonFact(s.project.id, factId, patch);
      if (get().project !== s.project || projectSession !== session) return;
      const canon = get().canon;
      if (canon) set({ canon: { ...canon, facts: canon.facts.map((item) => (item.id === factId ? fact : item)) }, notice: `Fact marked ${fact.status}.` });
      await get().refreshEvents();
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: err.message });
    }
  },

  async loadPlot() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { plot } = await api.plot(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ plot });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load plot: ${err.message}` });
    }
  },

  async createPlotNode(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { node } = await api.createPlotNode(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const plot = get().plot ?? { version: 1, nodes: [], edges: [] };
      set({ plot: { ...plot, nodes: [...plot.nodes, node] }, plotFocusNodeId: node.id, notice: `${node.title} added to through-line.` });
      await get().refreshEvents();
      return node;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updatePlotNode(nodeId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    if (recordWriteBlocked(s.project.id, 'plot', nodeId)) { set({ notice: 'Wait for the reviewed field change to finish, then try again.' }); return null; }
    try {
      const { node } = await api.updatePlotNode(s.project.id, nodeId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const plot = get().plot;
      if (plot) set({ plot: { ...plot, nodes: plot.nodes.map((item) => (item.id === nodeId ? node : item)) }, notice: `${node.title} updated.` });
      await get().refreshEvents();
      return node;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async createPlotEdge(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { edge } = await api.createPlotEdge(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const plot = get().plot ?? { version: 1, nodes: [], edges: [] };
      set({ plot: { ...plot, edges: [...plot.edges, edge] }, notice: `${edge.relation} connection added.` });
      await get().refreshEvents();
      return edge;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updatePlotEdge(edgeId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { edge } = await api.updatePlotEdge(s.project.id, edgeId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const plot = get().plot;
      if (plot) set({ plot: { ...plot, edges: plot.edges.map((item) => (item.id === edgeId ? edge : item)) }, notice: 'Story thread updated.' });
      await get().refreshEvents();
      return edge;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async loadScenes() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { board } = await api.scenes(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ sceneBoard: board });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load scenes: ${err.message}` });
    }
  },

  async createSceneTheme(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { theme } = await api.createSceneTheme(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const board = get().sceneBoard ?? { version: 1, themes: [], scenes: [] };
      set({ sceneBoard: { ...board, themes: [...board.themes, theme] }, notice: `${theme.name} added to scene themes.` });
      await get().refreshEvents();
      return theme;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updateSceneTheme(themeId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { theme } = await api.updateSceneTheme(s.project.id, themeId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const board = get().sceneBoard;
      if (board) set({ sceneBoard: { ...board, themes: board.themes.map((item) => (item.id === themeId ? theme : item)) }, notice: `${theme.name} updated.` });
      await get().refreshEvents();
      return theme;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async createScene(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { scene } = await api.createScene(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const board = get().sceneBoard ?? { version: 1, themes: [], scenes: [] };
      set({ sceneBoard: { ...board, scenes: [...board.scenes, scene].sort((a, b) => a.order - b.order) }, sceneFocusId: scene.id, notice: `${scene.title} added to board.` });
      await get().refreshEvents();
      return scene;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updateScene(sceneId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    if (recordWriteBlocked(s.project.id, 'scenes', sceneId)) { set({ notice: 'Wait for the reviewed field change to finish, then try again.' }); return null; }
    try {
      const { scene } = await api.updateScene(s.project.id, sceneId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const board = get().sceneBoard;
      if (board) set({ sceneBoard: { ...board, scenes: board.scenes.map((item) => (item.id === sceneId ? scene : item)).sort((a, b) => a.order - b.order) }, notice: `${scene.title} updated.` });
      await get().refreshEvents();
      return scene;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async loadReferences() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { references } = await api.references(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ references });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load references: ${err.message}` });
    }
  },

  async createReference(input) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { reference } = await api.createReference(s.project.id, input);
      if (get().project !== s.project || projectSession !== session) return null;
      const references = get().references ?? { version: 1, items: [] };
      set({ references: { ...references, items: [...references.items, reference] }, notice: `${reference.title} pinned to references.`, error: null });
      await get().refreshEvents();
      return reference;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async updateReference(referenceId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { reference } = await api.updateReference(s.project.id, referenceId, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      const references = get().references;
      if (references) set({ references: { ...references, items: references.items.map((item) => (item.id === referenceId ? reference : item)) }, notice: `${reference.title} updated.`, error: null });
      await get().refreshEvents();
      return reference;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async deleteReference(referenceId) {
    const session = projectSession;
    const s = get();
    if (!s.project) return false;
    try {
      const { reference } = await api.deleteReference(s.project.id, referenceId);
      if (get().project !== s.project || projectSession !== session) return false;
      const references = get().references;
      if (references) set({ references: { ...references, items: references.items.filter((item) => item.id !== referenceId) }, notice: `${reference.title} removed from references.`, error: null });
      await get().refreshEvents();
      return true;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return false;
      set({ error: err.message });
      return false;
    }
  },

  async loadConstraints() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { constraints } = await api.constraints(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ constraints });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load constraints: ${err.message}` });
    }
  },

  async updateConstraints(next) {
    const session = projectSession;
    const project = get().project;
    if (!project) return null;
    const prior = constraintQueues.get(session) ?? Promise.resolve();
    let result: ConstraintStore | null = null;
    const operation = prior.catch(() => undefined).then(async () => {
      const current = get().constraints;
      if (!current || get().project !== project || projectSession !== session) return;
      const optimistic = next(current);
      if (optimistic === current) { result = current; return; }
      set({ constraints: optimistic });
      try {
        const { constraints } = await api.updateConstraints(project.id, optimistic);
        if (get().project !== project || projectSession !== session) return;
        if (get().constraints === optimistic) set({ constraints });
        result = constraints;
        await get().refreshEvents();
      } catch (err: any) {
        if (get().project !== project || projectSession !== session) return;
        if (get().constraints === optimistic) set({ constraints: current });
        set({ error: `Constraints not saved: ${err.message}` });
      }
    });
    constraintQueues.set(session, operation);
    await operation;
    if (constraintQueues.get(session) === operation) constraintQueues.delete(session);
    return result;
  },

  async pinConstraints(items) {
    if (!get().constraints) await get().loadConstraints();
    return get().updateConstraints(() => ({
      version: 1,
      pinned: { id: crypto.randomUUID(), pinnedAt: new Date().toISOString(), items: items.map((item) => ({ ...item, done: false })) },
    }));
  },

  async canonForRolling() {
    if (!get().canon) await get().loadCanon();
    const canon = get().canon;
    if (!canon) set({ notice: 'Story cards unavailable — rolling from the craft deck.', error: null });
    return canon?.entities ?? [];
  },

  async loadPremise() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { premise } = await api.premise(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ premise });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load premise: ${err.message}` });
    }
  },

  async updatePremise(next) {
    const session = projectSession;
    const project = get().project;
    if (!project) return null;
    const prior = premiseQueues.get(session) ?? Promise.resolve();
    let result: PremiseStore | null = null;
    const operation = prior.catch(() => undefined).then(async () => {
      const current = get().premise;
      if (!current || get().project !== project || projectSession !== session) return;
      const optimistic = next(current);
      if (optimistic === current) { result = current; return; }
      set({ premise: optimistic });
      try {
        const { premise } = await api.updatePremise(project.id, optimistic);
        if (get().project !== project || projectSession !== session) return;
        // Keep any newer optimistic state queued behind this save.
        if (get().premise === optimistic) set({ premise });
        result = premise;
        await get().refreshEvents();
      } catch (err: any) {
        if (get().project !== project || projectSession !== session) return;
        if (get().premise === optimistic) set({ premise: current });
        set({ error: `Premise not saved: ${err.message}` });
      }
    });
    premiseQueues.set(session, operation);
    await operation;
    if (premiseQueues.get(session) === operation) premiseQueues.delete(session);
    return result;
  },

  async premiseWhatIfs(basis) {
    const session = projectSession;
    const project = get().project;
    if (!project) return null;
    try {
      const { whatIfs } = await api.premiseWhatIfs(project.id, basis);
      if (get().project !== project || projectSession !== session) return null;
      await get().refreshEvents();
      return whatIfs;
    } catch (err: any) {
      if (get().project === project && projectSession === session) set({ error: err.message });
      return null;
    }
  },

  async loadGoals() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { goals } = await api.goals(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ goals });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load goals: ${err.message}` });
    }
  },

  async updateGoals(patch) {
    const session = projectSession;
    const project = get().project;
    if (!project) return null;
    const prior = goalUpdateQueues.get(session) ?? Promise.resolve();
    let result: GoalStore | null = null;
    const operation = prior.catch(() => undefined).then(async () => {
      if (get().project !== project || projectSession !== session) return;
      try {
        const current = get().goals;
        if (!current) return;
        const evaluated = typeof patch === 'function' ? patch(current) : patch;
        const { goals } = await api.updateGoals(project.id, evaluated);
        if (get().project !== project || projectSession !== session) return;
        set({ goals, notice: 'Writing goals updated.' });
        result = goals;
        await get().refreshEvents();
      } catch (err: any) {
        if (get().project === project && projectSession === session) set({ error: err.message });
      }
    });
    goalUpdateQueues.set(session, operation);
    await operation;
    if (goalUpdateQueues.get(session) === operation) goalUpdateQueues.delete(session);
    return result;
  },

  async loadWorldMap() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { worldMap } = await api.worldMap(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ worldMap });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load world map: ${err.message}` });
    }
  },

  async updateWorldMap(patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    try {
      const { worldMap } = await api.updateWorldMap(s.project.id, patch);
      if (get().project !== s.project || projectSession !== session) return null;
      set({ worldMap });
      await get().refreshEvents();
      return worldMap;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message });
      return null;
    }
  },

  async loadProgress() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { progress } = await api.progress(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ progress });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Could not load progress: ${err.message}` });
    }
  },

  async loadSources() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { sources } = await api.sources(s.project.id);
      if (get().project !== s.project || projectSession !== session) return;
      set({ sources, sourcesLoadError: null });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({
        error: `Could not load sources: ${err.message}`,
        sourcesLoadError: { code: err.code, message: err.message },
      });
    }
  },

  async importSource(file, meta = {}) {
    const session = projectSession;
    const s = get();
    if (!s.project) return null;
    if (sourceFileTooLarge(file)) { set({ error: `“${file.name}”: ${SOURCE_TOO_LARGE_MESSAGE}` }); return null; }
    set({ sourcesBusy: true });
    try {
      const { source, duplicate } = await api.importSource(s.project.id, file, meta);
      if (get().project !== s.project || projectSession !== session) return null;
      const sources = get().sources;
      set({
        sources: sources?.some((item) => item.id === source.id)
          ? sources.map((item) => (item.id === source.id ? source : item))
          : [...(sources ?? []), source],
        sourcesBusy: false,
        notice: duplicate ? `Already in Sources: “${source.title}” was added earlier and was not duplicated.` : null,
      });
      await get().refreshEvents();
      return source;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return null;
      set({ error: err.message, sourcesBusy: false });
      return null;
    }
  },

  async updateSource(sourceId, patch) {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { source } = await api.updateSource(s.project.id, sourceId, patch);
      if (get().project !== s.project || projectSession !== session) return;
      set({ sources: (get().sources ?? []).map((item) => (item.id === sourceId ? source : item)) });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: err.message });
    }
  },

  async reextractSource(sourceId) {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    set({ sourcesBusy: true });
    try {
      const { source } = await api.reextractSource(s.project.id, sourceId);
      if (get().project !== s.project || projectSession !== session) return;
      set({
        sources: (get().sources ?? []).map((item) => (item.id === sourceId ? source : item)),
        sourcesBusy: false,
        notice: source.extractionStatus === 'ready' ? `Source “${source.title}” is indexed.` : null,
      });
      await get().refreshEvents();
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: err.message, sourcesBusy: false });
    }
  },

  async deleteSource(sourceId) {
    const session = projectSession;
    const s = get();
    if (!s.project) return false;
    try {
      await api.deleteSource(s.project.id, sourceId);
      if (get().project !== s.project || projectSession !== session) return false;
      set({ sources: (get().sources ?? []).filter((item) => item.id !== sourceId) });
      await get().refreshEvents();
      return true;
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return false;
      set({ error: err.message });
      return false;
    }
  },

  async searchSources(query, filters = {}) {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    const trimmed = query.trim();
    if (!trimmed) {
      set({ sourceHits: null, sourceHitsFor: null });
      return;
    }
    set({ sourcesBusy: true });
    try {
      const { hits } = await api.searchSources(s.project.id, { query: trimmed, ...filters });
      if (get().project !== s.project || projectSession !== session) return;
      set({ sourceHits: hits, sourceHitsFor: trimmed, sourcesBusy: false });
    } catch (err: any) {
      if (get().project !== s.project || projectSession !== session) return;
      set({ error: `Search failed: ${err.message}`, sourcesBusy: false });
    }
  },

  async refreshEvents() {
    const session = projectSession;
    const s = get();
    if (!s.project) return;
    try {
      const { events } = await api.events(s.project.id, 120);
      if (get().project !== s.project || projectSession !== session) return;
      set({ events });
    } catch {
      /* the log is a nicety, never a blocker */
    }
  },

  async loadSettings() {
    const cfg = await api.settings();
    set({ settings: cfg.settings, providers: cfg.providers });
  },

  async saveSettings(patch) {
    const cfg = await api.saveSettings(patch);
    set({ settings: cfg.settings, providers: cfg.providers, notice: 'Settings saved.' });
  },

  async testProvider(providerId) {
    try {
      const { result } = await api.testProvider(providerId);
      if (result.ok) set({ notice: `${result.provider} connected in ${result.ms} ms.`, error: null });
      else set({ error: result.error });
      return result;
    } catch (err: any) {
      const error = String(err?.message ?? err);
      set({ error });
      return { ok: false, provider: providerId, error };
    }
  },

  async installLocalModel(modelId, onProgress) {
    try {
      const result = await api.installLocalModel(modelId, onProgress);
      await get().loadSettings();
      set({ notice: `${result.model} is ready. Default agents now use local Ollama.`, error: null });
      return result;
    } catch (err: any) {
      const error = String(err?.message ?? err);
      set({ error });
      throw new Error(error);
    }
  },
}));

function markPatch(runs: Record<string, AgentRun[]>, patchId: string, status: Patch['status']) {
  const next: Record<string, AgentRun[]> = {};
  for (const [k, list] of Object.entries(runs)) {
    next[k] = list.map((r) => ({
      ...r,
      patches: r.patches.map((p) => (p.id === patchId ? { ...p, status } : p)),
    }));
  }
  return next;
}
