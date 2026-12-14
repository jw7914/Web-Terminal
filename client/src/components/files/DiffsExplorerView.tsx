import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  GitBranch,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Columns2,
  AlignJustify,
  Search,
  X,
  FileCode2,
  Copy,
  Check,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  FileWarning,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import type { DiffSummaryResponse, FileDiffResponse } from '../../types';
import { copyTextToClipboard } from '../../utils/format';
import { DiffHunkViewer, type DiffViewMode } from './DiffHunkViewer';
import {
  formatShortDate,
  getStatusBadgeMeta,
  joinPaths,
  splitRelPath,
} from './fileUiHelpers';

interface DiffsExplorerViewProps {
  isActiveView: boolean;
  isSplitMode?: boolean;
  currentPath: string;
  summary: DiffSummaryResponse | null;
  summaryLoading: boolean;
  summaryError: string | null;
  selectedRef: string;
  onSelectRef: (ref: string) => void;
  onRefreshSummary: () => void;
  selectedFile: string | null;
  onSelectFile: (file: string | null) => void;
  fileDiff: FileDiffResponse | null;
  fileDiffLoading: boolean;
  fileDiffError: string | null;
  onRetryFileDiff: () => void;
  onOpenFullFile: (absPath: string) => void;
  onSwitchToFiles: () => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest('.xterm')) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export const DiffsExplorerView: React.FC<DiffsExplorerViewProps> = ({
  isActiveView,
  isSplitMode = false,
  currentPath,
  summary,
  summaryLoading,
  summaryError,
  selectedRef,
  onSelectRef,
  onRefreshSummary,
  selectedFile,
  onSelectFile,
  fileDiff,
  fileDiffLoading,
  fileDiffError,
  onRetryFileDiff,
  onOpenFullFile,
  onSwitchToFiles,
}) => {
  const [viewMode, setViewMode] = useState<DiffViewMode>('unified');
  const [filterQuery, setFilterQuery] = useState('');
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [filesListCollapsed, setFilesListCollapsed] = useState(false);

  const hunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const diffScrollRef = useRef<HTMLDivElement>(null);

  const files = summary?.files ?? [];

  const filteredFiles = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q))
    );
  }, [files, filterQuery]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of files) {
      additions += f.additions || 0;
      deletions += f.deletions || 0;
    }
    return { additions, deletions };
  }, [files]);

  const activeFileIndex = useMemo(() => {
    if (!selectedFile) return -1;
    return filteredFiles.findIndex((f) => f.path === selectedFile);
  }, [filteredFiles, selectedFile]);

  const activeFileMeta = activeFileIndex >= 0 ? filteredFiles[activeFileIndex] : null;
  const hunks = fileDiff?.hunks ?? [];

  // Reset hunk index & scroll top when file changes
  useEffect(() => {
    setActiveHunkIndex(0);
    hunkRefs.current = [];
    if (diffScrollRef.current) {
      diffScrollRef.current.scrollTop = 0;
    }
  }, [selectedFile, selectedRef]);

  const scrollToHunk = useCallback(
    (nextIndex: number) => {
      if (hunks.length === 0) return;
      const clamped = Math.max(0, Math.min(hunks.length - 1, nextIndex));
      setActiveHunkIndex(clamped);
      const el = hunkRefs.current[clamped];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [hunks.length]
  );

  const handlePrevFile = useCallback(() => {
    if (filteredFiles.length === 0) return;
    const prevIdx = activeFileIndex > 0 ? activeFileIndex - 1 : 0;
    onSelectFile(filteredFiles[prevIdx].path);
  }, [filteredFiles, activeFileIndex, onSelectFile]);

  const handleNextFile = useCallback(() => {
    if (filteredFiles.length === 0) return;
    const nextIdx =
      activeFileIndex >= 0 && activeFileIndex < filteredFiles.length - 1
        ? activeFileIndex + 1
        : filteredFiles.length - 1;
    onSelectFile(filteredFiles[nextIdx].path);
  }, [filteredFiles, activeFileIndex, onSelectFile]);

  const handlePrevHunk = useCallback(() => {
    if (hunks.length === 0) return;
    scrollToHunk(activeHunkIndex - 1);
  }, [hunks.length, activeHunkIndex, scrollToHunk]);

  const handleNextHunk = useCallback(() => {
    if (hunks.length === 0) return;
    scrollToHunk(activeHunkIndex + 1);
  }, [hunks.length, activeHunkIndex, scrollToHunk]);

  // Keyboard shortcuts when Diffs view is active and focus is not in an input
  useEffect(() => {
    if (!isActiveView) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;

      if (e.key === ']' || e.key === 'j') {
        if (hunks.length > 0) {
          e.preventDefault();
          scrollToHunk(Math.min(hunks.length - 1, activeHunkIndex + 1));
        }
      } else if (e.key === '[' || e.key === 'k') {
        if (hunks.length > 0) {
          e.preventDefault();
          scrollToHunk(Math.max(0, activeHunkIndex - 1));
        }
      } else if (e.key === 'n') {
        if (filteredFiles.length > 1 && activeFileIndex < filteredFiles.length - 1) {
          e.preventDefault();
          handleNextFile();
        }
      } else if (e.key === 'p') {
        if (filteredFiles.length > 1 && activeFileIndex > 0) {
          e.preventDefault();
          handlePrevFile();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isActiveView,
    hunks.length,
    activeHunkIndex,
    scrollToHunk,
    filteredFiles.length,
    activeFileIndex,
    handleNextFile,
    handlePrevFile,
  ]);

  const handleCopyDiff = async () => {
    if (!fileDiff?.rawDiff) return;
    const ok = await copyTextToClipboard(fileDiff.rawDiff);
    if (ok) {
      setCopiedDiff(true);
      window.setTimeout(() => setCopiedDiff(false), 1500);
    }
  };

  const canOpenFullFile = Boolean(
    summary?.repoRoot && selectedFile && activeFileMeta?.status !== 'D'
  );

  return (
    <div
      className="flex-1 flex flex-col min-h-0 min-w-0 bg-[#0b1017]"
      data-testid="diffs-explorer-view"
    >
      {/* Top Diff Traversal Toolbar */}
      <div className="px-3 py-2 bg-[#161c26] border-b border-[#262e3a] flex flex-wrap items-center justify-between gap-2 shrink-0">
        {/* Left: Files list toggle + VCS Badge + Commit Selector + Refresh */}
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {summary?.repoRoot && files.length > 0 && (
            <button
              type="button"
              onClick={() => setFilesListCollapsed((v) => !v)}
              data-testid="diff-files-sidebar-toggle"
              title={filesListCollapsed ? 'Show changed files list' : 'Hide changed files list'}
              aria-label={
                filesListCollapsed ? 'Show changed files list' : 'Hide changed files list'
              }
              className={`h-7 px-2 rounded-md border inline-flex items-center gap-1.5 text-[11.5px] transition-colors shrink-0 ${
                filesListCollapsed
                  ? 'bg-[#0069ff]/20 border-[#0080ff]/45 text-[#93c5fd]'
                  : 'bg-[#0b1017] border-[#2d3540] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1d2532]'
              }`}
            >
              {filesListCollapsed ? (
                <PanelLeftOpen className="w-3.5 h-3.5" />
              ) : (
                <PanelLeftClose className="w-3.5 h-3.5" />
              )}
              {filesListCollapsed && (
                <span className="font-mono text-[11px]">{files.length}</span>
              )}
            </button>
          )}

          {summary?.vcs && (
            <span
              data-testid="diff-vcs-badge"
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[#0b1017] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0"
            >
              <GitBranch className="w-3.5 h-3.5 text-[#3b9eff]" />
              <span className="uppercase font-mono text-[10px] font-bold text-[#60a5fa]">
                {summary.vcs}
              </span>
              {summary.branch && (
                <span className="font-mono text-[11.5px] text-[#e2e8f0] max-w-[140px] truncate">
                  {summary.branch}
                </span>
              )}
            </span>
          )}

          {/* Commit / Revision Dropdown */}
          {summary?.repoRoot && (
            <select
              value={selectedRef}
              onChange={(e) => onSelectRef(e.target.value)}
              data-testid="diff-ref-select"
              aria-label="Select revision or working tree"
              className={`h-7 px-2.5 rounded-md bg-[#0b1017] hover:bg-[#111824] border border-[#2d3540] focus:border-[#0080ff] focus:outline-none text-[12px] text-[#e2e8f0] font-mono truncate cursor-pointer transition-colors ${
                isSplitMode
                  ? 'max-w-[200px] xl:max-w-[260px]'
                  : 'max-w-[320px] sm:max-w-[380px]'
              }`}
            >
              <option value="" className="bg-[#121720] text-[#f1f5f9]">
                Working Tree (uncommitted)
              </option>
              {(summary.commits ?? []).map((commit) => {
                const msg =
                  commit.message.length > 48
                    ? `${commit.message.slice(0, 48)}…`
                    : commit.message || '(no description)';
                const datePart = formatShortDate(commit.date);
                const wcTag = commit.isWorkingCopy ? ' [@]' : '';
                return (
                  <option
                    key={commit.id}
                    value={commit.id}
                    className="bg-[#121720] text-[#f1f5f9]"
                  >
                    {commit.shortId}
                    {wcTag} — {msg}
                    {datePart ? ` (${datePart})` : ''}
                  </option>
                );
              })}
            </select>
          )}

          <button
            type="button"
            onClick={onRefreshSummary}
            data-testid="diff-refresh-btn"
            title="Refresh diffs"
            aria-label="Refresh diffs"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-[#0b1017] border border-[#2d3540] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1d2532] transition-colors shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${summaryLoading ? 'animate-spin text-[#3b9eff]' : ''}`}
            />
          </button>
        </div>

        {/* Right: Traversal Controls + Unified / Split Toggle */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* File Prev / Next */}
          <div className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] overflow-hidden">
            <button
              type="button"
              onClick={handlePrevFile}
              disabled={filteredFiles.length === 0 || activeFileIndex <= 0}
              data-testid="diff-prev-file-btn"
              title="Previous changed file (p)"
              aria-label="Previous file"
              className="h-7 px-2 inline-flex items-center gap-1 text-[11.5px] text-[#cbd5e1] hover:bg-[#1d2532] hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Prev File</span>
            </button>
            <span
              data-testid="diff-file-counter"
              className="px-2 text-[11px] font-mono text-[#94a3b8] border-x border-[#262e3a] tabular-nums select-none"
            >
              {filteredFiles.length > 0 && activeFileIndex >= 0
                ? `${activeFileIndex + 1} / ${filteredFiles.length}`
                : '0 / 0'}
            </span>
            <button
              type="button"
              onClick={handleNextFile}
              disabled={
                filteredFiles.length === 0 ||
                activeFileIndex < 0 ||
                activeFileIndex >= filteredFiles.length - 1
              }
              data-testid="diff-next-file-btn"
              title="Next changed file (n)"
              aria-label="Next file"
              className="h-7 px-2 inline-flex items-center gap-1 text-[11.5px] text-[#cbd5e1] hover:bg-[#1d2532] hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
            >
              <span className="hidden xl:inline">Next File</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Hunk Prev / Next */}
          <div className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] overflow-hidden">
            <button
              type="button"
              onClick={handlePrevHunk}
              disabled={hunks.length === 0 || activeHunkIndex <= 0}
              data-testid="diff-prev-hunk-btn"
              title="Previous hunk ([ or k)"
              aria-label="Previous hunk"
              className="h-7 px-2 inline-flex items-center gap-1 text-[11.5px] text-[#cbd5e1] hover:bg-[#1d2532] hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
            >
              <ChevronUp className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Prev Hunk</span>
            </button>
            <span
              data-testid="diff-hunk-counter"
              className="px-2 text-[11px] font-mono text-[#94a3b8] border-x border-[#262e3a] tabular-nums select-none"
            >
              {hunks.length > 0 ? `Hunk ${activeHunkIndex + 1}/${hunks.length}` : '0 hunks'}
            </span>
            <button
              type="button"
              onClick={handleNextHunk}
              disabled={hunks.length === 0 || activeHunkIndex >= hunks.length - 1}
              data-testid="diff-next-hunk-btn"
              title="Next hunk (] or j)"
              aria-label="Next hunk"
              className="h-7 px-2 inline-flex items-center gap-1 text-[11.5px] text-[#cbd5e1] hover:bg-[#1d2532] hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
            >
              <span className="hidden xl:inline">Next Hunk</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Unified / Split Segmented Toggle */}
          <div
            role="group"
            aria-label="Diff view mode"
            className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              data-testid="diff-mode-unified"
              aria-pressed={viewMode === 'unified'}
              className={`h-6 px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1 transition-colors ${
                viewMode === 'unified'
                  ? 'bg-[#0069ff] text-white shadow-sm'
                  : 'text-[#94a3b8] hover:text-[#e2e8f0]'
              }`}
            >
              <AlignJustify className="w-3.5 h-3.5" />
              <span>Unified</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('split')}
              data-testid="diff-mode-split"
              aria-pressed={viewMode === 'split'}
              className={`h-6 px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1 transition-colors ${
                viewMode === 'split'
                  ? 'bg-[#0069ff] text-white shadow-sm'
                  : 'text-[#94a3b8] hover:text-[#e2e8f0]'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>Split</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {summaryError ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center text-red-400">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="max-w-md">
            <h3 className="text-[14px] font-semibold text-[#f1f5f9]">Unable to load diffs</h3>
            <p className="text-[12px] text-[#94a3b8] mt-1 break-words">{summaryError}</p>
          </div>
          <button
            type="button"
            onClick={onRefreshSummary}
            className="px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-medium transition-colors"
          >
            Retry
          </button>
        </div>
      ) : summaryLoading && !summary ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2.5 text-[12.5px] text-[#94a3b8]">
          <span className="w-5 h-5 rounded-full border-2 border-[#0080ff] border-t-transparent animate-spin" />
          <span>Inspecting repository changes...</span>
        </div>
      ) : !summary?.repoRoot ? (
        <div
          data-testid="diffs-no-repo-state"
          className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-[#94a3b8]"
        >
          <div className="w-12 h-12 rounded-xl bg-[#161c26] border border-[#262e3a] flex items-center justify-center text-[#64748b]">
            <GitBranch className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[14px] font-semibold text-[#f1f5f9]">
              Not a git or jj repository
            </h3>
            <p className="text-[12px] text-[#94a3b8] mt-1 max-w-md">
              No <span className="font-mono text-[#cbd5e1]">.git</span> or{' '}
              <span className="font-mono text-[#cbd5e1]">.jj</span> repository was found at{' '}
              <span className="font-mono text-[#cbd5e1] break-all">{currentPath || '~'}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={onSwitchToFiles}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-semibold transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Browse Files</span>
          </button>
        </div>
      ) : files.length === 0 ? (
        <div
          data-testid="diffs-clean-state"
          className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-[#94a3b8]"
        >
          <div className="w-12 h-12 rounded-xl bg-[#15cd72]/15 border border-[#15cd72]/35 flex items-center justify-center text-[#4ade80]">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[14px] font-semibold text-[#f1f5f9]">
              {selectedRef ? 'No file changes in this commit' : 'Working tree is clean'}
            </h3>
            <p className="text-[12px] text-[#94a3b8] mt-1 max-w-md">
              {selectedRef
                ? 'This revision has no textual file changes to display.'
                : 'There are no uncommitted modifications. Select a recent commit from the revision dropdown above to traverse history.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col md:flex-row min-h-0 min-w-0">
          {/* Left: Changed Files List (collapsible for compact split-pane reading) */}
          {!filesListCollapsed && (
            <aside
              data-testid="diff-changed-files-sidebar"
              className={`w-full h-52 md:h-auto shrink-0 bg-[#121720] border-b md:border-b-0 md:border-r border-[#262e3a] flex flex-col min-h-0 ${
                isSplitMode ? 'md:w-52 xl:w-60' : 'md:w-72 lg:w-80'
              }`}
            >
            {/* Summary Stats Header */}
            <div className="px-3 py-2 border-b border-[#222a36] bg-[#141a24] flex items-center justify-between gap-2 text-[11.5px] shrink-0">
              <span className="font-semibold text-[#cbd5e1]">
                {files.length} changed file{files.length === 1 ? '' : 's'}
              </span>
              <span className="font-mono text-[11px] flex items-center gap-1.5 tabular-nums">
                <span className="text-[#4ade80]">+{totals.additions}</span>
                <span className="text-[#fb7185]">-{totals.deletions}</span>
              </span>
            </div>

            {/* Filter Box */}
            <div className="p-2 border-b border-[#222a36] shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter changed files..."
                  data-testid="diff-files-filter-input"
                  aria-label="Filter changed files"
                  className="w-full pl-8 pr-6 py-1.5 rounded-md bg-[#0b1017] border border-[#262e3a] focus:border-[#0080ff] focus:outline-none text-[12px] text-[#e2e8f0] placeholder:text-[#64748b] transition-colors"
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    aria-label="Clear filter"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#64748b] hover:text-[#e2e8f0]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* File List */}
            <div
              className="flex-1 overflow-y-auto dark-scroll py-1 px-1.5"
              data-testid="diff-changed-files-list"
            >
              {filteredFiles.length === 0 ? (
                <div className="px-3 py-6 text-center text-[12px] text-[#64748b]">
                  No changed files match &ldquo;{filterQuery}&rdquo;.
                </div>
              ) : (
                <ul className="space-y-0.5">
                  {filteredFiles.map((item) => {
                    const isSelected = item.path === selectedFile;
                    const statusMeta = getStatusBadgeMeta(item.status);
                    const { dir, base } = splitRelPath(item.path);
                    const absPath = summary.repoRoot
                      ? joinPaths(summary.repoRoot, item.path)
                      : null;

                    return (
                      <li key={item.path}>
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectFile(item.path)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectFile(item.path);
                            }
                          }}
                          data-testid={`diff-file-item-${item.path}`}
                          title={item.oldPath ? `${item.oldPath} → ${item.path}` : item.path}
                          className={`group px-2 py-1.5 rounded-md border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[#0069ff]/20 border-[#0080ff]/55 text-[#f8fafc]'
                              : 'border-transparent text-[#cbd5e1] hover:bg-[#1b222e] hover:text-[#f8fafc]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              title={statusMeta.title}
                              className={`w-5 h-5 rounded text-[10px] font-mono font-bold border inline-flex items-center justify-center shrink-0 ${statusMeta.className}`}
                            >
                              {statusMeta.label}
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="text-[12.5px] font-medium truncate leading-tight">
                                {base}
                              </div>
                              {(dir || item.oldPath) && (
                                <div className="text-[10.5px] font-mono text-[#64748b] truncate mt-0.5">
                                  {item.oldPath ? `${item.oldPath} →` : dir}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <span className="font-mono text-[10.5px] tabular-nums flex items-center gap-1">
                                {item.additions > 0 && (
                                  <span className="text-[#4ade80]">+{item.additions}</span>
                                )}
                                {item.deletions > 0 && (
                                  <span className="text-[#fb7185]">-{item.deletions}</span>
                                )}
                              </span>
                              {absPath && item.status !== 'D' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenFullFile(absPath);
                                  }}
                                  title="View full file"
                                  aria-label={`View full file ${item.path}`}
                                  className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-white/10 text-[#94a3b8] hover:text-[#60a5fa] transition-opacity"
                                >
                                  <FileCode2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Keyboard Shortcuts Hint Footer */}
            <div className="px-3 py-1.5 border-t border-[#222a36] bg-[#0f141c] text-[10.5px] text-[#64748b] flex items-center justify-between gap-2 shrink-0">
              <span>
                Hunks: <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">[</kbd>{' '}
                <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">]</kbd> or{' '}
                <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">j</kbd>/
                <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">k</kbd>
              </span>
              <span>
                Files: <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">p</kbd>/
                <kbd className="px-1 rounded bg-[#1b222e] text-[#94a3b8]">n</kbd>
              </span>
            </div>
            </aside>
          )}

          {/* Right: File Diff Viewer */}
          <section
            className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0b1017]"
            data-testid="diff-viewer-pane"
          >
            {!selectedFile ? (
              <div className="flex-1 flex items-center justify-center text-[12.5px] text-[#64748b]">
                Select a changed file on the left to inspect its diff.
              </div>
            ) : (
              <>
                {/* Active Diff File Header */}
                <div className="px-3.5 py-2 bg-[#141a24] border-b border-[#262e3a] flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    {activeFileMeta && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border shrink-0 ${
                          getStatusBadgeMeta(activeFileMeta.status).className
                        }`}
                      >
                        {getStatusBadgeMeta(activeFileMeta.status).label}
                      </span>
                    )}
                    <span
                      className="font-mono text-[12.5px] font-medium text-[#f1f5f9] truncate"
                      data-testid="diff-active-filepath"
                      title={selectedFile}
                    >
                      {selectedFile}
                    </span>
                    {fileDiff && (
                      <span className="font-mono text-[11px] flex items-center gap-1.5 tabular-nums shrink-0">
                        <span className="text-[#4ade80]">+{fileDiff.additions}</span>
                        <span className="text-[#fb7185]">-{fileDiff.deletions}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {canOpenFullFile && summary.repoRoot && (
                      <button
                        type="button"
                        onClick={() => onOpenFullFile(joinPaths(summary.repoRoot!, selectedFile))}
                        data-testid="diff-view-full-file-btn"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[11.5px] font-medium text-[#cbd5e1] hover:text-white transition-colors"
                      >
                        <FileCode2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                        <span>View Full File</span>
                      </button>
                    )}

                    {fileDiff?.rawDiff && (
                      <button
                        type="button"
                        onClick={() => void handleCopyDiff()}
                        data-testid="diff-copy-raw-btn"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[11.5px] text-[#cbd5e1] hover:text-white transition-colors"
                      >
                        {copiedDiff ? (
                          <Check className="w-3.5 h-3.5 text-[#15cd72]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-[#94a3b8]" />
                        )}
                        <span>{copiedDiff ? 'Copied' : 'Copy Diff'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Truncated Warning */}
                {fileDiff?.truncated && (
                  <div className="px-3.5 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-[11.5px] flex items-center gap-2 shrink-0">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Diff output was truncated because the patch is very large.</span>
                  </div>
                )}

                {/* Diff Body */}
                <div ref={diffScrollRef} className="flex-1 overflow-y-auto dark-scroll">
                  {fileDiffLoading ? (
                    <div className="h-full flex flex-col items-center justify-center gap-2.5 text-[12.5px] text-[#94a3b8] p-8">
                      <span className="w-5 h-5 rounded-full border-2 border-[#0080ff] border-t-transparent animate-spin" />
                      <span>Loading diff...</span>
                    </div>
                  ) : fileDiffError ? (
                    <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-3">
                      <AlertCircle className="w-6 h-6 text-red-400" />
                      <p className="text-[12.5px] text-red-200 max-w-md">{fileDiffError}</p>
                      <button
                        type="button"
                        onClick={onRetryFileDiff}
                        className="px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-medium"
                      >
                        Retry
                      </button>
                    </div>
                  ) : fileDiff?.isBinary ? (
                    <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-3 text-[#94a3b8]">
                      <div className="w-12 h-12 rounded-xl bg-[#161c26] border border-[#2d3540] flex items-center justify-center text-amber-400">
                        <FileWarning className="w-6 h-6" />
                      </div>
                      <div>
                        <h4 className="text-[14px] font-semibold text-[#f1f5f9]">
                          Binary file changed
                        </h4>
                        <p className="text-[12px] text-[#94a3b8] mt-1">
                          Textual line diff is unavailable for binary files.
                        </p>
                      </div>
                    </div>
                  ) : fileDiff && hunks.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-2 text-[#94a3b8]">
                      <p className="text-[13px] font-medium text-[#cbd5e1]">
                        No textual line hunks in this diff
                      </p>
                      <p className="text-[12px] text-[#64748b]">
                        The file may be empty, renamed without edits, or have only permission
                        changes.
                      </p>
                    </div>
                  ) : fileDiff ? (
                    <DiffHunkViewer
                      hunks={hunks}
                      viewMode={viewMode}
                      activeHunkIndex={activeHunkIndex}
                      onSelectHunk={setActiveHunkIndex}
                      hunkRefs={hunkRefs}
                    />
                  ) : null}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
