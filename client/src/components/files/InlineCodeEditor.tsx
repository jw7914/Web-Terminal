import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Save,
  RotateCcw,
  GitCompareArrows,
  AlertTriangle,
  AlertCircle,
  Loader2,
  Eye,
  Code2,
  RefreshCw,
} from 'lucide-react';
import type { DiffHunk } from '../../types';
import { formatBytes } from '../../utils/format';
import type { UnsavedDiffPreviewResponse } from './featureTypes';

export interface InlineCodeEditorProps {
  filePath: string;
  initialContent: string;
  initialMtimeMs: number | null;
  language?: string;
  saving: boolean;
  saveError: string | null;
  isConflict?: boolean;
  onSave: (content: string, expectedMtimeMs: number | null) => Promise<void> | void;
  onPreviewDiff: (content: string) => Promise<UnsavedDiffPreviewResponse>;
  onClose: () => void;
  className?: string;
}

function detectConflictError(saveError: string | null, isConflict?: boolean): boolean {
  if (isConflict) return true;
  if (!saveError) return false;
  return /\b409\b|conflict|modified externally|changed on disk|out of date/i.test(saveError);
}

function computeCursorLineCol(text: string, selectionStart: number): { line: number; col: number } {
  const before = text.slice(0, selectionStart);
  const lastNewline = before.lastIndexOf('\n');
  let line = 1;
  for (let i = 0; i < before.length; i += 1) {
    if (before.charCodeAt(i) === 10) line += 1;
  }
  const col = lastNewline === -1 ? selectionStart + 1 : selectionStart - lastNewline;
  return { line, col };
}

