import type { DiffHunk } from '../../types';

export interface UnsavedDiffPreviewResponse {
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  rawDiff: string;
}

export interface FileTailResponse {
  path?: string;
  size: number;
  mtime?: string | number;
  offset: number;
  reset: boolean;
  truncated: boolean;
  chunk: string;
}

export interface WorkspaceSearchMatch {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchEnd: number;
}

export interface WorkspaceSearchFileResult {
  path: string;
  relativePath: string;
  matches: WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResponse {
  rootPath: string;
  engine: 'rg' | 'node' | string;
  query: string;
  totalMatches: number;
  truncated: boolean;
  results: WorkspaceSearchFileResult[];
}

export interface WorkspaceSearchParams {
  query: string;
  isRegex: boolean;
  caseSensitive: boolean;
  glob: string;
}
