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
  ArrowDownToLine,
  ArrowUpFromLine,
  Plus,
  Minus,
  RotateCcw,
  GitCommitHorizontal,
  Loader2,
} from 'lucide-react';
import { api } from '../../api';
import type {
  DiffHunk,
  DiffScope,
  DiffSummaryResponse,
  FileDiffResponse,
  VcsBranchesResponse,
  VcsHunkMode,
} from '../../types';
import { copyTextToClipboard } from '../../utils/format';
import { buildHunkPatch, DiffHunkViewer, type DiffViewMode } from './DiffHunkViewer';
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
  branchesData: VcsBranchesResponse | null;
  diffScope: DiffScope;
  onChangeDiffScope: (scope: DiffScope) => void;
  selectedRef: string;
  onSelectRef: (ref: string) => void;
  onRefreshSummary: () => void;
  onRefreshAllVcs: () => Promise<void> | void;
  selectedFile: string | null;
  onSelectFile: (file: string | null) => void;
  fileDiff: FileDiffResponse | null;
  fileDiffLoading: boolean;
  fileDiffError: string | null;
  onRetryFileDiff: () => void;
  onOpenFullFile: (absPath: string) => void;
  onSwitchToFiles: () => void;
  diffViewMode?: DiffViewMode;
  onChangeDiffViewMode?: (mode: DiffViewMode) => void;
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
  branchesData,
  diffScope,
  onChangeDiffScope,
  selectedRef,
  onSelectRef,
  onRefreshSummary,
  onRefreshAllVcs,
  selectedFile,
  onSelectFile,
  fileDiff,
  fileDiffLoading,
  fileDiffError,
  onRetryFileDiff,
  onOpenFullFile,
  onSwitchToFiles,
  diffViewMode,
  onChangeDiffViewMode,
}) => {
  const [internalViewMode, setInternalViewMode] = useState<DiffViewMode>(diffViewMode ?? 'unified');
  const viewMode: DiffViewMode = diffViewMode ?? internalViewMode;
  const setViewMode = useCallback(
    (nextMode: DiffViewMode) => {
      setInternalViewMode(nextMode);
      onChangeDiffViewMode?.(nextMode);
    },
    [onChangeDiffViewMode]
  );
  const [filterQuery, setFilterQuery] = useState('');
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [filesListCollapsed, setFilesListCollapsed] = useState(false);

  // Interactive VCS UI states
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [branchBusy, setBranchBusy] = useState(false);
  const [pullBusy, setPullBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  const [commitBoxOpen, setCommitBoxOpen] = useState(true);
  const [commitMessage, setCommitMessage] = useState('');
  const [stageAllOnCommit, setStageAllOnCommit] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);

  const [busyFilePath, setBusyFilePath] = useState<string | null>(null);
  const [confirmDiscardFile, setConfirmDiscardFile] = useState<string | null>(null);
  const [busyHunkIndex, setBusyHunkIndex] = useState<number | null>(null);

  const [vcsNotice, setVcsNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const hunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const diffScrollRef = useRef<HTMLDivElement>(null);
  const branchMenuRef = useRef<HTMLDivElement>(null);

  const isWorkingMode = selectedRef === '';
  const repoRoot = summary?.repoRoot || branchesData?.repoRoot || null;
  const capabilities = branchesData?.capabilities ?? {
    canStage: false,
    canDiscard: false,
    canBranch: false,
    canCommit: false,
    canPull: false,
    canPush: false,
  };
  const currentBranch = branchesData?.current || summary?.branch || null;
  const localBranches = useMemo(
    () => (branchesData?.branches ?? []).filter((b) => !b.isRemote),
    [branchesData?.branches]
  );
  const remoteBranches = useMemo(
    () => (branchesData?.branches ?? []).filter((b) => b.isRemote),
    [branchesData?.branches]
  );

  // Close branch menu on click outside
  useEffect(() => {
    if (!branchMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [branchMenuOpen]);

  // Auto-dismiss success notices after 5s
  useEffect(() => {
    if (!vcsNotice || vcsNotice.type !== 'success') return;
    const timer = window.setTimeout(() => setVcsNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [vcsNotice]);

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

  // Interactive VCS action handlers
  const handleSwitchOrCreateBranch = async (name: string, create: boolean) => {
    const trimmed = name.trim();
    if (!repoRoot || !trimmed || branchBusy) return;
    setBranchBusy(true);
    setVcsNotice(null);
    try {
      await api.switchBranch(repoRoot, trimmed, create);
      setBranchMenuOpen(false);
      setNewBranchName('');
      setVcsNotice({
        type: 'success',
        text: create
          ? `Created and switched to ${trimmed}`
          : `Switched to ${trimmed}`,
      });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to switch branch',
      });
    } finally {
      setBranchBusy(false);
    }
  };

  const handlePull = async () => {
    if (!repoRoot || pullBusy) return;
    setPullBusy(true);
    setVcsNotice(null);
    try {
      const res = await api.pullRepo(repoRoot);
      const snippet = (res.output || '').trim().split(/\r?\n/)[0] || 'Pulled latest changes';
      setVcsNotice({ type: 'success', text: snippet });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Pull failed',
      });
    } finally {
      setPullBusy(false);
    }
  };

  const handlePush = async () => {
    if (!repoRoot || pushBusy) return;
    setPushBusy(true);
    setVcsNotice(null);
    try {
      const res = await api.pushRepo(repoRoot, currentBranch || undefined);
      const snippet = (res.output || '').trim().split(/\r?\n/)[0] || 'Pushed successfully';
      setVcsNotice({ type: 'success', text: snippet });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Push failed',
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleStageToggle = async (filePath: string, staged: boolean) => {
    if (!repoRoot || busyFilePath) return;
    setBusyFilePath(filePath);
    setVcsNotice(null);
    try {
      if (staged) {
        await api.unstageFile(repoRoot, filePath);
      } else {
        await api.stageFile(repoRoot, filePath);
      }
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update staging state',
      });
    } finally {
      setBusyFilePath(null);
    }
  };

  const handleDiscardFile = async (filePath: string) => {
    if (!repoRoot || busyFilePath) return;
    setBusyFilePath(filePath);
    setConfirmDiscardFile(null);
    setVcsNotice(null);
    try {
      await api.discardFile(repoRoot, filePath);
      setVcsNotice({ type: 'success', text: `Discarded changes in ${filePath}` });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to discard file',
      });
    } finally {
      setBusyFilePath(null);
    }
  };

  const handleHunkAction = async (hunk: DiffHunk, hunkIndex: number, mode: VcsHunkMode) => {
    if (!repoRoot || !selectedFile || busyHunkIndex !== null) return;
    setBusyHunkIndex(hunkIndex);
    setVcsNotice(null);
    try {
      const patch = buildHunkPatch(selectedFile, hunk);
      await api.applyHunkPatch(repoRoot, selectedFile, patch, mode);
      const verb = mode === 'stage' ? 'Staged' : mode === 'unstage' ? 'Unstaged' : 'Discarded';
      setVcsNotice({ type: 'success', text: `${verb} hunk ${hunkIndex + 1} in ${selectedFile}` });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : `Failed to ${mode} hunk`,
      });
    } finally {
      setBusyHunkIndex(null);
    }
  };

  const handleCommit = async () => {
    const trimmed = commitMessage.trim();
    if (!repoRoot || !trimmed || commitBusy) return;
    setCommitBusy(true);
    setVcsNotice(null);
    try {
      const res = await api.commitChanges(
        repoRoot,
        trimmed,
        capabilities.canStage ? stageAllOnCommit : false
      );
      setCommitMessage('');
      setVcsNotice({
        type: 'success',
        text: res.commit ? `Committed ${res.commit}` : 'Changes committed',
      });
      await onRefreshAllVcs();
    } catch (err) {
      setVcsNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Commit failed',
      });
    } finally {
      setCommitBusy(false);
    }
  };

  const canOpenFullFile = Boolean(
    summary?.repoRoot && selectedFile && activeFileMeta?.status !== 'D'
  );
  const canHunkOperate = Boolean(
    isWorkingMode &&
      activeFileMeta &&
      activeFileMeta.status !== '?' &&
      activeFileMeta.status !== 'A' &&
      activeFileMeta.status !== 'D'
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

          {/* VCS Badge / Interactive Branch & Bookmark Switcher */}
          {summary?.vcs && (
            <div className="relative shrink-0" ref={branchMenuRef}>
              {capabilities.canBranch ? (
                <button
                  type="button"
                  onClick={() => setBranchMenuOpen((v) => !v)}
                  data-testid="vcs-branch-switcher-btn"
                  title="Switch or create branch / bookmark"
                  aria-expanded={branchMenuOpen}
                  className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md bg-[#0b1017] hover:bg-[#1a2230] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] transition-colors"
                >
                  <GitBranch className="w-3.5 h-3.5 text-[#3b9eff]" />
                  <span className="uppercase font-mono text-[10px] font-bold text-[#60a5fa]">
                    {summary.vcs}
                  </span>
                  {currentBranch && (
                    <span className="font-mono text-[11.5px] text-[#e2e8f0] max-w-[130px] truncate">
                      {currentBranch}
                    </span>
                  )}
                  <ChevronDown className="w-3 h-3 text-[#94a3b8]" />
                </button>
              ) : (
                <span
                  data-testid="diff-vcs-badge"
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[#0b1017] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0]"
                >
                  <GitBranch className="w-3.5 h-3.5 text-[#3b9eff]" />
                  <span className="uppercase font-mono text-[10px] font-bold text-[#60a5fa]">
                    {summary.vcs}
                  </span>
                  {currentBranch && (
                    <span className="font-mono text-[11.5px] text-[#e2e8f0] max-w-[140px] truncate">
                      {currentBranch}
                    </span>
                  )}
                </span>
              )}

              {branchMenuOpen && (
                <div
                  data-testid="vcs-branch-menu"
                  className="absolute left-0 mt-1.5 w-72 rounded-xl bg-[#161c26] border border-[#2d3540] shadow-2xl shadow-black/60 overflow-hidden z-40"
                >
                  {/* Create new branch/bookmark */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSwitchOrCreateBranch(newBranchName, true);
                    }}
                    className="p-2 bg-[#131822] border-b border-[#242c38] flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      placeholder={
                        summary.vcs === 'jj' ? 'New bookmark name...' : 'New branch name...'
                      }
                      data-testid="vcs-new-branch-input"
                      className="flex-1 min-w-0 h-7 px-2 rounded-md bg-[#0b1017] border border-[#262e3a] focus:border-[#0080ff] focus:outline-none text-[11.5px] font-mono text-[#e2e8f0] placeholder:text-[#64748b]"
                    />
                    <button
                      type="submit"
                      disabled={!newBranchName.trim() || branchBusy}
                      data-testid="vcs-create-branch-btn"
                      className="h-7 px-2.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition-colors"
                    >
                      {branchBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Plus className="w-3 h-3" />
                      )}
                      <span>Create</span>
                    </button>
                  </form>

                  <div className="max-h-60 overflow-y-auto dark-scroll p-1.5 space-y-1">
                    {localBranches.length === 0 && remoteBranches.length === 0 ? (
                      <div className="px-2 py-4 text-center text-[11.5px] text-[#64748b]">
                        No branches found.
                      </div>
                    ) : (
                      <>
                        {localBranches.map((b) => (
                          <button
                            key={`local-${b.name}`}
                            type="button"
                            disabled={branchBusy || b.isCurrent}
                            onClick={() => void handleSwitchOrCreateBranch(b.name, false)}
                            data-testid={`vcs-branch-option-${b.name}`}
                            className={`w-full px-2.5 py-1.5 rounded-md flex items-center justify-between gap-2 text-left text-[12px] font-mono transition-colors ${
                              b.isCurrent
                                ? 'bg-[#0069ff]/20 text-[#93c5fd] font-semibold'
                                : 'text-[#cbd5e1] hover:bg-[#222a38] hover:text-white'
                            }`}
                          >
                            <span className="truncate">{b.name}</span>
                            {b.isCurrent ? (
                              <Check className="w-3.5 h-3.5 text-[#3b9eff] shrink-0" />
                            ) : b.commit ? (
                              <span className="text-[10px] text-[#64748b] shrink-0">
                                {b.commit.slice(0, 7)}
                              </span>
                            ) : null}
                          </button>
                        ))}
                        {remoteBranches.length > 0 && (
                          <>
                            <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#64748b]">
                              Remote
                            </div>
                            {remoteBranches.slice(0, 15).map((b) => (
                              <button
                                key={`remote-${b.name}`}
                                type="button"
                                disabled={branchBusy}
                                onClick={() => void handleSwitchOrCreateBranch(b.name, false)}
                                className="w-full px-2.5 py-1 rounded-md flex items-center justify-between gap-2 text-left text-[11.5px] font-mono text-[#94a3b8] hover:bg-[#222a38] hover:text-[#e2e8f0] transition-colors"
                              >
                                <span className="truncate">{b.name}</span>
                                {b.commit && (
                                  <span className="text-[10px] text-[#64748b] shrink-0">
                                    {b.commit.slice(0, 7)}
                                  </span>
                                )}
                              </button>
                            ))}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Pull & Push buttons (working mode) */}
          {summary?.repoRoot && isWorkingMode && (capabilities.canPull || capabilities.canPush) && (
            <div className="inline-flex items-center gap-1 shrink-0">
              {capabilities.canPull && (
                <button
                  type="button"
                  disabled={pullBusy || pushBusy}
                  onClick={() => void handlePull()}
                  data-testid="vcs-pull-btn"
                  title="Pull / fetch remote changes"
                  className="h-7 px-2 rounded-md bg-[#0b1017] hover:bg-[#1d2532] border border-[#2d3540] text-[11.5px] text-[#cbd5e1] hover:text-white inline-flex items-center gap-1 disabled:opacity-45 transition-colors"
                >
                  {pullBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3b9eff]" />
                  ) : (
                    <ArrowDownToLine className="w-3.5 h-3.5 text-[#3b9eff]" />
                  )}
                  <span className={isSplitMode ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
                    Pull
                  </span>
                </button>
              )}
              {capabilities.canPush && (
                <button
                  type="button"
                  disabled={pushBusy || pullBusy}
                  onClick={() => void handlePush()}
                  data-testid="vcs-push-btn"
                  title="Push current branch / bookmark"
                  className="h-7 px-2 rounded-md bg-[#0b1017] hover:bg-[#1d2532] border border-[#2d3540] text-[11.5px] text-[#cbd5e1] hover:text-white inline-flex items-center gap-1 disabled:opacity-45 transition-colors"
                >
                  {pushBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3b9eff]" />
                  ) : (
                    <ArrowUpFromLine className="w-3.5 h-3.5 text-[#3b9eff]" />
                  )}
                  <span className={isSplitMode ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
                    Push
                  </span>
                </button>
              )}
            </div>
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

          {/* Scope Filter Pill (All | Staged | Unstaged) when staging is supported */}
          {summary?.repoRoot && isWorkingMode && capabilities.canStage && (
            <div
              role="group"
              aria-label="Diff scope"
              className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] p-0.5"
            >
              {(['all', 'staged', 'unstaged'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => onChangeDiffScope(scope)}
                  data-testid={`diff-scope-${scope}`}
                  aria-pressed={diffScope === scope}
                  className={`h-6 px-2 rounded text-[11px] font-medium capitalize transition-colors ${
                    diffScope === scope
                      ? 'bg-[#0069ff] text-white shadow-sm'
                      : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                  }`}
                >
                  {scope}
                </button>
              ))}
            </div>
          )}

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

      {/* Interactive VCS Action Feedback Toast / Banner */}
      {vcsNotice && (
        <div
          data-testid="vcs-action-notice"
          className={`px-3 py-1.5 border-b text-[11.5px] flex items-center justify-between gap-2 shrink-0 ${
            vcsNotice.type === 'error'
              ? 'bg-red-950/75 border-red-500/40 text-red-200'
              : 'bg-emerald-950/60 border-emerald-500/35 text-emerald-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0 truncate">
            {vcsNotice.type === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#15cd72] shrink-0" />
            )}
            <span className="truncate">{vcsNotice.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setVcsNotice(null)}
            aria-label="Dismiss notification"
            className="p-0.5 rounded hover:bg-white/10 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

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

            {/* Compact Commit Composer (Working Tree mode) */}
            {isWorkingMode && capabilities.canCommit && (
              <div
                data-testid="vcs-commit-box"
                className="border-b border-[#222a36] bg-[#131822] shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setCommitBoxOpen((v) => !v)}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-[11px] font-semibold text-[#cbd5e1] hover:bg-[#1a2230] transition-colors"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <GitCommitHorizontal className="w-3.5 h-3.5 text-[#3b9eff]" />
                    <span>Commit Changes</span>
                  </span>
                  {commitBoxOpen ? (
                    <ChevronUp className="w-3.5 h-3.5 text-[#64748b]" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[#64748b]" />
                  )}
                </button>
                {commitBoxOpen && (
                  <div className="px-2.5 pb-2.5 space-y-1.5">
                    <textarea
                      rows={2}
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                          e.preventDefault();
                          void handleCommit();
                        }
                      }}
                      placeholder="Commit message (Ctrl/Cmd+Enter)..."
                      data-testid="vcs-commit-message"
                      className="w-full px-2 py-1.5 rounded-md bg-[#0b1017] border border-[#262e3a] focus:border-[#0080ff] focus:outline-none text-[11.5px] text-[#e2e8f0] placeholder:text-[#64748b] resize-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      {capabilities.canStage ? (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[#94a3b8] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={stageAllOnCommit}
                            onChange={(e) => setStageAllOnCommit(e.target.checked)}
                            data-testid="vcs-stage-all-checkbox"
                            className="rounded border-[#2d3540] bg-[#0b1017] text-[#0069ff] focus:ring-0"
                          />
                          <span>Stage all</span>
                        </label>
                      ) : (
                        <span className="text-[10.5px] text-[#64748b] font-mono">
                          {summary.vcs} working copy
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={!commitMessage.trim() || commitBusy}
                        onClick={() => void handleCommit()}
                        data-testid="vcs-commit-btn"
                        className="px-2.5 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] disabled:opacity-40 text-white text-[11.5px] font-semibold inline-flex items-center gap-1 transition-colors"
                      >
                        {commitBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Check className="w-3 h-3" />
                        )}
                        <span>Commit</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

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
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[12.5px] font-medium truncate leading-tight">
                                  {base}
                                </span>
                                {item.staged && (
                                  <span
                                    title="Staged"
                                    className="px-1 py-0 rounded text-[9px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 shrink-0"
                                  >
                                    S
                                  </span>
                                )}
                              </div>
                              {(dir || item.oldPath) && (
                                <div className="text-[10.5px] font-mono text-[#64748b] truncate mt-0.5">
                                  {item.oldPath ? `${item.oldPath} →` : dir}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <span className="font-mono text-[10.5px] tabular-nums flex items-center gap-1 mr-0.5">
                                {item.additions > 0 && (
                                  <span className="text-[#4ade80]">+{item.additions}</span>
                                )}
                                {item.deletions > 0 && (
                                  <span className="text-[#fb7185]">-{item.deletions}</span>
                                )}
                              </span>

                              {/* Per-file Stage/Unstage & Discard in working mode */}
                              {isWorkingMode && capabilities.canStage && (
                                <button
                                  type="button"
                                  disabled={busyFilePath === item.path}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleStageToggle(item.path, Boolean(item.staged));
                                  }}
                                  data-testid={`diff-file-stage-btn-${item.path}`}
                                  title={item.staged ? 'Unstage file' : 'Stage file'}
                                  aria-label={
                                    item.staged ? `Unstage ${item.path}` : `Stage ${item.path}`
                                  }
                                  className="p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-white/10 text-[#94a3b8] hover:text-emerald-300 transition-opacity disabled:opacity-40"
                                >
                                  {item.staged ? (
                                    <Minus className="w-3.5 h-3.5" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}

                              {isWorkingMode && capabilities.canDiscard && (
                                confirmDiscardFile === item.path ? (
                                  <span
                                    className="inline-flex items-center gap-0.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      disabled={busyFilePath === item.path}
                                      onClick={() => void handleDiscardFile(item.path)}
                                      data-testid={`diff-file-discard-confirm-${item.path}`}
                                      className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-[10px] font-semibold text-white"
                                    >
                                      Discard?
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDiscardFile(null)}
                                      aria-label="Cancel discard"
                                      className="p-0.5 rounded hover:bg-white/10 text-[#94a3b8]"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyFilePath === item.path}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDiscardFile(item.path);
                                    }}
                                    data-testid={`diff-file-discard-btn-${item.path}`}
                                    title="Discard file changes"
                                    aria-label={`Discard ${item.path}`}
                                    className="p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-rose-500/20 text-[#94a3b8] hover:text-rose-300 transition-opacity disabled:opacity-40"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  </button>
                                )
                              )}

                              {absPath && item.status !== 'D' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenFullFile(absPath);
                                  }}
                                  title="View full file"
                                  aria-label={`View full file ${item.path}`}
                                  className="p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-white/10 text-[#94a3b8] hover:text-[#60a5fa] transition-opacity"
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

                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    {isWorkingMode && activeFileMeta && capabilities.canStage && (
                      <button
                        type="button"
                        disabled={busyFilePath === selectedFile}
                        onClick={() =>
                          void handleStageToggle(selectedFile, Boolean(activeFileMeta.staged))
                        }
                        data-testid="diff-header-stage-btn"
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11.5px] font-medium transition-colors disabled:opacity-45 ${
                          activeFileMeta.staged
                            ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/35 text-amber-300'
                            : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/35 text-emerald-300'
                        }`}
                      >
                        {activeFileMeta.staged ? (
                          <Minus className="w-3.5 h-3.5" />
                        ) : (
                          <Plus className="w-3.5 h-3.5" />
                        )}
                        <span>{activeFileMeta.staged ? 'Unstage' : 'Stage'}</span>
                      </button>
                    )}

                    {isWorkingMode &&
                      activeFileMeta &&
                      capabilities.canDiscard &&
                      (confirmDiscardFile === selectedFile ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busyFilePath === selectedFile}
                            onClick={() => void handleDiscardFile(selectedFile)}
                            data-testid="diff-header-discard-confirm"
                            className="px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11.5px] font-semibold transition-colors"
                          >
                            Confirm Discard
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDiscardFile(null)}
                            aria-label="Cancel discard"
                            className="p-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] text-[#94a3b8]"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyFilePath === selectedFile}
                          onClick={() => setConfirmDiscardFile(selectedFile)}
                          data-testid="diff-header-discard-btn"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-[11.5px] font-medium text-rose-300 transition-colors disabled:opacity-45"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Discard</span>
                        </button>
                      ))}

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
                      canStageHunk={canHunkOperate && capabilities.canStage}
                      canDiscardHunk={canHunkOperate && capabilities.canDiscard}
                      diffScope={diffScope}
                      busyHunkIndex={busyHunkIndex}
                      onHunkAction={(hunk, idx, mode) => void handleHunkAction(hunk, idx, mode)}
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
