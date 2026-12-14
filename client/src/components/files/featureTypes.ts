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

export interface FileLintIssue {
  line: number | null;
  column: number | null;
  message: string;
  severity: 'error' | 'warning';
}

export interface FileLintResult {
  ok: boolean;
  allowedFormat: boolean;
  validator: string;
  language: string;
  errors: FileLintIssue[];
  warnings: FileLintIssue[];
}
