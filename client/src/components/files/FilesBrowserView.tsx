import React, { useMemo, useState } from 'react';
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
} from 'lucide-react';
import type {
  DiffFileSummary,
  FileEntry,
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
  changedFilesByRelPath,
  changedFilesCount,
  onOpenDiffs,
}) => {
  const [filterQuery, setFilterQuery] = useState('');
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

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
                <FileCode2 className="w-4 h-4 text-[#3b9eff] shrink-0" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className="text-[13px] font-semibold text-[#f1f5f9] truncate"
                      data-testid="file-viewer-name"
                    >
                      {fileData.name}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#0b1017] border border-[#2d3540] text-[10.5px] font-mono uppercase text-[#60a5fa]">
                      {fileData.language || 'text'}
                    </span>
                    {!fileData.isBinary && (
                      <span className="text-[11px] font-mono text-[#94a3b8]">
                        {fileData.lineCount.toLocaleString()} lines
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
              <div className="flex items-center gap-1.5 shrink-0">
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

                {!fileData.isBinary && (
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

                {!fileData.isBinary && (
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
            {fileData.truncated && (
              <div
                data-testid="file-truncated-banner"
                className="px-3.5 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-[11.5px] flex items-center gap-2 shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  Large file ({formatBytes(fileData.size)}): preview truncated to keep the browser
                  responsive.
                </span>
              </div>
            )}

            {/* Binary or Text Body */}
            {fileData.isBinary ? (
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
              </div>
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
                    {codeLines.map((line, i) => (
                      <tr key={i} className="hover:bg-white/[0.03]">
                        <td className="w-[1%] min-w-[48px] select-none text-right pr-3 pl-3 text-[11px] text-[#4b586e] bg-[#0e141d] border-r border-[#1b2330] align-top tabular-nums sticky left-0">
                          {i + 1}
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
                    ))}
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
