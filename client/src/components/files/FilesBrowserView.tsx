import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CornerLeftUp,
  Search,
  X,
  Eye,
  EyeOff,
  RefreshCw,
  Copy,
  Check,
  GitCompareArrows,
  FileWarning,
  AlertTriangle,
  FileCode2,
  WrapText,
  FolderOpen,
  AlertCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Code2,
  Radio,
  Image as ImageIcon,
  Film,
  Music,
  Download,
  ZoomIn,
  Minimize2,
} from 'lucide-react';
import { api, ApiError } from '../../api';
import type {
  DiffFileSummary,
  FileEntry,
  FileLintResult,
  FileListResponse,
  FileReadResponse,
} from '../../types';
import { copyTextToClipboard, formatBytes, formatTimestamp } from '../../utils/format';
import {
  getStatusBadgeMeta,
  relativeFromRoot,
  renderFileIcon,
  renderHighlightedLine,
} from './fileUiHelpers';
import { InlineCodeEditor } from './InlineCodeEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { LogTailViewer } from './LogTailViewer';

type FileViewMode = 'source' | 'edit' | 'preview' | 'tail';

const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus']);
const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown']);
const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2] as const;

function formatMediaDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function getNormalizedExt(file: FileReadResponse | null): string {
  if (!file) return '';
  const fromExt = (file.ext || '').trim().toLowerCase().replace(/^\./, '');
  if (fromExt) return fromExt;
  const idx = file.name.lastIndexOf('.');
  return idx > 0 ? file.name.slice(idx + 1).toLowerCase() : '';
}

interface FilesBrowserViewProps {
  isSplitMode?: boolean;
  dirData: FileListResponse | null;
  dirLoading: boolean;
  dirError: string | null;
  showHidden: boolean;
  onToggleShowHidden: () => void;
  onRefreshDir: () => void;
  onNavigateDir: (path: string) => void;
  selectedFilePath: string | null;
  fileData: FileReadResponse | null;
  fileLoading: boolean;
  fileError: string | null;
  onSelectFile: (entry: FileEntry) => void;
  onRetryFile: () => void;
  onFileSaved?: (savedPath: string, content: string, meta: { size: number; mtime: string | number; mtimeMs: number; lineCount: number }) => void;
  highlightLine?: { path: string; line: number; seq: number } | null;
  changedFilesByRelPath: Map<string, DiffFileSummary>;
  changedFilesCount: number;
  onOpenDiffs: (relPath?: string) => void;
}

