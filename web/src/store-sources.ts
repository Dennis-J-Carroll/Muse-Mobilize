import { api } from './api';
import { getProjectSession, type State } from './store';
import { SOURCE_TOO_LARGE_MESSAGE, sourceFileTooLarge, type SourceClassification, type SourceAuthority, type SourceSearchHit, type StorySource } from './sources';

export interface SourcesState {
  sources: StorySource[] | null;
  sourcesLoadError: { code?: string; message: string } | null;
  sourceHits: SourceSearchHit[] | null;
  sourceHitsFor: string | null;
  sourcesBusy: boolean;
}

export interface SourcesActions {
  loadSources: () => Promise<void>;
  importSource: (file: File, meta?: { classification?: SourceClassification; authority?: SourceAuthority }) => Promise<StorySource | null>;
  updateSource: (sourceId: string, patch: { title?: string; classification?: SourceClassification; authority?: SourceAuthority }) => Promise<void>;
  reextractSource: (sourceId: string) => Promise<void>;
  deleteSource: (sourceId: string) => Promise<boolean>;
  searchSources: (query: string, filters?: { classifications?: SourceClassification[]; authorities?: SourceAuthority[] }) => Promise<void>;
}

export const SOURCES_INITIAL: SourcesState = { sources: null, sourcesLoadError: null, sourceHits: null, sourceHitsFor: null, sourcesBusy: false };

export function sourcesActions(set: (partial: Partial<State>) => void, get: () => State): SourcesActions {
  return {
    async loadSources() {
      const session = getProjectSession();
      const s = get();
      if (!s.project) return;
      try {
        const { sources } = await api.sources(s.project.id);
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ sources, sourcesLoadError: null });
      } catch (err: any) {
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({
          error: `Could not load sources: ${err.message}`,
          sourcesLoadError: { code: err.code, message: err.message },
        });
      }
    },

    async importSource(file, meta = {}) {
      const session = getProjectSession();
      const s = get();
      if (!s.project) return null;
      if (sourceFileTooLarge(file)) { set({ error: `“${file.name}”: ${SOURCE_TOO_LARGE_MESSAGE}` }); return null; }
      set({ sourcesBusy: true });
      try {
        const { source, duplicate } = await api.importSource(s.project.id, file, meta);
        if (get().project !== s.project || getProjectSession() !== session) return null;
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
        if (get().project !== s.project || getProjectSession() !== session) return null;
        set({ error: err.message, sourcesBusy: false });
        return null;
      }
    },

    async updateSource(sourceId, patch) {
      const session = getProjectSession();
      const s = get();
      if (!s.project) return;
      try {
        const { source } = await api.updateSource(s.project.id, sourceId, patch);
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ sources: (get().sources ?? []).map((item) => (item.id === sourceId ? source : item)) });
      } catch (err: any) {
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ error: err.message });
      }
    },

    async reextractSource(sourceId) {
      const session = getProjectSession();
      const s = get();
      if (!s.project) return;
      set({ sourcesBusy: true });
      try {
        const { source } = await api.reextractSource(s.project.id, sourceId);
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({
          sources: (get().sources ?? []).map((item) => (item.id === sourceId ? source : item)),
          sourcesBusy: false,
          notice: source.extractionStatus === 'ready' ? `Source “${source.title}” is indexed.` : null,
        });
        await get().refreshEvents();
      } catch (err: any) {
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ error: err.message, sourcesBusy: false });
      }
    },

    async deleteSource(sourceId) {
      const session = getProjectSession();
      const s = get();
      if (!s.project) return false;
      try {
        await api.deleteSource(s.project.id, sourceId);
        if (get().project !== s.project || getProjectSession() !== session) return false;
        set({ sources: (get().sources ?? []).filter((item) => item.id !== sourceId) });
        await get().refreshEvents();
        return true;
      } catch (err: any) {
        if (get().project !== s.project || getProjectSession() !== session) return false;
        set({ error: err.message });
        return false;
      }
    },

    async searchSources(query, filters = {}) {
      const session = getProjectSession();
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
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ sourceHits: hits, sourceHitsFor: trimmed, sourcesBusy: false });
      } catch (err: any) {
        if (get().project !== s.project || getProjectSession() !== session) return;
        set({ error: `Search failed: ${err.message}`, sourcesBusy: false });
      }
    },
  };
}
