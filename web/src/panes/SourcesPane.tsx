import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { api } from '../api';
import { openConversation } from '../conversationView';
import { askAboutSource } from '../conversationFocus';
import type { StorySource, SourceClassification, SourceAuthority, SourceSearchHit } from '../sources';

/**
 * Sources (handoff Phase D): imported story material as evidence — never
 * Canon. Search works fully offline (lexical, no model and no network),
 * results show the real passage with its location, and opening a source
 * shows provenance: original filename, import time, hash, extraction status.
 */

const CLASSIFICATIONS: SourceClassification[] = ['manuscript', 'notes', 'research', 'reference', 'archive', 'other'];
const AUTHORITIES: SourceAuthority[] = ['unknown', 'historical', 'working', 'authoritative'];

const AUTHORITY_LABEL: Record<SourceAuthority, string> = {
  unknown: 'Authority unknown',
  historical: 'Historical',
  working: 'Working',
  authoritative: 'Authoritative',
};

const typeLabel: Record<string, string> = { markdown: 'Markdown', text: 'Text', docx: 'Word', pdf: 'PDF' };

type UploadMeta = { classification: SourceClassification; authority: SourceAuthority };
type UploadProgress = { done: number; total: number; failed: number; running: boolean };

function statusLabel(source: StorySource): string {
  switch (source.extractionStatus) {
    case 'ready': return 'Indexed';
    case 'partial': return 'Indexed · limited text';
    case 'failed': return 'Not indexed';
    default: return 'Reading…';
  }
}

function isNotIndexed(source: StorySource): boolean {
  return source.extractionStatus === 'failed' || source.extractionStatus === 'pending';
}

