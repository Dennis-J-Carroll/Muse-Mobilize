export type SourceType = 'markdown' | 'text' | 'docx' | 'pdf';
export type SourceClassification = 'manuscript' | 'notes' | 'research' | 'reference' | 'archive' | 'other';
export type SourceAuthority = 'unknown' | 'historical' | 'working' | 'authoritative';
export type SourceExtractionStatus = 'pending' | 'ready' | 'partial' | 'failed';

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

/** Mirrors the server's MAX_SOURCE_BYTES so oversized files are refused before they are read. */
export const MAX_SOURCE_UPLOAD_BYTES = 20 * 1024 * 1024;
export const SOURCE_TOO_LARGE_MESSAGE = 'This file is over 20 MB. Split it or use a smaller export.';
export function sourceFileTooLarge(file: { size: number }): boolean { return file.size > MAX_SOURCE_UPLOAD_BYTES; }
