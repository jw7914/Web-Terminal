import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CornerLeftUp,
  ChevronRight,
  FolderSync,
  ArrowRight,
  GitBranch,
  Maximize2,
  PanelRight,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  DiffFileSummary,
  DiffScope,
  DiffSummaryResponse,
  FileDiffResponse,
  FileEntry,
  FileListResponse,
  FileReadResponse,
  VcsBranchesResponse,
  WorkspaceView,
} from '../types';
import { FilesBrowserView } from './files/FilesBrowserView';
import { DiffsExplorerView } from './files/DiffsExplorerView';
import { buildBreadcrumbs } from './files/fileUiHelpers';
import type { DiffModeParam, ExplorerUrlState } from '../utils/urlState';

interface FilesDiffsPanelProps {
  activeView: Exclude<WorkspaceView, 'terminal'>;
  isVisible: boolean;
  isSplitMode: boolean;
  activeSessionCwd: string;
  activeSessionName?: string;
  workspaceRoot?: string | null;
  isMemberSandbox?: boolean;
  initialUrlState?: Partial<ExplorerUrlState>;
  onUrlStateChange?: (state: ExplorerUrlState) => void;
  onChangeView: (view: WorkspaceView) => void;
  onToggleSplitMode: () => void;
  onExpandExplorer: () => void;
  onCloseExplorer: () => void;
}