export const FilesBrowserView: React.FC<FilesBrowserViewProps> = ({
  isSplitMode = false,
  dirData,
  dirLoading,
  dirError,
  showHidden,
  onToggleShowHidden,
  onRefreshDir,
  onNavigateDir,
  selectedFilePath,
  fileData,
  fileLoading,
  fileError,
  onSelectFile,
  onRetryFile,
  onFileSaved,
  highlightLine = null,
  changedFilesByRelPath,
  changedFilesCount,
  onOpenDiffs,
}) => {
  const [filterQuery, setFilterQuery] = useState('');
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Viewer mode & editor/image states
  const [viewMode, setViewMode] = useState<FileViewMode>('source');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);
  const [linting, setLinting] = useState(false);
  const [lintResult, setLintResult] = useState<FileLintResult | null>(null);
  const [savedBadge, setSavedBadge] = useState<{
    validator: string;
    skippedLint?: boolean;
    seq: number;
  } | null>(null);
  const [imageZoomActual, setImageZoomActual] = useState(false);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [mediaPlaybackRate, setMediaPlaybackRate] = useState<number>(1);
  const [mediaLoadError, setMediaLoadError] = useState(false);
  const [mediaRetrySeq, setMediaRetrySeq] = useState(0);

  const lineRowRefs = useRef<Record<number, HTMLTableRowElement | null>>({});
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const fileExt = useMemo(() => getNormalizedExt(fileData), [fileData]);
  const isRasterImage = RASTER_IMAGE_EXTS.has(fileExt);
  const isVideoFile = VIDEO_EXTS.has(fileExt);
  const isAudioFile = AUDIO_EXTS.has(fileExt);
  const isMediaFile = isVideoFile || isAudioFile;
  const isSvg = fileExt === 'svg';
  const isImagePreviewable = isRasterImage || isSvg;
  const isMarkdown = MARKDOWN_EXTS.has(fileExt);
  const isLogFile = fileExt === 'log';
  const isBinaryPreviewable = isRasterImage || isMediaFile;
  const canEdit = Boolean(fileData && !fileData.isBinary && !fileData.truncated && !isBinaryPreviewable);
  const canTail = Boolean(fileData && !fileData.isBinary && !isBinaryPreviewable);

  const handlePlaybackRateChange = useCallback((rate: number) => {
    setMediaPlaybackRate(rate);
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, []);

  // Choose smart default view mode whenever the opened file changes
  const lastOpenedPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (!fileData?.path) return;
    if (lastOpenedPathRef.current === fileData.path) return;
    lastOpenedPathRef.current = fileData.path;

    setSaveError(null);
    setSaveConflict(false);
    setLintResult(null);
    setSavedBadge(null);
    setImageZoomActual(false);
    setImageDims(null);
    setImageLoadError(false);
    setMediaDuration(null);
    setVideoDims(null);
    setMediaPlaybackRate(1);
    setMediaLoadError(false);
    setMediaRetrySeq(0);

    const jumpedHere = Boolean(highlightLine && highlightLine.path === fileData.path);
    if (isBinaryPreviewable) {
      setViewMode('preview');
    } else if (jumpedHere) {
      setViewMode('source');
    } else if (isSvg || isMarkdown) {
      setViewMode('preview');
    } else if (isLogFile && !fileData.isBinary) {
      setViewMode('tail');
    } else {
      setViewMode('source');
    }
  }, [
    fileData?.path,
    fileData?.isBinary,
    isBinaryPreviewable,
    isSvg,
    isMarkdown,
    isLogFile,
    highlightLine,
  ]);

  // When a search result jumps to a line in the currently loaded file, force Source mode and scroll to line
  useEffect(() => {
    if (!highlightLine || !fileData?.path || highlightLine.path !== fileData.path) return;
    if (!isRasterImage && !fileData.isBinary) {
      setViewMode('source');
    }
    const raf = window.requestAnimationFrame(() => {
      const row = lineRowRefs.current[highlightLine.line];
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [highlightLine, fileData?.path, fileData?.isBinary, isRasterImage]);

  // Auto-fade "Linted & saved" badge after 4.5s
  useEffect(() => {
    if (!savedBadge) return;
    const timer = window.setTimeout(() => setSavedBadge(null), 4500);
    return () => window.clearTimeout(timer);
  }, [savedBadge]);

  const handleClearLint = useCallback(() => {
    setLintResult(null);
    setSaveError(null);
    setSaveConflict(false);
    setSavedBadge(null);
  }, []);

  const handleLintFile = useCallback(
    async (nextContent: string) => {
      if (!fileData?.path) return;
      setLinting(true);
      setSaveError(null);
      setSaveConflict(false);
      setSavedBadge(null);
      try {
        const res = await api.lintFile(fileData.path, nextContent);
        setLintResult(res);
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Failed to lint file');
      } finally {
        setLinting(false);
      }
    },
    [fileData?.path]
  );

  const handleSaveFile = useCallback(
    async (
      nextContent: string,
      expectedMtimeMs: number | null,
      opts?: { skipLint?: boolean }
    ) => {
      if (!fileData?.path) return;
      setSaving(true);
      setSaveError(null);
      setSaveConflict(false);
      setSavedBadge(null);
      try {
        const res = await api.writeFile(
          fileData.path,
          nextContent,
          expectedMtimeMs,
          Boolean(opts?.skipLint)
        );
        setLintResult(res.lint ?? null);
        setSavedBadge({
          validator: res.lint?.validator || fileData.language || 'text',
          skippedLint: Boolean(opts?.skipLint && res.lint && !res.lint.ok),
          seq: Date.now(),
        });
        onFileSaved?.(fileData.path, nextContent, {
          size: res.size,
          mtime: res.mtime,
          mtimeMs: res.mtimeMs,
          lineCount: res.lineCount,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setSaveConflict(true);
          setSaveError(
            err.message || 'File was modified on disk since you opened it (409 Conflict).'
          );
        } else if (err instanceof ApiError && err.lint) {
          setLintResult(err.lint);
          setSaveConflict(false);
          setSaveError(null);
        } else {
          setSaveError(err instanceof Error ? err.message : 'Failed to save file');
        }
      } finally {
        setSaving(false);
      }
    },
    [fileData?.path, fileData?.language, onFileSaved]
  );

  const handlePreviewUnsavedDiff = useCallback(
    async (nextContent: string) => {
      if (!fileData?.path) {
        return { additions: 0, deletions: 0, hunks: [], rawDiff: '' };
      }
      return api.previewFileDiff(fileData.path, nextContent);
    },
    [fileData?.path]
  );

  const handleFetchTail = useCallback(
    (offset: number | null) => {
      if (!fileData?.path) {
        return Promise.resolve({
          size: 0,
          offset: 0,
          reset: false,
          truncated: false,
          chunk: '',
        });
      }
      return api.tailFile(fileData.path, offset, 300);
    },
    [fileData?.path]
  );

  const filteredEntries = useMemo(() => {
    const list = dirData?.entries ?? [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q));
  }, [dirData?.entries, filterQuery]);

  const selectedFileRelPath = useMemo(() => {
    if (!fileData?.path || !dirData?.repoRoot) return null;
    return relativeFromRoot(fileData.path, dirData.repoRoot);
  }, [fileData?.path, dirData?.repoRoot]);

  const selectedFileDiffMeta = useMemo(() => {
    if (!selectedFileRelPath) return null;
    return changedFilesByRelPath.get(selectedFileRelPath) ?? null;
  }, [selectedFileRelPath, changedFilesByRelPath]);

  const codeLines = useMemo(() => {
    if (!fileData || fileData.isBinary) return [];
    if (fileData.content === '') return [];
    const split = fileData.content.split(/\r?\n/);
    // If file ends with a trailing newline, avoid rendering an extra phantom empty line at the bottom
    if (split.length > 1 && split[split.length - 1] === '') {
      split.pop();
    }
    return split;
  }, [fileData]);

  const shouldHighlight = codeLines.length <= 3000;

  const handleCopyPath = async () => {
    if (!fileData?.path) return;
    const ok = await copyTextToClipboard(fileData.path);
    if (ok) {
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1500);
    }
  };

  const handleCopyContent = async () => {
    if (!fileData || fileData.isBinary || !fileData.content) return;
    const ok = await copyTextToClipboard(fileData.content);
    if (ok) {
      setCopiedContent(true);
      window.setTimeout(() => setCopiedContent(false), 1500);
    }
  };

  return (
    <div
      className="flex-1 flex flex-col md:flex-row min-h-0 min-w-0 bg-[#0b1017]"
      data-testid="files-browser-view"
    >
      {/* Left: Directory Browser (collapsible for compact split-pane reading) */}
      {!sidebarCollapsed && (
        <aside
          data-testid="files-directory-sidebar"
          className={`w-full h-56 md:h-auto shrink-0 bg-[#121720] border-b md:border-b-0 md:border-r border-[#262e3a] flex flex-col min-h-0 ${
            isSplitMode ? 'md:w-52 xl:w-64' : 'md:w-72 lg:w-80'
          }`}
        >
          {/* Browser Controls */}
          <div className="p-2 border-b border-[#222a36] flex items-center gap-1.5 shrink-0">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Filter files..."
                data-testid="files-filter-input"
                aria-label="Filter files in directory"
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

            <button
              type="button"
              onClick={onToggleShowHidden}
              data-testid="files-toggle-hidden-btn"
              title={showHidden ? 'Hide hidden dotfiles' : 'Show hidden dotfiles'}
              aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
              className={`p-1.5 rounded-md border transition-colors shrink-0 ${
                showHidden
                  ? 'bg-[#0069ff]/20 border-[#0080ff]/45 text-[#60a5fa]'
                  : 'bg-[#0b1017] border-[#262e3a] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1b222e]'
              }`}
            >
              {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={onRefreshDir}
              data-testid="files-refresh-btn"
              title="Refresh directory"
              aria-label="Refresh directory"
              className="p-1.5 rounded-md bg-[#0b1017] border border-[#262e3a] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1b222e] transition-colors shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${dirLoading ? 'animate-spin text-[#3b9eff]' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              data-testid="files-sidebar-collapse-btn"
              title="Collapse file tree"
              aria-label="Collapse file tree"
              className="p-1.5 rounded-md bg-[#0b1017] border border-[#262e3a] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1b222e] transition-colors shrink-0"
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>
          </div>

        {/* Quick Repo Diffs Strip */}
        {dirData?.isRepo && (
          <div className="px-2.5 py-1.5 bg-[#161e2b] border-b border-[#222a36] flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] text-[#94a3b8] truncate">
              <span className="uppercase font-mono font-semibold text-[#60a5fa] mr-1">
                {dirData.vcs}
              </span>
              repo detected
            </span>
            <button
              type="button"
              onClick={() => onOpenDiffs()}
              data-testid="files-open-diffs-badge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#0069ff]/20 hover:bg-[#0069ff]/35 text-[#60a5fa] border border-[#0080ff]/40 transition-colors shrink-0"
            >
              <GitCompareArrows className="w-3 h-3" />
              <span>Open Diffs</span>
              {changedFilesCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0 rounded-full bg-[#0069ff] text-white text-[10px] font-mono">
                  {changedFilesCount}
                </span>
              )}
            </button>
          </div>
        )}

        {/* Directory Listing */}
        <div className="flex-1 overflow-y-auto dark-scroll py-1" data-testid="files-directory-list">
          {dirError ? (
            <div className="p-3 m-2 rounded-lg bg-red-950/50 border border-red-500/35 text-red-200 text-[12px] space-y-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span className="break-words">{dirError}</span>
              </div>
              <button
                type="button"
                onClick={onRefreshDir}
                className="px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-[11px] font-medium text-red-100 transition-colors"
              >
                Retry
              </button>
            </div>
          ) : dirLoading && !dirData ? (
            <div className="p-4 flex items-center justify-center gap-2 text-[12px] text-[#94a3b8]">
              <span className="w-3.5 h-3.5 rounded-full border-2 border-[#0080ff] border-t-transparent animate-spin" />
              <span>Loading directory...</span>
            </div>
          ) : (
            <ul className="space-y-0.5 px-1.5">
              {/* Parent Directory .. */}
              {dirData?.parentPath && !filterQuery && (
                <li>
                  <button
                    type="button"
                    onClick={() => onNavigateDir(dirData.parentPath!)}
                    data-testid="files-parent-dir-row"
                    className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-left text-[12.5px] text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-[#1c2330] transition-colors"
                  >
                    <CornerLeftUp className="w-4 h-4 text-[#64748b] shrink-0" />
                    <span className="font-mono font-medium">..</span>
                    <span className="text-[10.5px] text-[#64748b] ml-auto">Parent</span>
                  </button>
                </li>
              )}

              {filteredEntries.length === 0 ? (
                <li className="px-3 py-8 text-center text-[12px] text-[#64748b]">
                  {filterQuery ? 'No matching files in this folder.' : 'This directory is empty.'}
                </li>
              ) : (
                filteredEntries.map((entry) => {
                  const isSelected = selectedFilePath === entry.path;
                  const relPath =
                    entry.type !== 'dir' && dirData?.repoRoot
                      ? relativeFromRoot(entry.path, dirData.repoRoot)
                      : null;
                  const diffItem = relPath ? changedFilesByRelPath.get(relPath) : undefined;
                  const statusMeta = diffItem ? getStatusBadgeMeta(diffItem.status) : null;

                  return (
                    <li key={entry.path}>
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.type === 'dir') {
                            onNavigateDir(entry.path);
                          } else {
                            onSelectFile(entry);
                          }
                        }}
                        data-testid={`file-entry-${entry.name}`}
                        title={entry.path}
                        className={`w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-left text-[12.5px] transition-colors border ${
                          isSelected
                            ? 'bg-[#0069ff]/20 border-[#0080ff]/55 text-[#f8fafc] font-medium'
                            : 'border-transparent text-[#cbd5e1] hover:bg-[#1b222e] hover:text-[#f8fafc]'
                        } ${entry.isHidden ? 'opacity-75' : ''}`}
                      >
                        {renderFileIcon(entry.type, entry.ext, entry.name, 'w-4 h-4 shrink-0')}
                        <span className="truncate flex-1 min-w-0">
                          {entry.name}
                          {entry.type === 'dir' ? '/' : ''}
                        </span>
                        {statusMeta && (
                          <span
                            title={statusMeta.title}
                            className={`px-1 py-0 rounded text-[9.5px] font-mono font-bold border shrink-0 ${statusMeta.className}`}
                          >
                            {statusMeta.label}
                          </span>
                        )}
                        {entry.type !== 'dir' && (
                          <span className="text-[10.5px] font-mono text-[#64748b] tabular-nums shrink-0">
                            {formatBytes(entry.size)}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          )}
        </div>

        {/* Directory Footer Stats */}
        {dirData && (
          <div className="px-3 py-1.5 border-t border-[#222a36] bg-[#0f141c] text-[10.5px] text-[#64748b] flex items-center justify-between shrink-0">
            <span>
              {filteredEntries.length}
              {filterQuery ? ` / ${dirData.entries.length}` : ''} item
              {filteredEntries.length === 1 ? '' : 's'}
            </span>
            {showHidden && <span className="text-[#60a5fa]">Hidden shown</span>}
          </div>
        )}
        </aside>
      )}

      {/* Right: Code / File Viewer */}
      <section
        className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0b1017]"
        data-testid="file-viewer-pane"
      >
        {!selectedFilePath && !fileData ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[#94a3b8] gap-3 relative">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                data-testid="files-sidebar-expand-btn"
                title="Show file tree"
                className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161c26] hover:bg-[#1f2836] border border-[#2d3540] text-[11.5px] font-medium text-[#60a5fa] transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
                <span>Files</span>
              </button>
            )}
            <div className="w-12 h-12 rounded-xl bg-[#161c26] border border-[#262e3a] flex items-center justify-center text-[#3b9eff]">
              <FolderOpen className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-[14px] font-semibold text-[#e2e8f0]">Select a file to inspect</h3>
              <p className="text-[12px] text-[#64748b] mt-1 max-w-sm">
                Browse directories on the left to view source code, configs, and logs, or switch to
                Diffs to review repository changes.
              </p>
            </div>
          </div>
        ) : fileLoading ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2.5 text-[12.5px] text-[#94a3b8] relative">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                data-testid="files-sidebar-expand-btn"
                title="Show file tree"
                aria-label="Show file tree"
                className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161c26] hover:bg-[#1f2836] border border-[#2d3540] text-[11.5px] font-medium text-[#60a5fa] transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
                <span>Files</span>
              </button>
            )}
            <span className="w-5 h-5 rounded-full border-2 border-[#0080ff] border-t-transparent animate-spin" />
            <span>Loading file...</span>
          </div>
        ) : fileError ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3 relative">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                data-testid="files-sidebar-expand-btn"
                title="Show file tree"
                aria-label="Show file tree"
                className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#161c26] hover:bg-[#1f2836] border border-[#2d3540] text-[11.5px] font-medium text-[#60a5fa] transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
                <span>Files</span>
              </button>
            )}
            <div className="w-11 h-11 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center text-red-400">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="max-w-md">
              <h3 className="text-[14px] font-semibold text-[#f1f5f9]">Unable to read file</h3>
              <p className="text-[12px] text-[#94a3b8] mt-1 break-words">{fileError}</p>
            </div>
            <button
              type="button"
              onClick={onRetryFile}
              className="px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-medium transition-colors"
            >
              Retry
            </button>
          </div>
        ) : fileData ? (
          <>
            {/* File Header */}
            <div className="px-3 py-2 bg-[#161c26] border-b border-[#262e3a] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                {sidebarCollapsed && (
                  <button
                    type="button"
                    onClick={() => setSidebarCollapsed(false)}
                    data-testid="files-sidebar-expand-btn"
                    title="Show file tree"
                    aria-label="Show file tree"
                    className="p-1.5 rounded-md bg-[#0b1017] hover:bg-[#1f2836] border border-[#2d3540] text-[#60a5fa] transition-colors shrink-0"
                  >
                    <PanelLeftOpen className="w-3.5 h-3.5" />
                  </button>
                )}
                {isVideoFile ? (
                  <Film className="w-4 h-4 text-sky-400 shrink-0" />
                ) : isAudioFile ? (
                  <Music className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <FileCode2 className="w-4 h-4 text-[#3b9eff] shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className="text-[13px] font-semibold text-[#f1f5f9] truncate"
                      data-testid="file-viewer-name"
                    >
                      {fileData.name}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#0b1017] border border-[#2d3540] text-[10.5px] font-mono uppercase text-[#60a5fa]">
                      {isMediaFile ? fileExt || 'media' : fileData.language || 'text'}
                    </span>
                    {!fileData.isBinary && !isBinaryPreviewable && (
                      <span className="text-[11px] font-mono text-[#94a3b8]">
                        {fileData.lineCount.toLocaleString()} lines
                      </span>
                    )}
                    {isImagePreviewable && imageDims && (
                      <span
                        data-testid="image-preview-dims"
                        className="text-[11px] font-mono text-[#93c5fd]"
                      >
                        {imageDims.w}×{imageDims.h}
                      </span>
                    )}
                    {isVideoFile && videoDims && (
                      <span
                        data-testid="video-preview-dims"
                        className="text-[11px] font-mono text-[#93c5fd]"
                      >
                        {videoDims.w}×{videoDims.h}
                      </span>
                    )}
                    {isMediaFile && mediaDuration !== null && (
                      <span
                        data-testid="media-preview-duration"
                        className="text-[11px] font-mono text-emerald-300"
                      >
                        {formatMediaDuration(mediaDuration)}
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-[#94a3b8]">
                      {formatBytes(fileData.size)}
                    </span>
                  </div>
                  <div
                    className="text-[11px] font-mono text-[#64748b] truncate"
                    title={`${fileData.path}${fileData.mtime ? ` • Modified ${formatTimestamp(fileData.mtime)}` : ''}`}
                  >
                    {fileData.path}
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {/* Mode Switcher: Preview / Tail / Source / Edit */}
                {!isBinaryPreviewable && !fileData.isBinary && (
                  <div
                    role="group"
                    aria-label="File view mode"
                    data-testid="file-view-mode-switcher"
                    className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] p-0.5"
                  >
                    {(isMarkdown || isSvg) && (
                      <button
                        type="button"
                        onClick={() => setViewMode('preview')}
                        data-testid="file-mode-preview-btn"
                        aria-pressed={viewMode === 'preview'}
                        className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                          viewMode === 'preview'
                            ? 'bg-[#0069ff] text-white shadow-sm'
                            : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                        }`}
                      >
                        <Eye className="w-3 h-3" />
                        <span>Preview</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setViewMode('source')}
                      data-testid="file-mode-source-btn"
                      aria-pressed={viewMode === 'source'}
                      className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        viewMode === 'source'
                          ? 'bg-[#0069ff] text-white shadow-sm'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <Code2 className="w-3 h-3" />
                      <span>Source</span>
                    </button>

                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => {
                          setSaveError(null);
                          setSaveConflict(false);
                          setLintResult(null);
                          setSavedBadge(null);
                          setViewMode('edit');
                        }}
                        data-testid="file-mode-edit-btn"
                        aria-pressed={viewMode === 'edit'}
                        title="Edit file inline"
                        className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                          viewMode === 'edit'
                            ? 'bg-[#0069ff] text-white shadow-sm'
                            : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                        }`}
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit</span>
                      </button>
                    )}

                    {canTail && (
                      <button
                        type="button"
                        onClick={() => setViewMode('tail')}
                        data-testid="file-mode-tail-btn"
                        aria-pressed={viewMode === 'tail'}
                        title="Live tail -f stream"
                        className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                          viewMode === 'tail'
                            ? 'bg-[#0069ff] text-white shadow-sm'
                            : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                        }`}
                      >
                        <Radio className="w-3 h-3" />
                        <span>Tail</span>
                      </button>
                    )}
                  </div>
                )}

                {isImagePreviewable && viewMode === 'preview' && (
                  <div
                    role="group"
                    aria-label="Image zoom"
                    className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setImageZoomActual(false)}
                      data-testid="image-zoom-fit-btn"
                      aria-pressed={!imageZoomActual}
                      className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        !imageZoomActual
                          ? 'bg-[#0069ff] text-white'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <Minimize2 className="w-3 h-3" />
                      <span>Fit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageZoomActual(true)}
                      data-testid="image-zoom-100-btn"
                      aria-pressed={imageZoomActual}
                      className={`h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        imageZoomActual
                          ? 'bg-[#0069ff] text-white'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <ZoomIn className="w-3 h-3" />
                      <span>100%</span>
                    </button>
                  </div>
                )}

                {isMediaFile && (
                  <>
                    <div
                      role="group"
                      aria-label="Playback speed"
                      data-testid="media-playback-rate"
                      className="inline-flex items-center rounded-md bg-[#0b1017] border border-[#2d3540] p-0.5"
                    >
                      {PLAYBACK_RATES.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          onClick={() => handlePlaybackRateChange(rate)}
                          aria-pressed={mediaPlaybackRate === rate}
                          className={`h-6 px-1.5 rounded text-[10.5px] font-mono font-medium transition-colors ${
                            mediaPlaybackRate === rate
                              ? 'bg-[#0069ff] text-white'
                              : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                          }`}
                        >
                          {rate}×
                        </button>
                      ))}
                    </div>

                    <a
                      href={api.getRawFileUrl(fileData.path, true)}
                      download={fileData.name}
                      data-testid="file-media-download-btn"
                      title={`Download ${fileData.name}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold transition-colors shadow-sm"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Download</span>
                    </a>
                  </>
                )}

                {!isMediaFile && (isImagePreviewable || fileData.isBinary) && (
                  <a
                    href={api.getRawFileUrl(fileData.path, true)}
                    download={fileData.name}
                    data-testid="file-download-btn"
                    title={`Download ${fileData.name}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold transition-colors shadow-sm"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Download</span>
                  </a>
                )}

                {selectedFileDiffMeta && selectedFileRelPath && (
                  <button
                    type="button"
                    onClick={() => onOpenDiffs(selectedFileRelPath)}
                    data-testid="file-view-diff-btn"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold transition-colors shadow-sm"
                  >
                    <GitCompareArrows className="w-3.5 h-3.5" />
                    <span>View Diff</span>
                  </button>
                )}

                {!fileData.isBinary && viewMode === 'source' && (
                  <button
                    type="button"
                    onClick={() => setWrapLines((v) => !v)}
                    title={wrapLines ? 'Disable word wrap' : 'Enable word wrap'}
                    className={`p-1.5 rounded-md border transition-colors ${
                      wrapLines
                        ? 'bg-[#0069ff]/20 border-[#0080ff]/45 text-[#60a5fa]'
                        : 'bg-[#1b222e] border-[#2d3540] text-[#94a3b8] hover:text-[#e2e8f0]'
                    }`}
                  >
                    <WrapText className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopyPath()}
                  data-testid="file-copy-path-btn"
                  title="Copy full file path"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[11.5px] text-[#cbd5e1] hover:text-white transition-colors"
                >
                  {copiedPath ? (
                    <Check className="w-3.5 h-3.5 text-[#15cd72]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-[#94a3b8]" />
                  )}
                  <span className={isSplitMode ? 'hidden 2xl:inline' : ''}>
                    {copiedPath ? 'Copied' : 'Copy Path'}
                  </span>
                </button>

                {!fileData.isBinary && !isBinaryPreviewable && (
                  <button
                    type="button"
                    onClick={() => void handleCopyContent()}
                    data-testid="file-copy-content-btn"
                    title="Copy file content"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[11.5px] text-[#cbd5e1] hover:text-white transition-colors"
                  >
                    {copiedContent ? (
                      <Check className="w-3.5 h-3.5 text-[#15cd72]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#94a3b8]" />
                    )}
                    <span className={isSplitMode ? 'hidden xl:inline' : ''}>
                      {copiedContent ? 'Copied' : 'Copy Content'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Truncation Notice */}
            {fileData.truncated && !isBinaryPreviewable && (
              <div
                data-testid="file-truncated-banner"
                className="px-3.5 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-[11.5px] flex items-center gap-2 shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  Large file ({formatBytes(fileData.size)}): preview truncated to keep the browser
                  responsive (inline editing disabled).
                </span>
              </div>
            )}

            {/* Viewer Body: Video / Audio / Image Preview / Markdown Preview / Inline Editor / Live Tail / Binary / Source */}
            {isVideoFile ? (
              <div
                data-testid="file-video-preview"
                className="flex-1 min-h-0 overflow-auto dark-scroll flex flex-col items-center justify-center p-3 sm:p-6 bg-[#070a0f]"
              >
                {mediaLoadError ? (
                  <div className="max-w-md w-full rounded-xl bg-[#141a24] border border-amber-500/35 p-5 text-center space-y-3">
                    <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center mx-auto">
                      <Film className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-[14px] font-semibold text-[#f1f5f9]">
                        Unable to Play Video
                      </h4>
                      <p className="text-[12px] text-[#94a3b8] mt-1">
                        Your browser could not decode <span className="font-mono">{fileData.name}</span>.
                        Download it to open in a local media player.
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2 flex-wrap">
                      <button
                        type="button"
                        data-testid="file-media-retry-btn"
                        onClick={() => {
                          setMediaLoadError(false);
                          setMediaRetrySeq((s) => s + 1);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[#e2e8f0] text-[12.5px] font-medium transition-colors"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-[#3b9eff]" />
                        Retry
                      </button>
                      <a
                        href={api.getRawFileUrl(fileData.path, true)}
                        download={fileData.name}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12.5px] font-semibold transition-colors"
                      >
                        <Download className="w-4 h-4" />
                        Download Video ({formatBytes(fileData.size)})
                      </a>
                    </div>
                  </div>
                ) : (
                  <video
                    key={`${fileData.path}:${mediaRetrySeq}`}
                    ref={videoRef}
                    controls
                    playsInline
                    preload="metadata"
                    src={api.getRawFileUrl(fileData.path)}
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      if (Number.isFinite(el.duration)) {
                        setMediaDuration(el.duration);
                      }
                      if (el.videoWidth > 0 && el.videoHeight > 0) {
                        setVideoDims({ w: el.videoWidth, h: el.videoHeight });
                      }
                      el.playbackRate = mediaPlaybackRate;
                    }}
                    onError={() => setMediaLoadError(true)}
                    className="max-w-full max-h-full w-auto h-auto rounded-lg shadow-2xl shadow-black/70 border border-[#262e3a] bg-black"
                  />
                )}
              </div>
            ) : isAudioFile ? (
              <div
                data-testid="file-audio-preview"
                className="flex-1 min-h-0 overflow-auto dark-scroll flex items-center justify-center p-4 sm:p-8 bg-[#0b1017] bg-[radial-gradient(#1f293b_1px,transparent_1px)] [background-size:20px_20px]"
              >
                <div className="w-full max-w-lg rounded-2xl bg-[#141a24] border border-[#262e3a] shadow-2xl shadow-black/60 p-5 sm:p-6 space-y-5">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#0069ff]/25 to-emerald-500/20 border border-[#0080ff]/40 flex items-center justify-center text-emerald-400 shrink-0 shadow-md">
                      <Music className="w-6 h-6" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-[14.5px] font-semibold text-[#f1f5f9] truncate">
                        {fileData.name}
                      </h4>
                      <div className="mt-1 flex items-center gap-2 flex-wrap text-[11.5px] font-mono text-[#94a3b8]">
                        <span className="px-1.5 py-0.5 rounded bg-[#0b1017] border border-[#2d3540] uppercase text-[10px] text-emerald-300">
                          {fileExt || 'audio'}
                        </span>
                        <span>{formatBytes(fileData.size)}</span>
                        {mediaDuration !== null && (
                          <>
                            <span className="text-[#475569]">•</span>
                            <span className="text-[#93c5fd]">
                              {formatMediaDuration(mediaDuration)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {mediaLoadError ? (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/35 p-3.5 text-[12px] text-amber-200 space-y-2.5">
                      <p>
                        Your browser could not decode this audio stream. Download the file to play
                        it locally.
                      </p>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          data-testid="file-media-retry-btn"
                          onClick={() => {
                            setMediaLoadError(false);
                            setMediaRetrySeq((s) => s + 1);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[#e2e8f0] text-[12px] font-medium transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#3b9eff]" />
                          Retry
                        </button>
                        <a
                          href={api.getRawFileUrl(fileData.path, true)}
                          download={fileData.name}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-semibold transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download Audio
                        </a>
                      </div>
                    </div>
                  ) : (
                    <audio
                      key={`${fileData.path}:${mediaRetrySeq}`}
                      ref={audioRef}
                      controls
                      preload="metadata"
                      src={api.getRawFileUrl(fileData.path)}
                      onLoadedMetadata={(e) => {
                        const el = e.currentTarget;
                        if (Number.isFinite(el.duration)) {
                          setMediaDuration(el.duration);
                        }
                        el.playbackRate = mediaPlaybackRate;
                      }}
                      onError={() => setMediaLoadError(true)}
                      className="w-full"
                    />
                  )}

                  <div className="pt-3 border-t border-[#222b38] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-[11px] text-[#64748b] mr-1">Speed:</span>
                      {PLAYBACK_RATES.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          onClick={() => handlePlaybackRateChange(rate)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-medium border transition-colors ${
                            mediaPlaybackRate === rate
                              ? 'bg-[#0069ff] border-[#3b9eff] text-white'
                              : 'bg-[#0b1017] border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9]'
                          }`}
                        >
                          {rate}×
                        </button>
                      ))}
                    </div>
                    <a
                      href={api.getRawFileUrl(fileData.path, true)}
                      download={fileData.name}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1b222e] hover:bg-[#262f3e] border border-[#2d3540] text-[11.5px] font-medium text-[#cbd5e1] hover:text-white transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 text-[#3b9eff]" />
                      <span>Download</span>
                    </a>
                  </div>
                </div>
              </div>
            ) : isImagePreviewable && viewMode === 'preview' ? (
              <div
                data-testid="file-image-preview"
                className="flex-1 overflow-auto dark-scroll flex items-center justify-center p-6 bg-[#0b1017] bg-[radial-gradient(#263042_1px,transparent_1px)] [background-size:16px_16px]"
              >
                {imageLoadError ? (
                  <div className="flex flex-col items-center gap-2 text-center text-[#94a3b8]">
                    <ImageIcon className="w-8 h-8 text-amber-400" />
                    <p className="text-[13px] font-medium text-[#f1f5f9]">
                      Unable to render image preview
                    </p>
                    <p className="text-[11.5px] text-[#64748b]">{fileData.name}</p>
                  </div>
                ) : (
                  <img
                    src={api.getRawFileUrl(fileData.path)}
                    alt={fileData.name}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setImageDims({ w: img.naturalWidth, h: img.naturalHeight });
                      }
                    }}
                    onError={() => setImageLoadError(true)}
                    className={`rounded-md shadow-xl shadow-black/50 border border-[#263042] ${
                      imageZoomActual ? 'max-w-none' : 'max-w-full max-h-full object-contain'
                    }`}
                  />
                )}
              </div>
            ) : fileData.isBinary ? (
              <div
                data-testid="file-binary-notice"
                className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-[#94a3b8]"
              >
                <div className="w-12 h-12 rounded-xl bg-[#161c26] border border-[#2d3540] flex items-center justify-center text-amber-400">
                  <FileWarning className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="text-[14px] font-semibold text-[#f1f5f9]">Binary File</h4>
                  <p className="text-[12px] text-[#94a3b8] mt-1">
                    {fileData.name} ({formatBytes(fileData.size)}) contains binary data and cannot
                    be rendered as text.
                  </p>
                </div>
                <a
                  href={api.getRawFileUrl(fileData.path, true)}
                  download={fileData.name}
                  data-testid="file-binary-download-btn"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12.5px] font-semibold transition-colors shadow-sm"
                >
                  <Download className="w-4 h-4" />
                  Download File ({formatBytes(fileData.size)})
                </a>
              </div>
            ) : viewMode === 'edit' && canEdit ? (
              <InlineCodeEditor
                filePath={fileData.path}
                initialContent={fileData.content}
                initialMtimeMs={fileData.mtimeMs ?? null}
                language={fileData.language}
                saving={saving}
                saveError={saveError}
                isConflict={saveConflict}
                linting={linting}
                lintResult={lintResult}
                savedBadge={savedBadge}
                onSave={handleSaveFile}
                onLint={handleLintFile}
                onClearLint={handleClearLint}
                onPreviewDiff={handlePreviewUnsavedDiff}
                onClose={() => {
                  setSaveError(null);
                  setSaveConflict(false);
                  setLintResult(null);
                  setSavedBadge(null);
                  setViewMode(isMarkdown || isSvg ? 'preview' : isLogFile ? 'tail' : 'source');
                }}
              />
            ) : viewMode === 'preview' && isMarkdown ? (
              <MarkdownPreview content={fileData.content} filePath={fileData.path} />
            ) : viewMode === 'tail' && canTail ? (
              <LogTailViewer filePath={fileData.path} fetchTail={handleFetchTail} />
            ) : codeLines.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-[12.5px] text-[#64748b] italic">
                Empty file (0 bytes)
              </div>
            ) : (
              <div
                className="flex-1 overflow-auto dark-scroll font-mono text-[12.5px] leading-[1.55]"
                data-testid="file-code-viewer"
              >
                <table className="w-full border-collapse">
                  <tbody>
                    {codeLines.map((line, i) => {
                      const lineNum = i + 1;
                      const isHighlightedLine =
                        highlightLine !== null &&
                        highlightLine.path === fileData.path &&
                        highlightLine.line === lineNum;
                      return (
                        <tr
                          key={i}
                          ref={(el) => {
                            lineRowRefs.current[lineNum] = el;
                          }}
                          data-highlighted={isHighlightedLine ? 'true' : undefined}
                          className={
                            isHighlightedLine
                              ? 'bg-[#0069ff]/25 ring-1 ring-inset ring-[#0080ff]/55'
                              : 'hover:bg-white/[0.03]'
                          }
                        >
                          <td
                            className={`w-[1%] min-w-[48px] select-none text-right pr-3 pl-3 text-[11px] border-r border-[#1b2330] align-top tabular-nums sticky left-0 ${
                              isHighlightedLine
                                ? 'bg-[#0069ff]/35 text-[#93c5fd] font-semibold'
                                : 'text-[#4b586e] bg-[#0e141d]'
                            }`}
                          >
                            {lineNum}
                          </td>
                          <td
                            className={`pl-3.5 pr-4 text-[#e2e8f0] align-top ${
                              wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                            }`}
                          >
                            {shouldHighlight
                              ? renderHighlightedLine(line, fileData.language)
                              : line || ' '}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
};
