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
  ShieldCheck,
  CheckCircle2,
} from 'lucide-react';
import type { DiffHunk } from '../../types';
import { formatBytes } from '../../utils/format';
import type { FileLintResult, UnsavedDiffPreviewResponse } from './featureTypes';
import {
  isHighlightableLanguage,
  renderHighlightedLine,
  resolveHighlightLanguage,
} from './fileUiHelpers';

const MAX_HIGHLIGHT_LINES = 5000;

const SHARED_EDITOR_METRICS: React.CSSProperties = {
  tabSize: 2,
  MozTabSize: 2,
  whiteSpace: 'pre',
  wordBreak: 'normal',
  overflowWrap: 'normal',
  letterSpacing: '0px',
  fontVariantLigatures: 'none',
  boxSizing: 'border-box',
  margin: 0,
  border: 0,
} as React.CSSProperties;

export interface InlineCodeEditorProps {
  filePath: string;
  initialContent: string;
  initialMtimeMs: number | null;
  language?: string;
  saving: boolean;
  saveError: string | null;
  isConflict?: boolean;
  linting?: boolean;
  lintResult?: FileLintResult | null;
  savedBadge?: { validator: string; skippedLint?: boolean; seq: number } | null;
  onSave: (
    content: string,
    expectedMtimeMs: number | null,
    opts?: { skipLint?: boolean }
  ) => Promise<void> | void;
  onLint?: (content: string) => Promise<void> | void;
  onClearLint?: () => void;
  onPreviewDiff: (content: string) => Promise<UnsavedDiffPreviewResponse>;
  onClose: () => void;
  className?: string;
}

