import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  X,
  ChevronDown,
  ChevronRight,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Filter,
  ChevronsDownUp,
  ChevronsUpDown,
} from 'lucide-react';
import { renderFileIcon, splitRelPath } from './fileUiHelpers';
import type {
  WorkspaceSearchMatch,
  WorkspaceSearchParams,
  WorkspaceSearchResponse,
} from './featureTypes';

export interface RepoSearchPanelProps {
  rootPath: string;
  onSearch: (params: WorkspaceSearchParams) => Promise<WorkspaceSearchResponse>;
  onJumpToResult: (absPath: string, line: number) => void;
  onClose?: () => void;
  className?: string;
}

const DEBOUNCE_MS = 300;

function extractExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(idx + 1) : '';
}

function renderMatchText(match: WorkspaceSearchMatch): React.ReactNode {
  const { text, matchStart, matchEnd } = match;
  if (!text) return ' ';

  const safeStart = Math.max(0, Math.min(text.length, Number.isFinite(matchStart) ? matchStart : 0));
  const safeEnd = Math.max(safeStart, Math.min(text.length, Number.isFinite(matchEnd) ? matchEnd : safeStart));

  if (safeEnd <= safeStart) {
    return text;
  }

  const before = text.slice(0, safeStart);
  const hit = text.slice(safeStart, safeEnd);
  const after = text.slice(safeEnd);

  return (
    <>
      {before}
      <mark className="bg-[#0069ff]/45 text-[#f8fafc] rounded-[2px] px-0.5 ring-1 ring-[#0080ff]/60">
        {hit}
      </mark>
      {after}
    </>
  );
}