export const FilesDiffsPanel: React.FC<FilesDiffsPanelProps> = ({
  activeView,
  isVisible,
  isSplitMode,
  activeSessionCwd,
  activeSessionName,
  workspaceRoot = null,
  isMemberSandbox = false,
  initialUrlState,
  onUrlStateChange,
  onChangeView,
  onToggleSplitMode,
  onExpandExplorer,
  onCloseExplorer,
}) => {
  const normalizedWorkspaceRoot = useMemo(() => {
    if (!workspaceRoot) return null;
    const trimmed = workspaceRoot.trim();
    if (!trimmed) return null;
    return trimmed === '/' ? '/' : trimmed.replace(/\/+$/, '');
  }, [workspaceRoot]);

  const isWithinWorkspaceRoot = useCallback(
    (candidate: string | null | undefined): boolean => {
      if (!normalizedWorkspaceRoot) return true;
      if (!candidate) return false;
      const clean = candidate === '/' ? '/' : candidate.replace(/\/+$/, '');
      if (normalizedWorkspaceRoot === '/') return clean.startsWith('/');
      return clean === normalizedWorkspaceRoot || clean.startsWith(`${normalizedWorkspaceRoot}/`);
    },
    [normalizedWorkspaceRoot]
  );

  const initialUrlPath =
    initialUrlState?.path && isWithinWorkspaceRoot(initialUrlState.path)
      ? initialUrlState.path
      : null;
  const initialPath = initialUrlPath || activeSessionCwd || normalizedWorkspaceRoot || '';

  // Navigation path state
  const [currentPath, setCurrentPath] = useState<string>(initialPath);
  const [pathDraft, setPathDraft] = useState<string>(initialPath);
  const initializedFromCwdRef = useRef<boolean>(Boolean(initialPath));

  // Files state
  const [showHidden, setShowHidden] = useState<boolean>(false);
  const [dirData, setDirData] = useState<FileListResponse | null>(null);
  const [dirLoading, setDirLoading] = useState<boolean>(false);
  const [dirError, setDirError] = useState<string | null>(null);

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileData, setFileData] = useState<FileReadResponse | null>(null);
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);

  // Diffs & VCS state
  const [selectedRef, setSelectedRef] = useState<string>(initialUrlState?.ref || '');
  const [diffMode, setDiffMode] = useState<DiffModeParam>(
    initialUrlState?.diffMode === 'split' ? 'split' : 'unified'
  );
  const [diffScope, setDiffScope] = useState<DiffScope>('all');
  const [diffSummary, setDiffSummary] = useState<DiffSummaryResponse | null>(null);
  const [diffSummaryLoading, setDiffSummaryLoading] = useState<boolean>(false);
  const [diffSummaryError, setDiffSummaryError] = useState<string | null>(null);
  const [branchesData, setBranchesData] = useState<VcsBranchesResponse | null>(null);

  // Working-tree changed-file map for Files view badges ("View Diff")
  const [workingFilesMap, setWorkingFilesMap] = useState<Map<string, DiffFileSummary>>(
    () => new Map()
  );

  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [fileDiff, setFileDiff] = useState<FileDiffResponse | null>(null);
  const [fileDiffLoading, setFileDiffLoading] = useState<boolean>(false);
  const [fileDiffError, setFileDiffError] = useState<string | null>(null);

  // Pending file to select after switching to diffs from files view (or restoring from URL)
  const pendingDiffFileRef = useRef<string | null>(
    activeView === 'diffs' && initialUrlState?.file ? initialUrlState.file : null
  );
  const restoredInitialFileRef = useRef<boolean>(false);

  // Request sequence counters to avoid stale responses overwriting fresh ones
  const dirReqSeqRef = useRef(0);
  const fileReqSeqRef = useRef(0);
  const summaryReqSeqRef = useRef(0);
  const branchesReqSeqRef = useRef(0);
  const diffFileReqSeqRef = useRef(0);

  // Initialize currentPath from activeSessionCwd or workspaceRoot once available
  useEffect(() => {
    const preferred = activeSessionCwd || normalizedWorkspaceRoot || '';
    if (!initializedFromCwdRef.current && preferred) {
      initializedFromCwdRef.current = true;
      setCurrentPath(preferred);
      setPathDraft(preferred);
    }
  }, [activeSessionCwd, normalizedWorkspaceRoot]);

  // Fetch directory listing
  const fetchDirectory = useCallback(async (targetPath: string, hidden: boolean) => {
    const reqId = ++dirReqSeqRef.current;
    setDirLoading(true);
    setDirError(null);
    try {
      const data = await api.listFiles(targetPath || undefined, hidden);
      if (dirReqSeqRef.current !== reqId) return;
      setDirData(data);
      setCurrentPath(data.path);
      setPathDraft(data.path);
    } catch (err) {
      if (dirReqSeqRef.current !== reqId) return;
      setDirError(err instanceof Error ? err.message : 'Failed to list directory');
    } finally {
      if (dirReqSeqRef.current === reqId) {
        setDirLoading(false);
      }
    }
  }, []);

  // Fetch file content
  const fetchFileContent = useCallback(async (filePath: string) => {
    const reqId = ++fileReqSeqRef.current;
    setSelectedFilePath(filePath);
    setFileLoading(true);
    setFileError(null);
    try {
      const data = await api.readFile(filePath);
      if (fileReqSeqRef.current !== reqId) return;
      setFileData(data);
    } catch (err) {
      if (fileReqSeqRef.current !== reqId) return;
      setFileData(null);
      setFileError(err instanceof Error ? err.message : 'Failed to read file');
    } finally {
      if (fileReqSeqRef.current === reqId) {
        setFileLoading(false);
      }
    }
  }, []);

  // Fetch diff summary
  const fetchDiffSummary = useCallback(async (targetPath: string, ref: string) => {
    const reqId = ++summaryReqSeqRef.current;
    setDiffSummaryLoading(true);
    setDiffSummaryError(null);
    try {
      const data = await api.getDiffSummary(targetPath || undefined, ref || undefined);
      if (summaryReqSeqRef.current !== reqId) return;
      setDiffSummary(data);

      // Keep working-tree file lookup updated when in working mode
      if (!ref) {
        const nextMap = new Map<string, DiffFileSummary>();
        for (const f of data.files ?? []) {
          nextMap.set(f.path, f);
        }
        setWorkingFilesMap(nextMap);
      }

      // Select appropriate file
      const files = data.files ?? [];
      setSelectedDiffFile((prev) => {
        const pending = pendingDiffFileRef.current;
        if (pending) {
          pendingDiffFileRef.current = null;
          if (files.some((f) => f.path === pending)) {
            return pending;
          }
        }
        if (prev && files.some((f) => f.path === prev)) {
          return prev;
        }
        return files.length > 0 ? files[0].path : null;
      });
    } catch (err) {
      if (summaryReqSeqRef.current !== reqId) return;
      setDiffSummaryError(err instanceof Error ? err.message : 'Failed to load diff summary');
    } finally {
      if (summaryReqSeqRef.current === reqId) {
        setDiffSummaryLoading(false);
      }
    }
  }, []);

  // Fetch VCS branches & capabilities
  const fetchBranches = useCallback(async (targetPath: string) => {
    const reqId = ++branchesReqSeqRef.current;
    try {
      const data = await api.getVcsBranches(targetPath || undefined);
      if (branchesReqSeqRef.current !== reqId) return;
      setBranchesData(data);
    } catch {
      if (branchesReqSeqRef.current !== reqId) return;
      setBranchesData(null);
    }
  }, []);

  // Fetch individual file diff
  const fetchFileDiff = useCallback(
    async (basePath: string, relFile: string, ref: string, scope: DiffScope = 'all') => {
      const reqId = ++diffFileReqSeqRef.current;
      setFileDiffLoading(true);
      setFileDiffError(null);
      try {
        const data = await api.getFileDiff(
          basePath,
          relFile,
          ref || undefined,
          3,
          ref ? 'all' : scope
        );
        if (diffFileReqSeqRef.current !== reqId) return;
        setFileDiff(data);
      } catch (err) {
        if (diffFileReqSeqRef.current !== reqId) return;
        setFileDiff(null);
        setFileDiffError(err instanceof Error ? err.message : 'Failed to load file diff');
      } finally {
        if (diffFileReqSeqRef.current === reqId) {
          setFileDiffLoading(false);
        }
      }
    },
    []
  );

  // Load directory whenever currentPath or showHidden changes
  useEffect(() => {
    void fetchDirectory(currentPath, showHidden);
  }, [currentPath, showHidden, fetchDirectory]);

  // Restore open file from URL once on initial mount when starting in Files view
  useEffect(() => {
    if (restoredInitialFileRef.current) return;
    restoredInitialFileRef.current = true;
    const urlFile = initialUrlState?.file;
    if (activeView === 'files' && urlFile && isWithinWorkspaceRoot(urlFile)) {
      void fetchFileContent(urlFile);
    }
  }, [activeView, initialUrlState?.file, isWithinWorkspaceRoot, fetchFileContent]);

  // Report live Explorer state upstream for URL synchronization
  const activeUrlFile =
    activeView === 'diffs'
      ? selectedDiffFile ?? pendingDiffFileRef.current
      : selectedFilePath;
  useEffect(() => {
    onUrlStateChange?.({
      path: currentPath || null,
      file: activeUrlFile || null,
      ref: selectedRef || null,
      diffMode,
    });
  }, [currentPath, activeUrlFile, selectedRef, diffMode, onUrlStateChange]);

  // Load diff summary & branches whenever currentPath or selectedRef changes
  useEffect(() => {
    void fetchDiffSummary(currentPath, selectedRef);
  }, [currentPath, selectedRef, fetchDiffSummary]);

  useEffect(() => {
    void fetchBranches(currentPath);
  }, [currentPath, fetchBranches]);

  // Load selected file diff whenever selectedDiffFile / selectedRef / diffScope / repoRoot changes
  const diffBasePath = diffSummary?.repoRoot || currentPath;
  useEffect(() => {
    if (!selectedDiffFile || !diffBasePath || !diffSummary?.repoRoot) {
      setFileDiff(null);
      setFileDiffError(null);
      setFileDiffLoading(false);
      return;
    }
    void fetchFileDiff(diffBasePath, selectedDiffFile, selectedRef, diffScope);
  }, [diffBasePath, diffSummary?.repoRoot, selectedDiffFile, selectedRef, diffScope, fetchFileDiff]);

  // Auto-refresh when returning to Files/Diffs from Terminal
  const prevVisibleRef = useRef<boolean>(isVisible);
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isVisible;
    if (!wasVisible && isVisible) {
      void fetchDirectory(currentPath, showHidden);
      void fetchDiffSummary(currentPath, selectedRef);
      void fetchBranches(currentPath);
      if (selectedDiffFile && diffBasePath && diffSummary?.repoRoot) {
        void fetchFileDiff(diffBasePath, selectedDiffFile, selectedRef, diffScope);
      }
    }
  }, [
    isVisible,
    currentPath,
    showHidden,
    selectedRef,
    diffScope,
    selectedDiffFile,
    diffBasePath,
    diffSummary?.repoRoot,
    fetchDirectory,
    fetchDiffSummary,
    fetchBranches,
    fetchFileDiff,
  ]);

  const handleNavigateDir = useCallback((nextPath: string) => {
    const trimmed = nextPath.trim();
    if (!trimmed) return;
    setSelectedRef('');
    setDiffScope('all');
    setCurrentPath(trimmed);
    setPathDraft(trimmed);
  }, []);

  const handleRefreshAllVcs = useCallback(async () => {
    await Promise.all([
      fetchDiffSummary(currentPath, selectedRef),
      fetchBranches(currentPath),
      fetchDirectory(currentPath, showHidden),
    ]);
    if (selectedDiffFile && diffBasePath && diffSummary?.repoRoot) {
      await fetchFileDiff(diffBasePath, selectedDiffFile, selectedRef, diffScope);
    }
  }, [
    currentPath,
    selectedRef,
    showHidden,
    selectedDiffFile,
    diffBasePath,
    diffSummary?.repoRoot,
    diffScope,
    fetchDiffSummary,
    fetchBranches,
    fetchDirectory,
    fetchFileDiff,
  ]);

  const handleFileSaved = useCallback(
    (
      savedPath: string,
      content: string,
      meta: { size: number; mtime: string | number; mtimeMs: number; lineCount: number }
    ) => {
      setFileData((prev) => {
        if (!prev || prev.path !== savedPath) return prev;
        return {
          ...prev,
          content,
          size: meta.size,
          mtime: meta.mtime,
          mtimeMs: meta.mtimeMs,
          lineCount: meta.lineCount,
          truncated: false,
        };
      });
      void fetchDiffSummary(currentPath, selectedRef);
      void fetchDirectory(currentPath, showHidden);
    },
    [currentPath, selectedRef, showHidden, fetchDiffSummary, fetchDirectory]
  );

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathDraft.trim();
    if (!trimmed) return;
    if (trimmed === currentPath) {
      void fetchDirectory(trimmed, showHidden);
      void fetchDiffSummary(trimmed, selectedRef);
    } else {
      handleNavigateDir(trimmed);
    }
  };

  const handleSyncToCwd = () => {
    if (!activeSessionCwd) return;
    if (activeSessionCwd === currentPath) {
      void fetchDirectory(activeSessionCwd, showHidden);
      void fetchDiffSummary(activeSessionCwd, selectedRef);
    } else {
      handleNavigateDir(activeSessionCwd);
    }
  };

  const handleSelectFileEntry = useCallback(
    (entry: FileEntry) => {
      void fetchFileContent(entry.path);
    },
    [fetchFileContent]
  );

  const handleOpenDiffs = useCallback(
    (relPath?: string) => {
      if (relPath) {
        if (selectedRef !== '') {
          pendingDiffFileRef.current = relPath;
          setSelectedRef('');
        } else {
          pendingDiffFileRef.current = null;
          setSelectedDiffFile(relPath);
        }
      }
      onChangeView('diffs');
    },
    [onChangeView, selectedRef]
  );

  const handleOpenFullFile = useCallback(
    (absPath: string) => {
      const lastSlash = absPath.lastIndexOf('/');
      const parentDir = lastSlash > 0 ? absPath.slice(0, lastSlash) : '/';
      if (parentDir && parentDir !== currentPath) {
        setCurrentPath(parentDir);
        setPathDraft(parentDir);
      }
      onChangeView('files');
      void fetchFileContent(absPath);
    },
    [currentPath, onChangeView, fetchFileContent]
  );

  const breadcrumbs = useMemo(() => {
    const raw = buildBreadcrumbs(dirData?.path || currentPath);
    if (!normalizedWorkspaceRoot) return raw;
    const filtered = raw.filter((crumb) => isWithinWorkspaceRoot(crumb.path));
    if (filtered.length === 0) return raw;
    if (isMemberSandbox && filtered[0].path === normalizedWorkspaceRoot) {
      return [{ ...filtered[0], label: 'workspace' }, ...filtered.slice(1)];
    }
    return filtered;
  }, [dirData?.path, currentPath, normalizedWorkspaceRoot, isWithinWorkspaceRoot, isMemberSandbox]);

  const canGoUp = Boolean(dirData?.parentPath && isWithinWorkspaceRoot(dirData.parentPath));

  const cwdDiffers = Boolean(
    activeSessionCwd && currentPath && activeSessionCwd !== currentPath
  );

  return (
    <div
      data-testid="files-diffs-panel"
      data-split={isSplitMode ? 'true' : 'false'}
      className={
        isVisible
          ? 'flex-1 flex flex-col min-h-0 min-w-0 bg-[#0b1017] text-[#e2e8f0] overflow-hidden'
          : 'hidden'
      }
    >
      {/* Shared Explorer Path & Navigation Header */}
      <div className="bg-[#141922] border-b border-[#262e3a] shrink-0">
        {/* Row 1: Up + Editable Path Bar + Sync Terminal CWD + Repo Indicator + Split/Expand/Close */}
        <div className="px-2.5 py-1.5 flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canGoUp}
            onClick={() => canGoUp && dirData?.parentPath && handleNavigateDir(dirData.parentPath)}
            data-testid="explorer-up-btn"
            title={
              canGoUp && dirData?.parentPath
                ? `Go up to ${dirData.parentPath}`
                : isMemberSandbox
                  ? 'At workspace root'
                  : 'At filesystem root'
            }
            aria-label="Go to parent directory"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-[#0b1017] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-[#1e2634] disabled:opacity-35 disabled:pointer-events-none transition-colors shrink-0"
          >
            <CornerLeftUp className="w-3.5 h-3.5" />
          </button>

          <form onSubmit={handlePathSubmit} className="flex-1 flex items-center gap-1 min-w-0">
            <input
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setPathDraft(currentPath);
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              placeholder={isMemberSandbox ? '/workspace' : '/path/to/directory'}
              data-testid="explorer-path-input"
              aria-label="Explorer directory path"
              className="flex-1 min-w-0 h-7 px-2.5 rounded-md bg-[#0b1017] border border-[#2d3540] focus:border-[#0080ff] focus:outline-none font-mono text-[12px] text-[#f1f5f9] placeholder:text-[#64748b] transition-colors"
            />
            <button
              type="submit"
              data-testid="explorer-path-go-btn"
              title="Navigate to path"
              aria-label="Go to path"
              className="h-7 px-2 rounded-md bg-[#1e2634] hover:bg-[#2a3446] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] inline-flex items-center gap-1 transition-colors shrink-0"
            >
              <span className={isSplitMode ? 'hidden xl:inline' : ''}>Go</span>
              <ArrowRight className="w-3 h-3 text-[#60a5fa]" />
            </button>
          </form>

          {activeSessionCwd && (
            <button
              type="button"
              onClick={handleSyncToCwd}
              data-testid="explorer-sync-cwd-btn"
              title={`Sync to active terminal (${activeSessionName || 'console'}): ${activeSessionCwd}`}
              className={`h-7 px-2 rounded-md border text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors shrink-0 ${
                cwdDiffers
                  ? 'bg-[#0069ff]/20 hover:bg-[#0069ff]/30 border-[#0080ff]/50 text-[#93c5fd]'
                  : 'bg-[#0b1017] hover:bg-[#1e2634] border-[#2d3540] text-[#94a3b8] hover:text-[#e2e8f0]'
              }`}
            >
              <FolderSync className="w-3.5 h-3.5 text-[#3b9eff]" />
              <span className={isSplitMode ? 'hidden 2xl:inline' : 'hidden sm:inline'}>
                Sync CWD
              </span>
            </button>
          )}

          {dirData?.isRepo && (
            <button
              type="button"
              onClick={() => onChangeView(activeView === 'diffs' ? 'files' : 'diffs')}
              title={`Repository root: ${dirData.repoRoot}`}
              className={`${
                isSplitMode ? 'hidden 2xl:inline-flex' : 'hidden lg:inline-flex'
              } items-center gap-1.5 h-7 px-2 rounded-md bg-[#0b1017] hover:bg-[#1a2230] border border-[#2d3540] text-[11px] font-mono text-[#cbd5e1] transition-colors shrink-0`}
            >
              <GitBranch className="w-3.5 h-3.5 text-[#3b9eff]" />
              <span className="uppercase text-[#60a5fa] font-semibold">{dirData.vcs}</span>
              {diffSummary?.branch && (
                <span className="max-w-[110px] truncate text-[#cbd5e1]">{diffSummary.branch}</span>
              )}
              {workingFilesMap.size > 0 && (
                <span className="px-1.5 py-0 rounded-full bg-[#0069ff]/25 text-[#93c5fd] text-[10px]">
                  {workingFilesMap.size}
                </span>
              )}
            </button>
          )}

          {/* Split / Expand / Close Split Controls */}
          <div className="h-4 w-px bg-[#262e3a] mx-0.5 shrink-0" />
          {isSplitMode ? (
            <div className="inline-flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onExpandExplorer}
                data-testid="explorer-expand-btn"
                title="Expand Files & Diffs to full width"
                aria-label="Expand Explorer to full width"
                className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-[#0b1017] hover:bg-[#1e2634] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onCloseExplorer}
                data-testid="explorer-close-split-btn"
                title="Close split pane (return to full Terminal)"
                aria-label="Close split pane"
                className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-[#0b1017] hover:bg-red-500/20 border border-[#2d3540] hover:border-red-400/40 text-[#94a3b8] hover:text-red-200 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onToggleSplitMode}
              data-testid="explorer-enter-split-btn"
              title="Open side-by-side split with Terminal"
              aria-label="Split side-by-side with Terminal"
              className="h-7 px-2 rounded-md bg-[#0b1017] hover:bg-[#0069ff]/20 border border-[#2d3540] hover:border-[#0080ff]/50 text-[#cbd5e1] hover:text-[#93c5fd] text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors shrink-0"
            >
              <PanelRight className="w-3.5 h-3.5 text-[#3b9eff]" />
              <span className="hidden sm:inline">Split</span>
            </button>
          )}
        </div>

        {/* Row 2: Clickable Breadcrumb Trail */}
        {breadcrumbs.length > 0 && (
          <nav
            aria-label="Directory breadcrumbs"
            data-testid="explorer-breadcrumbs"
            className="px-3 py-1 bg-[#10151d] border-t border-[#1e2532] flex items-center gap-0.5 overflow-x-auto no-scrollbar text-[11.5px]"
          >
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={crumb.path}>
                  {idx > 0 && (
                    <ChevronRight className="w-3 h-3 text-[#475569] shrink-0 mx-0.5" />
                  )}
                  <button
                    type="button"
                    onClick={() => handleNavigateDir(crumb.path)}
                    data-testid={`breadcrumb-${idx}`}
                    className={`px-1.5 py-0.5 rounded font-mono transition-colors shrink-0 ${
                      isLast
                        ? 'text-[#f1f5f9] font-semibold bg-[#1b2331]'
                        : 'text-[#94a3b8] hover:text-[#60a5fa] hover:bg-[#1a2230]'
                    }`}
                  >
                    {crumb.label}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        )}
      </div>

      {/* Main Active Explorer View */}
      {activeView === 'files' ? (
        <FilesBrowserView
          isSplitMode={isSplitMode}
          dirData={dirData}
          dirLoading={dirLoading}
          dirError={dirError}
          showHidden={showHidden}
          onToggleShowHidden={() => setShowHidden((v) => !v)}
          onRefreshDir={() => {
            void fetchDirectory(currentPath, showHidden);
            void fetchDiffSummary(currentPath, selectedRef);
          }}
          onNavigateDir={handleNavigateDir}
          selectedFilePath={selectedFilePath}
          fileData={fileData}
          fileLoading={fileLoading}
          fileError={fileError}
          onSelectFile={handleSelectFileEntry}
          onRetryFile={() => {
            if (selectedFilePath) void fetchFileContent(selectedFilePath);
          }}
          onFileSaved={handleFileSaved}
          changedFilesByRelPath={workingFilesMap}
          changedFilesCount={workingFilesMap.size}
          onOpenDiffs={handleOpenDiffs}
        />
      ) : (
        <DiffsExplorerView
          isActiveView={isVisible && activeView === 'diffs'}
          isSplitMode={isSplitMode}
          currentPath={currentPath}
          summary={diffSummary}
          summaryLoading={diffSummaryLoading}
          summaryError={diffSummaryError}
          branchesData={branchesData}
          diffScope={diffScope}
          onChangeDiffScope={(nextScope) => setDiffScope(nextScope)}
          selectedRef={selectedRef}
          onSelectRef={(nextRef) => {
            setSelectedRef(nextRef);
            if (nextRef !== '') {
              setDiffScope('all');
            }
          }}
          onRefreshSummary={() => void handleRefreshAllVcs()}
          onRefreshAllVcs={handleRefreshAllVcs}
          selectedFile={selectedDiffFile}
          onSelectFile={(file) => setSelectedDiffFile(file)}
          fileDiff={fileDiff}
          fileDiffLoading={fileDiffLoading}
          fileDiffError={fileDiffError}
          onRetryFileDiff={() => {
            if (selectedDiffFile && diffBasePath) {
              void fetchFileDiff(diffBasePath, selectedDiffFile, selectedRef, diffScope);
            }
          }}
          onOpenFullFile={handleOpenFullFile}
          onSwitchToFiles={() => onChangeView('files')}
          diffViewMode={diffMode}
          onChangeDiffViewMode={setDiffMode}
        />
      )}
    </div>
  );
};
