// Core domain objects (handoff §33). Kept deliberately small for MVP;
// every field here is something the golden path (§30) actually reads.

export type DocumentKind = 'manuscript' | 'notes' | 'outline' | 'canon';

export interface DocumentMeta {
  id: string;
  title: string;
  kind: DocumentKind;
  path: string; // relative to project root
  order: number;
}

export interface ProjectManifest {
  schemaVersion?: number; // project.json format; absent means 1 (written before versioning)
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  documents: DocumentMeta[];
}

export type AgentState = 'live' | 'idle' | 'frozen';
export type Activation = 'manual' | 'on_request' | 'watcher';
export type Authority = 'read' | 'suggest' | 'patch' | 'write' | 'direct';

export type CanonStatus = 'idea' | 'proposed' | 'established' | 'canonical' | 'retconned' | 'deprecated';
export type CanonEntityType = 'character' | 'location' | 'organization' | 'object' | 'event' | 'rule' | 'lore';

export interface CanonEvidence {
  documentId: string;
  quote?: string;
  start?: number;
  end?: number;
}

export type SenseIndicator = 'strength' | 'limitation' | 'sensitivity' | 'preference' | 'neutral';

export interface CharacterSenseSubtag {
  id: string;
  label: string;
  value: string;
  indicator: SenseIndicator;
}

export interface CharacterSense {
  summary: string;
  subtags: CharacterSenseSubtag[];
}

export interface StoryImage {
  id: string;
  src: string;
  caption: string;
  tags: string[];
}

export type StoryReferenceKind = 'image' | 'quote' | 'link';
export type StoryEntityKind = 'canon' | 'plot' | 'scene' | 'theme' | 'document';

export interface StoryEntityRef {
  kind: StoryEntityKind;
  refId: string;
}