const InlinePreviewHunks: React.FC<{
  hunks: DiffHunk[];
  rawDiff: string;
}> = ({ hunks, rawDiff }) => {
  if (hunks.length === 0) {
    return (
      <div
        data-testid="inline-editor-diff-empty"
        className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[#94a3b8] gap-2"
      >
        <GitCompareArrows className="w-6 h-6 text-[#64748b]" />
        <p className="text-[13px] font-medium text-[#e2e8f0]">No differences from disk</p>
        <p className="text-[12px] text-[#64748b] max-w-sm">
          {rawDiff.trim()
            ? 'Unified diff contains metadata only.'
            : 'The current editor buffer matches the saved file content.'}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="inline-editor-diff-preview"
      className="flex-1 overflow-auto dark-scroll p-3 space-y-3 bg-[#0b1017]"
    >
      {hunks.map((hunk, hunkIdx) => (
        <div
          key={`${hunk.header}-${hunkIdx}`}
          className="rounded-lg overflow-hidden border border-[#1e2c45] bg-[#0b1017]"
        >
          <div className="px-3 py-1.5 bg-[#161e2b] border-b border-[#1e2c45] flex items-center justify-between gap-2 font-mono text-[11.5px] text-[#7aa2d4]">
            <span className="truncate" title={hunk.header}>
              {hunk.header}
            </span>
            <span className="shrink-0 text-[10px] font-sans font-semibold px-1.5 py-0.5 rounded bg-[#111722] text-[#94a3b8] border border-[#1e2c45]">
              Hunk {hunkIdx + 1} / {hunks.length}
            </span>
          </div>
          <div className="overflow-x-auto dark-scroll">
            <table className="w-full min-w-full border-collapse font-mono text-[12px] leading-[1.55]">
              <tbody>
                {hunk.lines.map((line, lineIdx) => {
                  if (line.type === 'meta') {
                    return (
                      <tr key={lineIdx} className="bg-[#111722] text-[#94a3b8]">
                        <td
                          colSpan={4}
                          className="px-3 py-0.5 text-[11px] italic select-none border-y border-[#1e2c45]"
                        >
                          {line.content}
                        </td>
                      </tr>
                    );
                  }

                  const isAdd = line.type === 'add';
                  const isDel = line.type === 'del';

                  const rowBg = isAdd
                    ? 'bg-[#102c22]/85'
                    : isDel
                      ? 'bg-[#33161d]/85'
                      : 'hover:bg-white/[0.025]';

                  const gutterBg = isAdd
                    ? 'bg-[#153e2f] text-[#4ade80]'
                    : isDel
                      ? 'bg-[#461c26] text-[#fb7185]'
                      : 'bg-[#0e141d] text-[#4b586e]';

                  const textCls = isAdd
                    ? 'text-[#dcfce7]'
                    : isDel
                      ? 'text-[#ffe4e6]'
                      : 'text-[#cbd5e1]';

                  const prefix = isAdd ? '+' : isDel ? '-' : ' ';

                  return (
                    <tr key={lineIdx} className={rowBg}>
                      <td
                        className={`w-[46px] min-w-[46px] select-none text-right pr-2 pl-1.5 text-[11px] tabular-nums border-r border-[#1c2432] ${gutterBg}`}
                      >
                        {line.oldLine ?? ''}
                      </td>
                      <td
                        className={`w-[46px] min-w-[46px] select-none text-right pr-2 pl-1.5 text-[11px] tabular-nums border-r border-[#1c2432] ${gutterBg}`}
                      >
                        {line.newLine ?? ''}
                      </td>
                      <td
                        className={`w-[22px] min-w-[22px] select-none text-center font-semibold ${
                          isAdd ? 'text-[#4ade80]' : isDel ? 'text-[#fb7185]' : 'text-[#475569]'
                        }`}
                      >
                        {prefix}
                      </td>
                      <td className={`w-full pr-4 pl-1 whitespace-pre ${textCls}`}>
                        {line.content || ' '}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
};

export const InlineCodeEditor: React.FC<InlineCodeEditorProps> = ({
  filePath,
  initialContent,
  initialMtimeMs,
  language,
  saving,
  saveError,
  isConflict,
  onSave,
  onPreviewDiff,
  onClose,
  className = '',
}) => {
  const [content, setContent] = useState(initialContent);
  const [previewMode, setPreviewMode] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<UnsavedDiffPreviewResponse | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const prevFilePathRef = useRef(filePath);
  const prevInitialContentRef = useRef(initialContent);
  const previewReqIdRef = useRef(0);

  // Sync editor when switching files or when a save updates initialContent to match
  useEffect(() => {
    const fileChanged = prevFilePathRef.current !== filePath;
    const baselineChanged = prevInitialContentRef.current !== initialContent;

    if (fileChanged) {
      prevFilePathRef.current = filePath;
      prevInitialContentRef.current = initialContent;
      setContent(initialContent);
      setPreviewMode(false);
      setPreviewData(null);
      setPreviewError(null);
      setConfirmExit(false);
      setCursorPos({ line: 1, col: 1 });
      return;
    }

    if (baselineChanged) {
      prevInitialContentRef.current = initialContent;
      if (previewMode) {
        setPreviewMode(false);
        setPreviewData(null);
      }
    }
  }, [filePath, initialContent, previewMode]);

  const isDirty = content !== initialContent;
  const conflictDetected = detectConflictError(saveError, isConflict);

  const lineCount = useMemo(() => {
    if (!content) return 1;
    let count = 1;
    for (let i = 0; i < content.length; i += 1) {
      if (content.charCodeAt(i) === 10) count += 1;
    }
    return count;
  }, [content]);

  const byteSize = useMemo(() => {
    try {
      return new TextEncoder().encode(content).length;
    } catch {
      return content.length;
    }
  }, [content]);

  const lineNumbers = useMemo(() => {
    const arr = new Array<number>(lineCount);
    for (let i = 0; i < lineCount; i += 1) {
      arr[i] = i + 1;
    }
    return arr;
  }, [lineCount]);

  const syncScroll = useCallback(() => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, []);

  const updateCursorFromTarget = useCallback((el: HTMLTextAreaElement) => {
    setCursorPos(computeCursorLineCol(el.value, el.selectionStart ?? 0));
  }, []);

  const loadDiffPreview = useCallback(
    async (buf: string) => {
      const reqId = ++previewReqIdRef.current;
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const res = await onPreviewDiff(buf);
        if (previewReqIdRef.current !== reqId) return;
        setPreviewData(res);
      } catch (err) {
        if (previewReqIdRef.current !== reqId) return;
        setPreviewError(err instanceof Error ? err.message : 'Failed to generate diff preview');
      } finally {
        if (previewReqIdRef.current === reqId) {
          setPreviewLoading(false);
        }
      }
    },
    [onPreviewDiff]
  );

  const handleTogglePreview = useCallback(() => {
    if (previewMode) {
      setPreviewMode(false);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      return;
    }
    setPreviewMode(true);
    setConfirmExit(false);
    void loadDiffPreview(content);
  }, [content, loadDiffPreview, previewMode]);

  const handleSaveClick = useCallback(() => {
    if (saving || (!isDirty && !conflictDetected)) return;
    setConfirmExit(false);
    void onSave(content, initialMtimeMs);
  }, [conflictDetected, content, initialMtimeMs, isDirty, onSave, saving]);

  const handleForceSave = useCallback(() => {
    if (saving) return;
    setConfirmExit(false);
    void onSave(content, null);
  }, [content, onSave, saving]);

  const handleRevert = useCallback(() => {
    if (!isDirty || saving) return;
    setContent(initialContent);
    setPreviewData(null);
    setPreviewError(null);
    setPreviewMode(false);
    setConfirmExit(false);
    setCursorPos({ line: 1, col: 1 });
    window.requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.scrollTop = 0;
        syncScroll();
        textareaRef.current.focus();
      }
    });
  }, [initialContent, isDirty, saving, syncScroll]);

  const handleRequestClose = useCallback(() => {
    if (saving) return;
    if (!isDirty) {
      onClose();
      return;
    }
    setConfirmExit(true);
  }, [isDirty, onClose, saving]);

  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // Cmd/Ctrl + S -> save
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && (isDirty || conflictDetected)) {
          void onSave(content, initialMtimeMs);
        }
        return;
      }

      // Esc -> exit if clean, or prompt if dirty
      if (e.key === 'Escape') {
        e.preventDefault();
        handleRequestClose();
        return;
      }

      // Tab -> insert 2 spaces (Shift+Tab removes up to 2 leading spaces on current line)
      if (e.key === 'Tab') {
        e.preventDefault();
        const el = e.currentTarget;
        const start = el.selectionStart;
        const end = el.selectionEnd;

        if (e.shiftKey && start === end) {
          const lineStart = content.lastIndexOf('\n', start - 1) + 1;
          const linePrefix = content.slice(lineStart, start);
          const removable = linePrefix.startsWith('  ') ? 2 : linePrefix.startsWith(' ') ? 1 : 0;
          if (removable > 0) {
            const nextVal = content.slice(0, lineStart) + content.slice(lineStart + removable);
            const nextPos = Math.max(lineStart, start - removable);
            setContent(nextVal);
            setConfirmExit(false);
            window.requestAnimationFrame(() => {
              el.selectionStart = nextPos;
              el.selectionEnd = nextPos;
              setCursorPos(computeCursorLineCol(nextVal, nextPos));
            });
          }
          return;
        }

        const nextVal = `${content.slice(0, start)}  ${content.slice(end)}`;
        const nextPos = start + 2;
        setContent(nextVal);
        setConfirmExit(false);
        window.requestAnimationFrame(() => {
          el.selectionStart = nextPos;
          el.selectionEnd = nextPos;
          setCursorPos(computeCursorLineCol(nextVal, nextPos));
        });
      }
    },
    [conflictDetected, content, handleRequestClose, initialMtimeMs, isDirty, onSave, saving]
  );

  // Global keyboard handler when in Preview Diff mode (so Cmd+S and Esc still work seamlessly)
  useEffect(() => {
    if (!previewMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveClick();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose, handleSaveClick, previewMode]);

  return (
    <div
      data-testid="inline-code-editor"
      className={`flex-1 flex flex-col min-h-0 min-w-0 bg-[#0b1017] ${className}`}
    >
      {/* Top Action Bar */}
      <div className="px-3 py-2 bg-[#161e2b] border-b border-[#1e2c45] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            data-testid="inline-editor-dirty-indicator"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              isDirty
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isDirty ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400/70'
              }`}
            />
            <span>{isDirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
          </span>

          {language && (
            <span className="px-1.5 py-0.5 rounded bg-[#111722] border border-[#1e2c45] text-[10.5px] font-mono uppercase text-[#60a5fa]">
              {language}
            </span>
          )}

          {previewMode && previewData && !previewLoading && (
            <div className="hidden sm:flex items-center gap-1.5 text-[11px] font-mono">
              <span className="text-[#4ade80]">+{previewData.additions}</span>
              <span className="text-[#fb7185]">-{previewData.deletions}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            onClick={handleTogglePreview}
            disabled={saving}
            data-testid="inline-editor-preview-diff-btn"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
              previewMode
                ? 'bg-[#0069ff]/20 border-[#0080ff]/55 text-[#93c5fd]'
                : 'bg-[#111722] hover:bg-[#1b2433] border-[#1e2c45] text-[#cbd5e1] hover:text-white'
            }`}
          >
            {previewMode ? (
              <>
                <Code2 className="w-3.5 h-3.5" />
                <span>Back to Edit</span>
              </>
            ) : (
              <>
                <GitCompareArrows className="w-3.5 h-3.5" />
                <span>Preview Diff</span>
              </>
            )}
          </button>

          {previewMode && (
            <button
              type="button"
              onClick={() => void loadDiffPreview(content)}
              disabled={previewLoading}
              title="Refresh diff preview"
              aria-label="Refresh diff preview"
              className="p-1.5 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin text-[#0080ff]' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={handleRevert}
            disabled={!isDirty || saving}
            data-testid="inline-editor-revert-btn"
            title="Revert unsaved edits"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[11.5px] font-medium text-[#cbd5e1] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Revert</span>
          </button>

          <button
            type="button"
            onClick={handleSaveClick}
            disabled={!isDirty || saving}
            data-testid="inline-editor-save-btn"
            title="Save changes (Ctrl/Cmd+S)"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold transition-colors shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>{saving ? 'Saving...' : 'Save'}</span>
          </button>

          <button
            type="button"
            onClick={handleRequestClose}
            disabled={saving}
            data-testid="inline-editor-cancel-btn"
            title="Exit edit mode (Esc)"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[11.5px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors disabled:opacity-50"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Cancel / View</span>
          </button>
        </div>
      </div>

      {/* Unsaved Exit Confirmation Banner */}
      {confirmExit && (
        <div
          data-testid="inline-editor-confirm-exit"
          className="px-3.5 py-2 bg-amber-500/15 border-b border-amber-500/35 text-amber-100 text-[12px] flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>You have unsaved changes. Discard edits and return to read-only view?</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmExit(false)}
              className="px-2.5 py-1 rounded-md bg-[#161e2b] hover:bg-[#1e2c45] border border-[#2d3b54] text-[11.5px] text-[#e2e8f0] transition-colors"
            >
              Keep Editing
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="inline-editor-discard-exit-btn"
              className="px-2.5 py-1 rounded-md bg-rose-600/85 hover:bg-rose-500 text-white text-[11.5px] font-semibold transition-colors"
            >
              Discard &amp; Exit
            </button>
          </div>
        </div>
      )}

      {/* Save Error / 409 Conflict Banner */}
      {saveError && (
        <div
          data-testid="inline-editor-save-error"
          className={`px-3.5 py-2 border-b text-[12px] flex flex-wrap items-center justify-between gap-2 shrink-0 ${
            conflictDetected
              ? 'bg-amber-950/55 border-amber-500/40 text-amber-100'
              : 'bg-red-950/55 border-red-500/40 text-red-100'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            {conflictDetected ? (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className="font-semibold text-[12px]">
                {conflictDetected ? 'File Modified on Disk (409 Conflict)' : 'Save Failed'}
              </div>
              <div className="text-[11.5px] opacity-90 break-words">{saveError}</div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleForceSave}
              disabled={saving}
              data-testid="inline-editor-force-save-btn"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-100 text-[11.5px] font-semibold transition-colors disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
              <span>Force Save</span>
            </button>
          </div>
        </div>
      )}

      {/* Editor Body OR Diff Preview */}
      {previewMode ? (
        previewLoading ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0080ff]" />
            <span>Generating unified diff preview...</span>
          </div>
        ) : previewError ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center text-red-400">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="max-w-md">
              <p className="text-[13px] font-semibold text-[#f1f5f9]">Unable to preview diff</p>
              <p className="text-[12px] text-[#94a3b8] mt-1 break-words">{previewError}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadDiffPreview(content)}
                className="px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[12px] font-medium transition-colors"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode(false)}
                className="px-3 py-1.5 rounded-md bg-[#161e2b] hover:bg-[#1e2c45] border border-[#2d3b54] text-[#cbd5e1] text-[12px] font-medium transition-colors"
              >
                Back to Editor
              </button>
            </div>
          </div>
        ) : previewData ? (
          <InlinePreviewHunks hunks={previewData.hunks} rawDiff={previewData.rawDiff} />
        ) : null
      ) : (
        <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden bg-[#0b1017]">
          {/* Synced Line-Number Gutter */}
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="w-14 shrink-0 overflow-hidden select-none bg-[#0e141d] border-r border-[#1b2330] text-right font-mono text-[11px] leading-[1.6] text-[#4b586e] pt-3 pb-8 pr-3 pl-2 tabular-nums"
          >
            {lineNumbers.map((num) => (
              <div
                key={num}
                className={`h-[19.2px] leading-[19.2px] ${
                  num === cursorPos.line ? 'text-[#93c5fd] font-semibold' : ''
                }`}
              >
                {num}
              </div>
            ))}
          </div>

          {/* Code Textarea */}
          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              setConfirmExit(false);
              updateCursorFromTarget(e.target);
            }}
            onScroll={syncScroll}
            onKeyDown={handleTextareaKeyDown}
            onClick={(e) => updateCursorFromTarget(e.currentTarget)}
            onKeyUp={(e) => updateCursorFromTarget(e.currentTarget)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            wrap="off"
            data-testid="inline-editor-textarea"
            aria-label={`Edit ${filePath}`}
            className="flex-1 min-w-0 min-h-0 resize-none bg-[#0b1017] text-[#e2e8f0] caret-[#3b9eff] font-mono text-[12px] leading-[19.2px] py-3 px-3.5 focus:outline-none overflow-auto dark-scroll selection:bg-[#0069ff]/35"
          />
        </div>
      )}

      {/* Subtle Footer Bar */}
      <div className="px-3 py-1 bg-[#111722] border-t border-[#1e2c45] flex items-center justify-between gap-3 text-[11px] font-mono text-[#64748b] shrink-0">
        <div className="flex items-center gap-3 truncate">
          <span className="truncate" title={filePath}>
            {filePath}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0 tabular-nums">
          <span>
            Ln {cursorPos.line}, Col {cursorPos.col}
          </span>
          <span>{lineCount.toLocaleString()} lines</span>
          <span>{formatBytes(byteSize)}</span>
          <span className="hidden sm:inline text-[#475569]">Tab: 2 spaces • Ctrl/⌘S: Save</span>
        </div>
      </div>
    </div>
  );
};