export const RepoSearchPanel: React.FC<RepoSearchPanelProps> = ({
  rootPath,
  onSearch,
  onJumpToResult,
  onClose,
  className = '',
}) => {
  const [query, setQuery] = useState('');
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [glob, setGlob] = useState('');
  const [showGlob, setShowGlob] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<WorkspaceSearchResponse | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(() => new Set());

  const queryInputRef = useRef<HTMLInputElement | null>(null);
  const reqIdRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;

  useEffect(() => {
    queryInputRef.current?.focus();
  }, []);

  const executeSearch = useCallback(async (params: WorkspaceSearchParams) => {
    const trimmed = params.query.trim();
    if (!trimmed) {
      reqIdRef.current += 1;
      setLoading(false);
      setError(null);
      setResponse(null);
      return;
    }

    const myReqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const res = await onSearchRef.current({
        query: trimmed,
        isRegex: params.isRegex,
        caseSensitive: params.caseSensitive,
        glob: params.glob.trim(),
      });
      if (reqIdRef.current !== myReqId) return;
      setResponse(res);
      setCollapsedFiles(new Set());
    } catch (err) {
      if (reqIdRef.current !== myReqId) return;
      setError(err instanceof Error ? err.message : 'Workspace search failed');
    } finally {
      if (reqIdRef.current === myReqId) {
        setLoading(false);
      }
    }
  }, []);

  // Debounced search on query / flags / glob / rootPath changes
  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (!query.trim()) {
      reqIdRef.current += 1;
      setLoading(false);
      setError(null);
      setResponse(null);
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      void executeSearch({ query, isRegex, caseSensitive, glob });
    }, DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [caseSensitive, executeSearch, glob, isRegex, query, rootPath]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void executeSearch({ query, isRegex, caseSensitive, glob });
  };

  const toggleFileCollapsed = (filePath: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) {
        next.delete(filePath);
      } else {
        next.add(filePath);
      }
      return next;
    });
  };

  const allCollapsed = useMemo(() => {
    if (!response || response.results.length === 0) return false;
    return response.results.every((f) => collapsedFiles.has(f.path));
  }, [collapsedFiles, response]);

  const handleToggleAllGroups = () => {
    if (!response || response.results.length === 0) return;
    if (allCollapsed) {
      setCollapsedFiles(new Set());
    } else {
      setCollapsedFiles(new Set(response.results.map((f) => f.path)));
    }
  };

  return (
    <div
      data-testid="repo-search-panel"
      className={`flex-1 flex flex-col min-h-0 min-w-0 bg-[#0b1017] ${className}`}
    >
      {/* Compact Search Header */}
      <form
        onSubmit={handleSubmit}
        className="p-2.5 bg-[#161e2b] border-b border-[#1e2c45] space-y-2 shrink-0"
      >
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 text-[#0080ff] animate-spin absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            ) : (
              <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            )}
            <input
              ref={queryInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (query) {
                    setQuery('');
                  } else if (onClose) {
                    onClose();
                  }
                }
              }}
              placeholder="Search workspace content..."
              data-testid="repo-search-query-input"
              aria-label="Search workspace content"
              className="w-full pl-8 pr-7 py-1.5 rounded-md bg-[#0b1017] border border-[#1e2c45] focus:border-[#0080ff] focus:outline-none text-[12.5px] text-[#e2e8f0] placeholder:text-[#64748b] transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  queryInputRef.current?.focus();
                }}
                aria-label="Clear search query"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#64748b] hover:text-[#e2e8f0]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsRegex((v) => !v)}
            data-testid="repo-search-regex-btn"
            title="Use Regular Expression"
            aria-label="Toggle Regular Expression"
            className={`px-2 py-1.5 rounded-md border font-mono text-[11px] font-semibold transition-colors shrink-0 ${
              isRegex
                ? 'bg-[#0069ff]/25 border-[#0080ff]/55 text-[#93c5fd]'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            .*
          </button>

          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            data-testid="repo-search-case-btn"
            title="Match Case"
            aria-label="Toggle Match Case"
            className={`px-2 py-1.5 rounded-md border font-mono text-[11px] font-semibold transition-colors shrink-0 ${
              caseSensitive
                ? 'bg-[#0069ff]/25 border-[#0080ff]/55 text-[#93c5fd]'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            Aa
          </button>

          <button
            type="button"
            onClick={() => setShowGlob((v) => !v)}
            data-testid="repo-search-glob-toggle-btn"
            title="Filter by file glob (e.g. *.ts, *.tsx)"
            aria-label="Toggle file glob filter"
            className={`p-1.5 rounded-md border transition-colors shrink-0 ${
              showGlob || glob.trim()
                ? 'bg-[#0069ff]/20 border-[#0080ff]/50 text-[#93c5fd]'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              data-testid="repo-search-close-btn"
              title="Close search"
              aria-label="Close search"
              className="p-1.5 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Optional Glob Filter Input */}
        {(showGlob || glob.trim()) && (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-mono text-[#64748b] shrink-0">Glob:</span>
            <div className="relative flex-1 min-w-0">
              <input
                type="text"
                value={glob}
                onChange={(e) => setGlob(e.target.value)}
                placeholder="e.g. *.ts, *.tsx"
                data-testid="repo-search-glob-input"
                aria-label="File glob filter"
                className="w-full px-2.5 py-1 pr-6 rounded-md bg-[#0b1017] border border-[#1e2c45] focus:border-[#0080ff] focus:outline-none text-[11.5px] font-mono text-[#e2e8f0] placeholder:text-[#64748b] transition-colors"
              />
              {glob && (
                <button
                  type="button"
                  onClick={() => setGlob('')}
                  aria-label="Clear glob filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#64748b] hover:text-[#e2e8f0]"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Root Path + Summary Metadata Strip */}
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#94a3b8]">
          <div className="flex items-center gap-2 min-w-0">
            {response ? (
              <>
                <span data-testid="repo-search-match-summary" className="font-mono text-[#cbd5e1]">
                  {response.totalMatches.toLocaleString()} match
                  {response.totalMatches === 1 ? '' : 'es'} in{' '}
                  {response.results.length.toLocaleString()} file
                  {response.results.length === 1 ? '' : 's'}
                </span>
                <span
                  data-testid="repo-search-engine-badge"
                  className="px-1.5 py-0 rounded bg-[#111722] border border-[#1e2c45] text-[10px] font-mono uppercase text-[#60a5fa] shrink-0"
                >
                  {response.engine}
                </span>
              </>
            ) : (
              <span className="font-mono text-[#64748b] truncate" title={rootPath}>
                Scope: {rootPath}
              </span>
            )}
          </div>

          {response && response.results.length > 1 && (
            <button
              type="button"
              onClick={handleToggleAllGroups}
              title={allCollapsed ? 'Expand all files' : 'Collapse all files'}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#111722] hover:bg-[#1e2c45] border border-[#1e2c45] text-[10.5px] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors shrink-0"
            >
              {allCollapsed ? (
                <>
                  <ChevronsUpDown className="w-3 h-3" />
                  <span>Expand</span>
                </>
              ) : (
                <>
                  <ChevronsDownUp className="w-3 h-3" />
                  <span>Collapse</span>
                </>
              )}
            </button>
          )}
        </div>
      </form>

      {/* Truncated Notice */}
      {response?.truncated && (
        <div
          data-testid="repo-search-truncated-notice"
          className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-[11px] flex items-center gap-1.5 shrink-0"
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>Results capped for speed. Narrow your query or glob filter to see more.</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          data-testid="repo-search-error"
          className="m-2.5 p-3 rounded-lg bg-red-950/50 border border-red-500/35 text-red-200 text-[12px] flex items-start justify-between gap-2 shrink-0"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void executeSearch({ query, isRegex, caseSensitive, glob })}
            className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/35 text-[11px] font-medium text-red-100 shrink-0 transition-colors"
          >
            Retry
          </button>
        </div>
      )}

      {/* Results List / Empty States */}
      <div className="flex-1 overflow-y-auto dark-scroll" data-testid="repo-search-results">
        {!query.trim() ? (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center gap-2 text-[#64748b]">
            <div className="w-10 h-10 rounded-xl bg-[#161e2b] border border-[#1e2c45] flex items-center justify-center text-[#3b9eff]">
              <Search className="w-5 h-5" />
            </div>
            <p className="text-[13px] font-medium text-[#e2e8f0]">Search across workspace</p>
            <p className="text-[11.5px] max-w-xs">
              Type a keyword or regex to find matches across files in{' '}
              <span className="font-mono text-[#94a3b8]">{rootPath}</span>.
            </p>
          </div>
        ) : loading && !response ? (
          <div className="p-6 flex items-center justify-center gap-2 text-[12px] text-[#94a3b8]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0080ff]" />
            <span>Searching files...</span>
          </div>
        ) : response && response.results.length === 0 ? (
          <div
            data-testid="repo-search-empty"
            className="h-full flex flex-col items-center justify-center p-6 text-center gap-1.5 text-[#64748b]"
          >
            <p className="text-[13px] font-medium text-[#e2e8f0]">No matches found</p>
            <p className="text-[11.5px] max-w-xs">
              No results for <span className="font-mono text-[#cbd5e1]">"{response.query}"</span>
              {glob.trim() ? (
                <>
                  {' '}
                  matching <span className="font-mono text-[#cbd5e1]">{glob.trim()}</span>
                </>
              ) : null}
              .
            </p>
          </div>
        ) : response ? (
          <div className="divide-y divide-[#161e2b]">
            {response.results.map((fileGroup) => {
              const isCollapsed = collapsedFiles.has(fileGroup.path);
              const { dir, base } = splitRelPath(fileGroup.relativePath);
              const ext = extractExt(base);

              return (
                <div key={fileGroup.path} className="bg-[#0b1017]">
                  {/* Collapsible File Group Header */}
                  <button
                    type="button"
                    onClick={() => toggleFileCollapsed(fileGroup.path)}
                    data-testid={`repo-search-file-${fileGroup.relativePath}`}
                    title={fileGroup.path}
                    className="w-full px-2.5 py-1.5 bg-[#111722] hover:bg-[#161e2b] border-b border-[#1e2c45]/60 flex items-center gap-1.5 text-left transition-colors"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5 text-[#64748b] shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-[#64748b] shrink-0" />
                    )}
                    {renderFileIcon('file', ext, base, 'w-3.5 h-3.5 shrink-0')}
                    <span className="truncate flex-1 min-w-0 text-[12px]">
                      <span className="font-medium text-[#f1f5f9]">{base}</span>
                      {dir && (
                        <span className="ml-1.5 font-mono text-[11px] text-[#64748b]">{dir}</span>
                      )}
                    </span>
                    <span className="px-1.5 py-0 rounded-full bg-[#161e2b] border border-[#1e2c45] text-[10px] font-mono text-[#93c5fd] tabular-nums shrink-0">
                      {fileGroup.matches.length}
                    </span>
                  </button>

                  {/* Match Rows */}
                  {!isCollapsed && (
                    <ul className="py-0.5">
                      {fileGroup.matches.map((m, idx) => (
                        <li key={`${fileGroup.path}:${m.line}:${m.column}:${idx}`}>
                          <button
                            type="button"
                            onClick={() => onJumpToResult(fileGroup.path, m.line)}
                            data-testid={`repo-search-hit-${fileGroup.relativePath}-${m.line}`}
                            className="w-full px-3 py-1 flex items-baseline gap-2.5 text-left font-mono text-[11.5px] leading-[1.5] hover:bg-[#0069ff]/15 transition-colors group"
                          >
                            <span className="text-[10.5px] text-[#64748b] group-hover:text-[#60a5fa] tabular-nums shrink-0 min-w-[44px] text-right">
                              {m.line}:{m.column}
                            </span>
                            <span className="text-[#cbd5e1] group-hover:text-[#f8fafc] truncate flex-1 min-w-0 whitespace-pre">
                              {renderMatchText(m)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
};