export interface StoryReference {
  id: string;
  kind: StoryReferenceKind;
  title: string;
  images: StoryImage[];
  quote: string;
  url: string;
  attribution: string;
  sourceUrl: string;
  notes: string;
  entityRefs: StoryEntityRef[];
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceStore {
  version: 1;
  items: StoryReference[];
}

export interface SessionTarget {
  wordTarget: number;
  minutesTarget: number;
  focus: string;
}

export type GoalMilestoneStatus = 'not_started' | 'in_progress' | 'completed';

export interface GoalMilestone {
  id: string;
  title: string;
  description: string;
  status: GoalMilestoneStatus;
  targetWords?: number;
  dueDate?: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

/** Constraint Generator: the rolled set pinned over the draft. */
export type ConstraintSlot = 'pov' | 'place' | 'anchor' | 'restriction' | 'pressure';
export interface ConstraintItem { slot: ConstraintSlot; text: string; done: boolean; entityId?: string }
export interface ConstraintStore { version: 1; pinned: { id: string; pinnedAt: string; items: ConstraintItem[] } | null }

/** Premise Builder: one working premise every agent reads, plus scratch variants. */
export interface PremiseSlots { protagonist: string; want: string; obstacle: string; stakes: string; twist: string }
export type PremiseVariantSource = 'manual' | 'muse';
export interface PremiseVariant { id: string; text: string; source: PremiseVariantSource; createdAt: string }
export interface PremiseStore { version: 1; working: string; slots: PremiseSlots; variants: PremiseVariant[] }

export interface GoalStore {
  version: 1;
  sessionTarget: SessionTarget;
  milestones: GoalMilestone[];
}

export type CharacterReferenceImage = StoryImage;

export interface WorldMap {
  version: 1;
  image: StoryImage | null;
  opacity: number;
  visible: boolean;
}

export interface CharacterProfile {
  categories: string[];
  attributes: {
    role: string;
    pronouns: string;
    age: string;
    goals: string[];
    fears: string[];
  };
  physical: {
    description: string;
    distinguishingFeatures: string[];
    clothing: string[];
  };
  senses: {
    vision: CharacterSense;
    audio: CharacterSense;
    proximity: CharacterSense;
  };
  references: { images: CharacterReferenceImage[] };
}

export interface WorldProfile {
  categories: string[];
  attributes: {
    era: string;
    atmosphere: string;
    significance: string;
  };
  canvas: {
    x: number;
    y: number;
  };
  images: StoryImage[];
  referenceDocumentId?: string;
}

export interface CanonEntity {
  id: string;
  type: CanonEntityType;
  name: string;
  aliases: string[];
  summary?: string;
  character?: CharacterProfile;
  world?: WorldProfile;
  createdAt: string;
  updatedAt: string;
}

export interface CanonFact {
  id: string;
  subject: string;
  subjectId?: string;
  predicate: string;
  value: string | number | boolean;
  status: CanonStatus;
  evidence: CanonEvidence[];
  createdAt: string;
  updatedAt: string;
}

export interface CanonStore {
  version: 1;
  entities: CanonEntity[];
  facts: CanonFact[];
}

export type PlotNodeKind = 'beat' | 'turn' | 'reveal' | 'climax' | 'resolution';
export type PlotEdgeRelation = 'sequence' | 'branch' | 'merge' | 'cause';
export type PlotWorldRole = 'setting' | 'constraint' | 'catalyst' | 'affected';

export interface PlotWorldRef {
  entityId: string;
  role: PlotWorldRole;
}

export interface PlotNode {
  id: string;
  title: string;
  summary: string;
  kind: PlotNodeKind;
  section: string;
  position: { x: number; y: number };
  details: {
    goal: string;
    conflict: string;
    stakes: string;
    outcome: string;
    notes: string;
  };
  documentId?: string;
  worldRefs: PlotWorldRef[];
  images: StoryImage[];
  createdAt: string;
  updatedAt: string;
}

export interface PlotEdge {
  id: string;
  from: string;
  to: string;
  relation: PlotEdgeRelation;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlotGraph {
  version: 1;
  nodes: PlotNode[];
  edges: PlotEdge[];
}

export type SceneStatus = 'planned' | 'drafting' | 'revised' | 'locked';
export type SceneAssetKind = 'character' | 'theme' | 'location' | 'plot';
export type ThemeOccurrence = 'appears' | 'echoes' | 'fades' | 'resolves';
export type DialogueVoiceStatus = 'unchecked' | 'in_voice' | 'review';

export interface SceneTheme {
  id: string;
  name: string;
  description: string;
  question?: string;
  motif?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SceneThemeAssetRef {
  kind: 'theme';
  refId: string;
  role: ThemeOccurrence;
}

export interface SceneStoryAssetRef {
  kind: Exclude<SceneAssetKind, 'theme'>;
  refId: string;
  role: string;
}

export type SceneAssetRef = SceneThemeAssetRef | SceneStoryAssetRef;

export interface SceneBeat {
  id: string;
  title: string;
  summary: string;
  order: number;
}

export interface DialogueLine {
  id: string;
  speakerId: string;
  text: string;
  subtext: string;
  knowledgeState: string;
  voiceStatus: DialogueVoiceStatus;
  voiceNote: string;
  order: number;
}

export interface Scene {
  id: string;
  title: string;
  summary: string;
  section: string;
  purpose: string;
  status: SceneStatus;
  order: number;
  documentId?: string;
  assets: SceneAssetRef[];
  beats: SceneBeat[];
  dialogue: DialogueLine[];
  createdAt: string;
  updatedAt: string;
}

export interface SceneBoard {
  version: 1;
  themes: SceneTheme[];
  scenes: Scene[];
}

export interface ProgressWordPoint {
  ts: string;
  documentId: string;
  words: number;
  delta: number;
  totalWords: number;
}

export interface UnresolvedRevision {
  patchId: string;
  documentId?: string;
  reason?: string;
  actor?: string;
  beforeText?: string;
  afterText?: string;
  proposedAt: string;
}

export interface ProgressProjection {
  currentWords: number;
  wordFlow: ProgressWordPoint[];
  scenes: {
    total: number;
    completed: number;
    byStatus: Record<SceneStatus, number>;
  };
  unresolvedRevisions: UnresolvedRevision[];
}

// Context scope tokens the ContextEngine understands (§11).
export type ScopeToken =
  | 'selection'
  | 'current_scene'
  | 'current_document'
  | 'manuscript'
  | 'notes'
  | 'canon'
  | 'outline'
  | 'sources';

/* ------------------------------------------------------------------ sources */

export type SourceType = 'markdown' | 'text' | 'docx' | 'pdf';
export type SourceClassification = 'manuscript' | 'notes' | 'research' | 'reference' | 'archive' | 'other';
export type SourceAuthority = 'unknown' | 'historical' | 'working' | 'authoritative';
export type SourceExtractionStatus = 'pending' | 'ready' | 'partial' | 'failed';

/** One imported story file. A Source is evidence, never Canon (handoff §2). */
export interface StorySource {
  id: string;
  title: string;
  originalName: string;
  sourceType: SourceType;
  classification: SourceClassification;
  authority: SourceAuthority;
  importedAt: string;
  updatedAt: string;
  sourceHash: string;
  extractionStatus: SourceExtractionStatus;
  extractionWarning?: string;
  textLength: number;
  chunkCount: number;
}

export interface SourceLocation {
  page?: number;
  heading?: string;
  paragraph?: number;
  start?: number;
  end?: number;
}

export interface SourceChunk {
  id: string;
  sourceId: string;
  text: string;
  ordinal: number;
  location: SourceLocation;
  hash: string;
}

export interface SourceSearchHit {
  sourceId: string;
  chunkId: string;
  score: number;
  title: string;
  snippet: string;
  location: SourceLocation;
  retrievalMethod: 'lexical';
  /** Original-text words that matched, e.g. "Søren" for a query of "Soren". */
  matchedTerms?: string[];
}

export interface SourceCitation {
  sourceId: string;
  title: string;
  chunkId: string;
  location: SourceLocation;
  snippet: string;
}

export interface AgentDef {
  access?: import('../../shared/project-tools.js').AgentAccess;
  id: string;
  name: string;
  role: string;
  blurb?: string;
  accent?: string;
  instructions: {
    system_prompt: string;
    goals?: string[];
  };
  model: { provider: string; model?: string };
  state: { mode: AgentState };
  activation: { type: Activation };
  authority: Record<string, Authority>;
  context: { scope: ScopeToken[]; forbidden?: string[] };
  communication: { may_contact?: string[]; may_be_contacted_by?: string[] };
  budget: { max_steps: number; max_tokens: number };
}

export interface Patch {
  id: string;
  documentId: string;
  start: number;
  end: number;
  beforeText: string;
  afterText: string;
  reason: string;
  status: 'proposed' | 'accepted' | 'rejected' | 'stale';
  anchored: boolean; // false => we could not locate beforeText in the document
}

export interface Consultation {
  id: string;
  from: string;
  to: string;
  question: string;
  answer: string;
  ms: number;
  error?: string;
}

export interface AgentRun {
  contextReceipt?: { policyRevision?: string; records: { kind: string; id: string; chunkId?: string; sha256: string; trimmed: boolean }[]; sharedExcerpt?: boolean };
  runId: string;
  agentId: string;
  agentName: string;
  question: string;
  text: string;
  consultations: Consultation[];
  patches: Patch[];
  provider: string;
  model: string;
  startedAt: string;
  ms: number;
  contextSummary: string[];
  sourceCitations?: SourceCitation[];
  ticketSuggestions?: import('../../shared/tickets.js').TicketSuggestion[];
  error?: string;
}

export interface MuseEvent {
  id: string;
  ts: string;
  type: string;
  actor?: string;
  payload?: Record<string, unknown>;
}

export interface Selection {
  documentId: string;
  start: number;
  end: number;
  text: string;
}

export interface ModelRequest {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  maxTokens: number;
  model?: string;
}

export interface ModelResult {
  text: string;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface ModelProvider {
  id: string;
  label: string;
  available(): Promise<boolean>;
  models(): Promise<string[]>;
  complete(req: ModelRequest): Promise<ModelResult>;
}

export interface Settings {
  workspaceRoot: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  googleApiKey?: string;
  googleModel?: string;
  xaiApiKey?: string;
  xaiModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  defaultProvider?: string;
}