function computeOffsetForLineCol(text: string, targetLine: number, targetCol = 1): number {
  const safeLine = Math.max(1, targetLine);
  const safeCol = Math.max(1, targetCol);
  let line = 1;
  let idx = 0;
  while (idx < text.length && line < safeLine) {
    if (text.charCodeAt(idx) === 10) {
      line += 1;
    }
    idx += 1;
  }
  let lineEnd = text.indexOf('\n', idx);
  if (lineEnd === -1) lineEnd = text.length;
  return Math.min(lineEnd, idx + (safeCol - 1));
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
  linting = false,
  lintResult = null,
  savedBadge = null,
  onSave,
  onLint,
  onClearLint,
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
  const highlightRef = useRef<HTMLPreElement | null>(null);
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

  const resolvedLanguage = useMemo(
    () => resolveHighlightLanguage(language, filePath),
    [language, filePath]
  );

  const normalizedLines = useMemo(
    () => content.replace(/\r\n?/g, '\n').split('\n'),
    [content]
  );

  const lineCount = normalizedLines.length;
  const shouldHighlight =
    lineCount <= MAX_HIGHLIGHT_LINES && isHighlightableLanguage(resolvedLanguage);

  const highlightedNodes = useMemo(() => {
    if (!shouldHighlight) {
      const normalized = content.replace(/\r\n?/g, '\n');
      return normalized.endsWith('\n') || normalized === '' ? `${normalized}\u200b` : normalized;
    }
    const total = normalizedLines.length;
    return normalizedLines.map((line, i) => (
      <React.Fragment key={i}>
        {renderHighlightedLine(line, resolvedLanguage, { emptyFallback: '' })}
        {i < total - 1 ? '\n' : line === '' ? '\u200b' : ''}
      </React.Fragment>
    ));
  }, [content, normalizedLines, resolvedLanguage, shouldHighlight]);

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

  const errorLineSet = useMemo(() => {
    const set = new Set<number>();
    if (lintResult && !lintResult.ok) {
      for (const issue of lintResult.errors) {
        if (typeof issue.line === 'number' && issue.line > 0) {
          set.add(issue.line);
        }
      }
    }
    return set;
  }, [lintResult]);

  const warningLineSet = useMemo(() => {
    const set = new Set<number>();
    if (lintResult) {
      for (const issue of lintResult.warnings) {
        if (typeof issue.line === 'number' && issue.line > 0 && !errorLineSet.has(issue.line)) {
          set.add(issue.line);
        }
      }
    }
    return set;
  }, [lintResult, errorLineSet]);

  const syncScroll = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (gutterRef.current) {
      gutterRef.current.scrollTop = textarea.scrollTop;
    }
    if (highlightRef.current) {
      highlightRef.current.scrollTop = textarea.scrollTop;
      highlightRef.current.scrollLeft = textarea.scrollLeft;
    }
  }, []);

  // Re-sync scroll offsets whenever content updates or returning from diff preview
  useEffect(() => {
    if (!previewMode) {
      syncScroll();
    }
  }, [content, previewMode, syncScroll]);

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
    void onSave(content, initialMtimeMs, { skipLint: false });
  }, [conflictDetected, content, initialMtimeMs, isDirty, onSave, saving]);

  const handleForceSave = useCallback(() => {
    if (saving) return;
    setConfirmExit(false);
    void onSave(content, null, { skipLint: false });
  }, [content, onSave, saving]);

  const handleSaveAnyway = useCallback(() => {
    if (saving || (lintResult && !lintResult.allowedFormat)) return;
    setConfirmExit(false);
    void onSave(content, initialMtimeMs, { skipLint: true });
  }, [content, initialMtimeMs, lintResult, onSave, saving]);

  const handleLintClick = useCallback(() => {
    if (!onLint || linting || saving) return;
    void onLint(content);
  }, [content, linting, onLint, saving]);

  const jumpToLineCol = useCallback(
    (line: number, column?: number | null) => {
      const targetLine = Math.max(1, Math.min(lineCount, line));
      const targetCol = Math.max(1, column ?? 1);
      const offset = computeOffsetForLineCol(content, targetLine, targetCol);

      const applyJump = () => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.selectionStart = offset;
        el.selectionEnd = offset;
        el.scrollTop = Math.max(0, (targetLine - 4) * 20);
        setCursorPos({ line: targetLine, col: targetCol });
        syncScroll();
      };

      if (previewMode) {
        setPreviewMode(false);
        window.requestAnimationFrame(applyJump);
      } else {
        applyJump();
      }
    },
    [content, lineCount, previewMode, syncScroll]
  );

  const handleRevert = useCallback(() => {
    if (!isDirty || saving) return;
    setContent(initialContent);
    setPreviewData(null);
    setPreviewError(null);
    setPreviewMode(false);
    setConfirmExit(false);
    setCursorPos({ line: 1, col: 1 });
    onClearLint?.();
    window.requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.scrollTop = 0;
        textareaRef.current.scrollLeft = 0;
        syncScroll();
        textareaRef.current.focus();
      }
    });
  }, [initialContent, isDirty, onClearLint, saving, syncScroll]);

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
            onClearLint?.();
            window.requestAnimationFrame(() => {
              el.selectionStart = nextPos;
              el.selectionEnd = nextPos;
              setCursorPos(computeCursorLineCol(nextVal, nextPos));
              syncScroll();
            });
          }
          return;
        }

        const nextVal = `${content.slice(0, start)}  ${content.slice(end)}`;
        const nextPos = start + 2;
        setContent(nextVal);
        setConfirmExit(false);
        onClearLint?.();
        window.requestAnimationFrame(() => {
          el.selectionStart = nextPos;
          el.selectionEnd = nextPos;
          setCursorPos(computeCursorLineCol(nextVal, nextPos));
          syncScroll();
        });
      }
    },
    [
      conflictDetected,
      content,
      handleRequestClose,
      initialMtimeMs,
      isDirty,
      onClearLint,
      onSave,
      saving,
      syncScroll,
    ]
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

          {(language || resolvedLanguage) && (
            <span className="px-1.5 py-0.5 rounded bg-[#111722] border border-[#1e2c45] text-[10.5px] font-mono uppercase text-[#60a5fa]">
              {language || resolvedLanguage}
            </span>
          )}

          {savedBadge && !isDirty && (
            <span
              data-testid="inline-editor-saved-badge"
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                savedBadge.skippedLint
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                  : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
              }`}
            >
              <CheckCircle2
                className={`w-3 h-3 shrink-0 ${
                  savedBadge.skippedLint ? 'text-amber-400' : 'text-[#15cd72]'
                }`}
              />
              <span>{savedBadge.skippedLint ? 'Saved (lint skipped)' : 'Linted & saved'}</span>
              <span
                className={`px-1 rounded font-mono text-[10px] ${
                  savedBadge.skippedLint
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'bg-emerald-500/20 text-emerald-300'
                }`}
              >
                {savedBadge.validator}
              </span>
            </span>
          )}

          {!savedBadge && lintResult?.ok && (
            <span
              data-testid="inline-editor-lint-ok-badge"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 border border-emerald-500/35 text-emerald-200"
            >
              <ShieldCheck className="w-3 h-3 text-[#15cd72] shrink-0" />
              <span>Lint OK</span>
              <span className="px-1 rounded bg-emerald-500/20 font-mono text-[10px] text-emerald-300">
                {lintResult.validator}
              </span>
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
          {onLint && (
            <button
              type="button"
              onClick={handleLintClick}
              disabled={linting || saving}
              data-testid="inline-editor-lint-btn"
              title="Lint syntax & verify file format"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[11.5px] font-medium text-[#cbd5e1] hover:text-white transition-colors disabled:opacity-50"
            >
              {linting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0080ff]" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-[#3b9eff]" />
              )}
              <span>{linting ? 'Linting...' : 'Lint'}</span>
            </button>
          )}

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
            disabled={saving || (!isDirty && !conflictDetected)}
            data-testid="inline-editor-save-btn"
            title="Lint & save changes (Ctrl/Cmd+S)"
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

      {/* Lint Errors / Format Disallowed Panel */}
      {lintResult && !lintResult.ok && (
        <div
          data-testid="inline-editor-lint-errors"
          className="px-3.5 py-2.5 bg-rose-950/60 border-b border-rose-500/45 text-rose-100 text-[12px] space-y-2 shrink-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="font-semibold text-[12px]">
                {!lintResult.allowedFormat
                  ? 'File Format Not Allowed for Text Editing'
                  : `Lint Check Failed (${lintResult.errors.length} ${
                      lintResult.errors.length === 1 ? 'error' : 'errors'
                    }) — File Not Saved`}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-400/35 font-mono text-[10px] text-rose-200 shrink-0">
                {lintResult.validator}
              </span>
            </div>

            {lintResult.allowedFormat && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const firstWithLine = lintResult.errors.find(
                      (e) => typeof e.line === 'number' && e.line > 0
                    );
                    if (firstWithLine && firstWithLine.line) {
                      jumpToLineCol(firstWithLine.line, firstWithLine.column);
                    } else {
                      textareaRef.current?.focus();
                    }
                  }}
                  data-testid="inline-editor-fix-retry-btn"
                  className="px-2.5 py-1 rounded-md bg-[#161e2b] hover:bg-[#1e2c45] border border-[#2d3b54] text-[11px] font-medium text-[#e2e8f0] transition-colors"
                >
                  Fix &amp; Retry
                </button>
                <button
                  type="button"
                  onClick={handleSaveAnyway}
                  disabled={saving}
                  data-testid="inline-editor-save-anyway-btn"
                  title="Skip lint check and write file anyway"
                  className="px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-400/35 text-[11px] font-medium text-rose-200 transition-colors disabled:opacity-45"
                >
                  Save Anyway
                </button>
              </div>
            )}
          </div>

          <ul className="space-y-1 max-h-36 overflow-y-auto dark-scroll">
            {lintResult.errors.map((issue, idx) => {
              const hasLine = typeof issue.line === 'number' && issue.line > 0;
              const locLabel = hasLine
                ? `Line ${issue.line}${
                    typeof issue.column === 'number' && issue.column > 0 ? `:${issue.column}` : ''
                  }`
                : null;
              return (
                <li key={idx}>
                  {hasLine ? (
                    <button
                      type="button"
                      onClick={() => jumpToLineCol(issue.line!, issue.column)}
                      data-testid={`lint-issue-${idx}`}
                      className="w-full text-left px-2 py-1 rounded bg-black/25 hover:bg-rose-500/20 border border-rose-500/20 hover:border-rose-400/45 flex items-baseline gap-2 transition-colors"
                    >
                      <span className="font-mono text-[11px] font-semibold text-rose-300 shrink-0 underline decoration-rose-400/50">
                        {locLabel}
                      </span>
                      <span className="text-[11.5px] text-rose-100 break-words">
                        {issue.message}
                      </span>
                    </button>
                  ) : (
                    <div
                      data-testid={`lint-issue-${idx}`}
                      className="px-2 py-1 rounded bg-black/25 border border-rose-500/20 text-[11.5px] text-rose-100 break-words"
                    >
                      {issue.message}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Lint Warnings (non-blocking) */}
      {lintResult && lintResult.ok && lintResult.warnings.length > 0 && (
        <div
          data-testid="inline-editor-lint-warnings"
          className="px-3.5 py-1.5 bg-amber-950/45 border-b border-amber-500/35 text-amber-100 text-[11.5px] space-y-1 shrink-0"
        >
          {lintResult.warnings.map((w, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              {typeof w.line === 'number' && w.line > 0 ? (
                <button
                  type="button"
                  onClick={() => jumpToLineCol(w.line!, w.column)}
                  className="text-left hover:underline"
                >
                  <span className="font-mono font-semibold text-amber-300 mr-1.5">
                    Line {w.line}
                    {typeof w.column === 'number' && w.column > 0 ? `:${w.column}` : ''}
                  </span>
                  {w.message}
                </button>
              ) : (
                <span>{w.message}</span>
              )}
            </div>
          ))}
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

          {conflictDetected && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleForceSave}
                disabled={saving}
                data-testid="inline-editor-force-save-btn"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-100 text-[11.5px] font-semibold transition-colors disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Save className="w-3 h-3" />
                )}
                <span>Force Save</span>
              </button>
            </div>
          )}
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
            className="w-14 shrink-0 overflow-hidden select-none bg-[#0e141d] border-r border-[#1b2330] text-right font-mono text-[11px] leading-[20px] text-[#4b586e] pt-3 pb-10 pr-2.5 pl-1.5 tabular-nums"
          >
            {lineNumbers.map((num) => {
              const hasErr = errorLineSet.has(num);
              const hasWarn = warningLineSet.has(num);
              return (
                <div
                  key={num}
                  data-lint-error={hasErr ? 'true' : undefined}
                  className={`h-[20px] leading-[20px] flex items-center justify-end gap-1 -mx-1.5 px-1.5 ${
                    hasErr
                      ? 'bg-rose-500/20 text-rose-300 font-semibold'
                      : hasWarn
                        ? 'bg-amber-500/15 text-amber-300'
                        : num === cursorPos.line
                          ? 'text-[#93c5fd] font-semibold'
                          : ''
                  }`}
                >
                  {hasErr && <span className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />}
                  {!hasErr && hasWarn && (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                  )}
                  <span>{num}</span>
                </div>
              );
            })}
          </div>

          {/* Synchronized Syntax-Highlighted Backdrop + Transparent Textarea */}
          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden bg-[#0b1017]">
            <pre
              ref={highlightRef}
              aria-hidden="true"
              data-testid="inline-editor-highlight-layer"
              data-language={resolvedLanguage || 'plain'}
              style={{
                ...SHARED_EDITOR_METRICS,
                paddingTop: '12px',
                paddingLeft: '14px',
                paddingRight: '32px',
                paddingBottom: '32px',
              }}
              className="absolute inset-0 overflow-hidden pointer-events-none select-none font-mono font-normal text-[12.5px] leading-[20px] text-[#e2e8f0]"
            >
              {highlightedNodes}
            </pre>

            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setConfirmExit(false);
                onClearLint?.();
                updateCursorFromTarget(e.target);
                syncScroll();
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
              style={{
                ...SHARED_EDITOR_METRICS,
                paddingTop: '12px',
                paddingLeft: '14px',
                paddingRight: '14px',
                paddingBottom: '12px',
                caretColor: '#f8fafc',
              }}
              className="absolute inset-0 w-full h-full resize-none bg-transparent text-transparent selection:text-transparent selection:bg-[#0069ff]/35 caret-[#f8fafc] font-mono font-normal text-[12.5px] leading-[20px] focus:outline-none overflow-auto dark-scroll"
            />
          </div>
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
