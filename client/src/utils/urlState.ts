import type { WorkspaceView } from '../types';

export type DiffModeParam = 'unified' | 'split';

export interface ExplorerUrlState {
  path: string | null;
  file: string | null;
  ref: string | null;
  diffMode: DiffModeParam;
}

export interface WorkspaceUrlState extends ExplorerUrlState {
  view: WorkspaceView;
  split: boolean;
  session: string | null;
}

const VALID_VIEWS = new Set<WorkspaceView>(['terminal', 'files', 'diffs']);
const VALID_DIFF_MODES = new Set<DiffModeParam>(['unified', 'split']);
const WORKSPACE_PARAM_KEYS = ['view', 'split', 'session', 'path', 'file', 'ref', 'diff'] as const;

function parseNonEmpty(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readUrlState(search: string): Partial<WorkspaceUrlState> {
  const result: Partial<WorkspaceUrlState> = {};
  if (!search) return result;

  const params = new URLSearchParams(search);

  const rawView = parseNonEmpty(params.get('view'));
  if (rawView && VALID_VIEWS.has(rawView as WorkspaceView)) {
    result.view = rawView as WorkspaceView;
  }

  const rawSplit = parseNonEmpty(params.get('split'));
  if (rawSplit !== null) {
    const lower = rawSplit.toLowerCase();
    if (lower === '1' || lower === 'true') {
      result.split = true;
    } else if (lower === '0' || lower === 'false') {
      result.split = false;
    }
  }

  const rawSession = parseNonEmpty(params.get('session'));
  if (rawSession !== null) {
    result.session = rawSession;
  }

  const rawPath = parseNonEmpty(params.get('path'));
  if (rawPath !== null) {
    result.path = rawPath;
  }

  const rawFile = parseNonEmpty(params.get('file'));
  if (rawFile !== null) {
    result.file = rawFile;
  }

  const rawRef = parseNonEmpty(params.get('ref'));
  if (rawRef !== null) {
    result.ref = rawRef;
  }

  const rawDiff = parseNonEmpty(params.get('diff'));
  if (rawDiff && VALID_DIFF_MODES.has(rawDiff as DiffModeParam)) {
    result.diffMode = rawDiff as DiffModeParam;
  }

  return result;
}

export function buildUrlSearch(state: WorkspaceUrlState, existingSearch = ''): string {
  const params = new URLSearchParams(existingSearch || '');

  for (const key of WORKSPACE_PARAM_KEYS) {
    params.delete(key);
  }

  const explorerActive = state.split || state.view !== 'terminal';

  if (state.view !== 'terminal') {
    params.set('view', state.view);
  }

  if (state.split) {
    params.set('split', '1');
  }

  const session = parseNonEmpty(state.session);
  if (session) {
    params.set('session', session);
  }

  if (explorerActive) {
    const dirPath = parseNonEmpty(state.path);
    if (dirPath) {
      params.set('path', dirPath);
    }

    const file = parseNonEmpty(state.file);
    if (file) {
      params.set('file', file);
    }

    if (state.view === 'diffs') {
      const ref = parseNonEmpty(state.ref);
      if (ref) {
        params.set('ref', ref);
      }

      if (state.diffMode === 'split') {
        params.set('diff', 'split');
      }
    }
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function syncUrlState(state: WorkspaceUrlState): boolean {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return false;
  }
  const currentSearch = window.location.search || '';
  const nextSearch = buildUrlSearch(state, currentSearch);
  if (nextSearch === currentSearch) {
    return false;
  }
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
  return true;
}

export function clearUrlState(): boolean {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return false;
  }
  const currentSearch = window.location.search || '';
  const params = new URLSearchParams(currentSearch);
  let changed = false;
  for (const key of WORKSPACE_PARAM_KEYS) {
    if (params.has(key)) {
      params.delete(key);
      changed = true;
    }
  }
  if (!changed) {
    return false;
  }
  const qs = params.toString();
  const nextSearch = qs ? `?${qs}` : '';
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
  return true;
}