function formatDate(iso: string): string {
  try { return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
  catch { return iso; }
}

function locationLabel(location: SourceSearchHit['location']): string | null {
  const parts = [
    location.heading ? `Section: ${location.heading}` : null,
    location.page ? `Page ${location.page}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

// The Muse agent receives passages from Sources; falls back to the first agent like before.
function findMuseId(): string | null {
  const { agents } = useStore.getState();
  return (agents.find((agent) => agent.role === 'muse') ?? agents[0])?.id ?? null;
}

// One import at a time so progress can be reported; a null result counts as unreadable.
function useSourceUpload(): { upload: (files: File[], meta: UploadMeta) => Promise<void>; progress: UploadProgress | null } {
  const importSource = useStore((s) => s.importSource);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const upload = async (files: File[], meta: UploadMeta) => {
    if (!files.length) return;
    let failed = 0;
    setProgress({ done: 0, total: files.length, failed, running: true });
    for (let index = 0; index < files.length; index += 1) {
      const source = await importSource(files[index], meta);
      if (!source) failed += 1;
      setProgress({ done: index + 1, total: files.length, failed, running: index + 1 < files.length });
    }
  };
  return { upload, progress };
}

function ImportControls({ upload, progress, classification, setClassification, authority, setAuthority }: {
  upload: (files: File[], meta: UploadMeta) => Promise<void>;
  progress: UploadProgress | null;
  classification: SourceClassification;
  setClassification: (value: SourceClassification) => void;
  authority: SourceAuthority;
  setAuthority: (value: SourceAuthority) => void;
}) {
  const busy = useStore((s) => s.sourcesBusy);
  const fileRef = useRef<HTMLInputElement>(null);
  const status = progress?.running && progress.total > 1
    ? `Reading ${progress.done + 1} of ${progress.total}…`
    : progress && !progress.running && progress.failed > 0
      ? `Added ${progress.total - progress.failed} of ${progress.total}. ${progress.failed} could not be read.`
      : null;

  return (
    <>
      <div className="sources-import">
        <input ref={fileRef} type="file" accept=".md,.markdown,.txt,.docx,.pdf" multiple hidden
          aria-label="Choose source files" onChange={(event) => {
            // Copy the files before clearing the input, which empties the FileList.
            void upload(Array.from(event.target.files ?? []), { classification, authority });
            event.target.value = '';
          }} />
        <label>
          <span>Type of material</span>
          <select aria-label="Classification for imported sources" value={classification} onChange={(event) => setClassification(event.target.value as SourceClassification)}>
            {CLASSIFICATIONS.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label>
          <span>Authority</span>
          <select aria-label="Authority for imported sources" value={authority} onChange={(event) => setAuthority(event.target.value as SourceAuthority)}>
            {AUTHORITIES.map((option) => <option key={option} value={option}>{AUTHORITY_LABEL[option]}</option>)}
          </select>
        </label>
        <button className="btn btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? 'Reading…' : 'Add Sources'}
        </button>
      </div>
      {status && <p className="sources-progress" role="status">{status}</p>}
    </>
  );
}

function MetadataEditor({ source }: { source: StorySource }) {
  const updateSource = useStore((s) => s.updateSource);
  const deleteSource = useStore((s) => s.deleteSource);
  const [title, setTitle] = useState(source.title);
  const [confirming, setConfirming] = useState(false);
  const dirty = title !== source.title;
  return (
    <div className="source-meta-edit">
      <label>
        <span>Display title</span>
        <input value={title} onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && dirty) void updateSource(source.id, { title }); }} />
      </label>
      <label>
        <span>Classification</span>
        <select value={source.classification} onChange={(event) => void updateSource(source.id, { classification: event.target.value as SourceClassification })}>
          {CLASSIFICATIONS.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
      <label>
        <span>Authority</span>
        <select value={source.authority} onChange={(event) => void updateSource(source.id, { authority: event.target.value as SourceAuthority })}>
          {AUTHORITIES.map((option) => <option key={option} value={option}>{AUTHORITY_LABEL[option]}</option>)}
        </select>
      </label>
      {dirty && <button className="btn" onClick={() => void updateSource(source.id, { title })}>Save title</button>}
      <div className="source-remove">
        {confirming ? (
          <>
            <button className="btn btn-danger" aria-label={`Confirm delete source ${source.title}`} onClick={() => void deleteSource(source.id)}>Delete Source</button>
            <button className="linkish" onClick={() => setConfirming(false)}>Keep it</button>
          </>
        ) : (
          <button className="linkish source-remove-start" aria-label={`Delete source ${source.title}`} onClick={() => setConfirming(true)}>Remove this source…</button>
        )}
      </div>
    </div>
  );
}

function SourcePreview({ sourceId, highlight }: { sourceId: string; highlight?: string }) {
  const sources = useStore((s) => s.sources);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const source = sources?.find((item) => item.id === sourceId);

  useEffect(() => {
    let alive = true;
    setText(null);
    setError(null);
    const project = useStore.getState().project;
    if (!project) return;
    api.sourceText(project.id, sourceId)
      .then((content) => { if (alive) setText(content); })
      .catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [sourceId]);

  // Jump to the first match when arriving from a search result.
  useEffect(() => {
    if (!text || !highlight || !bodyRef.current) return;
    const at = text.toLowerCase().indexOf(highlight.toLowerCase());
    if (at === -1) return;
    const walker = document.createTreeWalker(bodyRef.current, NodeFilter.SHOW_TEXT);
    let node: Node | null = null;
    while ((node = walker.nextNode())) {
      if (node.textContent && node.textContent.toLowerCase().includes(highlight.toLowerCase())) {
        node.parentElement?.scrollIntoView({ block: 'center' });
        break;
      }
    }
  }, [text, highlight]);

  if (!source) return <div className="pane-body pane-loading">Source not found.</div>;
  return (
    <div className="source-preview" ref={bodyRef}>
      <header className="source-preview-head">
        <div>
          <h3>{source.title}</h3>
          <p className="source-provenance">
            {typeLabel[source.sourceType] ?? source.sourceType} · {AUTHORITY_LABEL[source.authority]} · {source.classification}
            {' · '}added {formatDate(source.importedAt)}
          </p>
          <p className="source-provenance mono">File: {source.originalName}</p>
        </div>
      </header>
      {source.extractionWarning && <p className="source-warning" role="note">{source.extractionWarning}</p>}
      {error && <p className="source-warning" role="alert">{error}</p>}
      {!text && !error && <p className="pane-loading">Opening…</p>}
      {text !== null && (
        <div className="source-text">
          {highlight ? <HighlightedText text={text} highlight={highlight} /> : text.split(/\n\s*\n/).map((paragraph, index) => <p key={index}>{paragraph || ' '}</p>)}
        </div>
      )}
      <footer className="source-preview-foot">
        <MetadataEditor source={source} />
      </footer>
    </div>
  );
}

function HighlightedText({ text, highlight }: { text: string; highlight: string }) {
  const needle = highlight.trim();
  if (!needle) return <>{text}</>;
  const parts: (string | { match: string })[] = [];
  const lower = text.toLowerCase();
  const needleLower = needle.toLowerCase();
  let at = lower.indexOf(needleLower);
  let cursor = 0;
  while (at !== -1) {
    if (at > cursor) parts.push(text.slice(cursor, at));
    parts.push({ match: text.slice(at, at + needle.length) });
    cursor = at + needle.length;
    at = lower.indexOf(needleLower, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return (
    <>
      {parts.map((part, index) => typeof part === 'string'
        ? <span key={index}>{part}</span>
        : <mark key={index}>{part.match}</mark>)}
    </>
  );
}

export function SourcesPane() {
  const sources = useStore((s) => s.sources);
  const hits = useStore((s) => s.sourceHits);
  const hitsFor = useStore((s) => s.sourceHitsFor);
  const busy = useStore((s) => s.sourcesBusy);
  const loadSources = useStore((s) => s.loadSources);
  const searchSources = useStore((s) => s.searchSources);
  const { upload, progress } = useSourceUpload();
  const [query, setQuery] = useState('');
  const [classificationFilter, setClassificationFilter] = useState<SourceClassification | 'all'>('all');
  const [authorityFilter, setAuthorityFilter] = useState<SourceAuthority | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'not-indexed' | 'limited' | null>(null);
  const [importClassification, setImportClassification] = useState<SourceClassification>('other');
  const [importAuthority, setImportAuthority] = useState<SourceAuthority>('unknown');
  const [preview, setPreview] = useState<{ sourceId: string; highlight?: string } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  useEffect(() => { void loadSources(); }, [loadSources]);

  // Selections belong to one search; a new search starts clean.
  useEffect(() => { setPicked([]); }, [hitsFor]);

  // Agent citations open the cited source directly (provenance, handoff §32).
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ sourceId: string }>).detail;
      if (detail?.sourceId) setPreview({ sourceId: detail.sourceId });
    };
    window.addEventListener('muse:open-source', open);
    return () => window.removeEventListener('muse:open-source', open);
  }, []);

  // Debounced interactive search; never searches on every keystroke.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const id = setTimeout(() => void searchSources(''), 0);
      return () => clearTimeout(id);
    }
    const id = setTimeout(() => {
      const filters: { classifications?: SourceClassification[]; authorities?: SourceAuthority[] } = {};
      if (classificationFilter !== 'all') filters.classifications = [classificationFilter];
      if (authorityFilter !== 'all') filters.authorities = [authorityFilter];
      void searchSources(trimmed, filters);
    }, 280);
    return () => clearTimeout(id);
  }, [query, classificationFilter, authorityFilter, searchSources]);

  const listed = useMemo(() => {
    if (hitsFor) return null;
    return (sources ?? []).filter((source) =>
      (classificationFilter === 'all' || source.classification === classificationFilter)
      && (authorityFilter === 'all' || source.authority === authorityFilter)
      && (statusFilter === null || (statusFilter === 'limited' ? source.extractionStatus === 'partial' : isNotIndexed(source))));
  }, [sources, hitsFor, classificationFilter, authorityFilter, statusFilter]);

  const health = useMemo(() => {
    const all = sources ?? [];
    return {
      total: all.length,
      notIndexed: all.filter(isNotIndexed).length,
      limited: all.filter((source) => source.extractionStatus === 'partial').length,
    };
  }, [sources]);

  const chosenHits = hits ? hits.filter((hit) => picked.includes(hit.chunkId)) : [];

  const togglePick = (chunkId: string) => {
    setPicked((current) => current.includes(chunkId) ? current.filter((id) => id !== chunkId) : [...current, chunkId]);
  };

  const askAboutPicked = () => {
    const museId = findMuseId();
    if (!museId || !hitsFor || !chosenHits.length) return;
    const text = `In my Sources I found these passages:\n\n`
      + chosenHits.map((hit, index) => `${index + 1}. From “${hit.title}”: “${hit.snippet}”`).join('\n')
      + `\n\nWhat do they tell me about: ${hitsFor}?`;
    openConversation(museId);
    useStore.getState().prefillComposer(museId, text);
    setPicked([]);
  };

  if (preview) {
    const source = sources?.find((item) => item.id === preview.sourceId);
    return (
      <div className="sources-workspace">
        <header className="sources-head">
          <button className="linkish" onClick={() => setPreview(null)}>← All sources</button>
          <h2>Sources</h2>
          {source && source.extractionStatus !== 'failed' && (
            <button className="btn ask-about-source" onClick={() => askAboutSource({ id: source.id, title: source.title })}
              title="Attach this whole document to the Muse conversation">Ask Muse about this source</button>
          )}
        </header>
        <SourcePreview sourceId={preview.sourceId} highlight={preview.highlight} />
      </div>
    );
  }

  return (
    <div className={`sources-workspace${dragging ? ' is-dropping' : ''}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        // Only leaving the workspace itself ends the drop; moving between its children does not.
        const next = event.relatedTarget as Node | null;
        if (!next || !event.currentTarget.contains(next)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void upload(Array.from(event.dataTransfer.files), { classification: importClassification, authority: importAuthority });
      }}>
      {dragging && <div className="sources-drop-hint" aria-hidden="true">Drop files to add them to Sources</div>}
      <header className="sources-head">
        <h2>Sources</h2>
        <p>Existing story material — drafts, notes, research. Evidence for you and your agents; never promoted to Canon automatically.</p>
      </header>
      <div className="sources-search-row">
        <input
          type="search"
          className="sources-search"
          placeholder="Search story material…"
          aria-label="Search story material"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="sources-filters" role="group" aria-label="Filter by classification">
        {(['all', ...CLASSIFICATIONS] as const).map((option) => (
          <button key={option} className={classificationFilter === option ? 'is-on' : ''}
            aria-pressed={classificationFilter === option}
            onClick={() => setClassificationFilter(option)}>{option === 'all' ? 'All' : option}</button>
        ))}
      </div>
      <div className="sources-filters" role="group" aria-label="Filter by authority">
        {(['all', ...AUTHORITIES] as const).map((option) => (
          <button key={option} className={authorityFilter === option ? 'is-on' : ''}
            aria-pressed={authorityFilter === option}
            onClick={() => setAuthorityFilter(option)}>{option === 'all' ? 'Any authority' : AUTHORITY_LABEL[option]}</button>
        ))}
      </div>
      <ImportControls upload={upload} progress={progress}
        classification={importClassification} setClassification={setImportClassification}
        authority={importAuthority} setAuthority={setImportAuthority} />
      {busy && hitsFor && <p className="pane-loading">Searching…</p>}
      {hitsFor && hits && chosenHits.length > 0 && (
        <div className="sources-picked" role="region" aria-label="Selected passages">
          <span>{`${chosenHits.length} selected`}</span>
          <button className="btn" onClick={askAboutPicked}>{`Ask Muse about ${chosenHits.length} passage${chosenHits.length === 1 ? '' : 's'}`}</button>
          <button className="linkish" onClick={() => setPicked([])}>Clear selection</button>
        </div>
      )}
      {hitsFor && hits && (
        <div className="sources-results" aria-label="Search results">
          {hits.length === 0 && !busy && <p className="sources-empty">No matching passages. Exact names work best — try a single distinctive word.</p>}
          {hits.map((hit) => (
            <article key={hit.chunkId} className="source-hit">
              <label className="source-hit-pick">
                <input type="checkbox" checked={picked.includes(hit.chunkId)} onChange={() => togglePick(hit.chunkId)}
                  aria-label={`Select passage from ${hit.title}`} />
              </label>
              <h3>
                <button className="linkish source-hit-open" onClick={() => setPreview({ sourceId: hit.sourceId, highlight: hit.matchedTerms?.[0] ?? query.trim().split(/\s+/)[0] })}>
                  {hit.title}
                </button>
              </h3>
              <blockquote>{hit.snippet}</blockquote>
              <p className="source-hit-meta">
                {locationLabel(hit.location) ?? 'Passage'}
              </p>
              {hit.matchedTerms?.length ? <p className="source-hit-matched">matched: {hit.matchedTerms.join(', ')}</p> : null}
              <div className="source-hit-actions">
                <button className="btn" onClick={() => setPreview({ sourceId: hit.sourceId, highlight: hit.matchedTerms?.[0] ?? query.trim().split(/\s+/)[0] })}>Open source</button>
                <button className="btn" title="Puts this passage into the Muse box so you can edit it before asking" onClick={() => {
                  const museId = findMuseId();
                  if (!museId) return;
                  openConversation(museId);
                  useStore.getState().prefillComposer(museId, `In my Sources I found this passage from “${hit.title}”: “${hit.snippet}” — what does it tell me about: ${hitsFor}?`);
                }}>Ask Muse about this</button>
              </div>
            </article>
          ))}
        </div>
      )}
      {listed && health.total > 0 && (
        <div className="sources-health" role="group" aria-label="Sources health">
          <span>{`${health.total} source${health.total === 1 ? '' : 's'}`}</span>
          {health.notIndexed > 0 && (
            <button aria-pressed={statusFilter === 'not-indexed'}
              onClick={() => setStatusFilter(statusFilter === 'not-indexed' ? null : 'not-indexed')}>{`${health.notIndexed} not indexed`}</button>
          )}
          {health.limited > 0 && (
            <button aria-pressed={statusFilter === 'limited'}
              onClick={() => setStatusFilter(statusFilter === 'limited' ? null : 'limited')}>{`${health.limited} limited text`}</button>
          )}
        </div>
      )}
      {listed && (
        <div className="sources-list" aria-label="All sources">
          {listed.length === 0 && <p className="sources-empty">No sources yet. Add a Markdown file, a Word draft, or a PDF to begin.</p>}
          {listed.map((source) => (
            <article key={source.id} className={`source-card status-${source.extractionStatus}`}>
              <button className="source-card-open" onClick={() => setPreview({ sourceId: source.id })}>
                <h3>{source.title}</h3>
                <p className="source-card-meta">
                  {typeLabel[source.sourceType] ?? source.sourceType}
                  {' · '}{source.classification} · {AUTHORITY_LABEL[source.authority]}
                </p>
                <p className={`source-card-status status-${source.extractionStatus}`}>
                  {statusLabel(source)}{source.textLength ? ` · ${source.textLength.toLocaleString()} characters` : ''}
                </p>
                {source.extractionWarning && <p className="source-warning" role="note">{source.extractionWarning}</p>}
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
