import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  ArrowDownToLine,
  Search,
  X,
  Trash2,
  WrapText,
  Copy,
  Check,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { copyTextToClipboard, formatBytes } from '../../utils/format';
import type { FileTailResponse } from './featureTypes';

export interface LogTailViewerProps {
  filePath: string;
  initialChunk?: string;
  fetchTail: (offset: number | null) => Promise<FileTailResponse>;
  pollIntervalMs?: number;
  maxLines?: number;
  className?: string;
}

type LogSeverity = 'error' | 'warn' | 'info' | 'debug' | 'default';

interface LogLineEntry {
  id: number;
  text: string;
  severity: LogSeverity;
}

const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_MAX_LINES = 5000;

function detectSeverity(line: string): LogSeverity {
  if (/\b(?:FATAL|CRITICAL|CRIT|PANIC|ERROR|ERR)\b/i.test(line)) return 'error';
  if (/\b(?:WARN|WARNING)\b/i.test(line)) return 'warn';
  if (/\b(?:INFO|NOTICE)\b/i.test(line)) return 'info';
  if (/\b(?:DEBUG|TRACE|VERB|VERBOSE)\b/i.test(line)) return 'debug';
  return 'default';
}

function getSeverityRowStyles(severity: LogSeverity): {
  row: string;
  text: string;
} {
  switch (severity) {
    case 'error':
      return {
        row: 'bg-rose-500/[0.08] border-l-2 border-rose-500/70 hover:bg-rose-500/[0.13]',
        text: 'text-rose-200',
      };
    case 'warn':
      return {
        row: 'bg-amber-500/[0.06] border-l-2 border-amber-400/65 hover:bg-amber-500/[0.11]',
        text: 'text-amber-200',
      };
    case 'info':
      return {
        row: 'border-l-2 border-sky-400/45 hover:bg-white/[0.03]',
        text: 'text-sky-200',
      };
    case 'debug':
      return {
        row: 'border-l-2 border-transparent hover:bg-white/[0.025]',
        text: 'text-[#64748b]',
      };
    default:
      return {
        row: 'border-l-2 border-transparent hover:bg-white/[0.03]',
        text: 'text-[#cbd5e1]',
      };
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedLogLine(
  text: string,
  filterMatcher: RegExp | null
): React.ReactNode {
  if (!text) return ' ';
  if (!filterMatcher) return text;

  const nodes: React.ReactNode[] = [];
  const flags = filterMatcher.flags.includes('g') ? filterMatcher.flags : `${filterMatcher.flags}g`;
  const re = new RegExp(filterMatcher.source, flags);

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let count = 0;

  while ((match = re.exec(text)) !== null && count < 200) {
    const start = match.index;
    const matchedStr = match[0];

    if (matchedStr.length === 0) {
      re.lastIndex += 1;
      if (re.lastIndex > text.length) break;
      continue;
    }

    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }

    nodes.push(
      <mark
        key={`${start}-${count}`}
        className="bg-[#0069ff]/45 text-[#f8fafc] rounded-[2px] px-0.5 ring-1 ring-[#0080ff]/60"
      >
        {matchedStr}
      </mark>
    );

    lastIndex = start + matchedStr.length;
    count += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : text;
}

function splitInitialChunk(
  chunk: string,
  nextIdRef: React.MutableRefObject<number>,
  maxLines: number
): { entries: LogLineEntry[]; trailingPartial: string; trimmed: boolean } {
  if (!chunk) return { entries: [], trailingPartial: '', trimmed: false };
  const normalized = chunk.replace(/\r\n?/g, '\n');
  const endsWithNewline = normalized.endsWith('\n');
  const rawParts = normalized.split('\n');
  const trailingPartial = endsWithNewline ? '' : rawParts.pop() ?? '';
  if (endsWithNewline && rawParts.length > 0 && rawParts[rawParts.length - 1] === '') {
    rawParts.pop();
  }

  const trimmed = rawParts.length > maxLines;
  const slice = trimmed ? rawParts.slice(rawParts.length - maxLines) : rawParts;
  const entries: LogLineEntry[] = slice.map((text) => ({
    id: nextIdRef.current++,
    text,
    severity: detectSeverity(text),
  }));

  return { entries, trailingPartial, trimmed };
}

export const LogTailViewer: React.FC<LogTailViewerProps> = ({
  filePath,
  initialChunk,
  fetchTail,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxLines = DEFAULT_MAX_LINES,
  className = '',
}) => {
  const nextLineIdRef = useRef(1);
  const offsetRef = useRef<number | null>(null);
  const partialLineRef = useRef<string>('');
  const inFlightRef = useRef(false);
  const sessionRef = useRef(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const programmaticScrollRef = useRef(false);

  const [lines, setLines] = useState<LogLineEntry[]>(() => {
    if (!initialChunk) return [];
    const parsed = splitInitialChunk(initialChunk, nextLineIdRef, maxLines);
    partialLineRef.current = parsed.trailingPartial;
    return parsed.entries;
  });
  const [partialLine, setPartialLine] = useState<string>(() => partialLineRef.current);
  const [isTailing, setIsTailing] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [filterIsRegex, setFilterIsRegex] = useState(false);
  const [filterCaseSensitive, setFilterCaseSensitive] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [wasTruncated, setWasTruncated] = useState(false);
  const [bufferCapped, setBufferCapped] = useState(false);
  const [rotatedNotice, setRotatedNotice] = useState(false);
  const [clearedSinceOffset, setClearedSinceOffset] = useState(false);

  const fetchTailRef = useRef(fetchTail);
  fetchTailRef.current = fetchTail;

  const applyTailResponse = useCallback(
    (res: FileTailResponse) => {
      const hadPreviousOffset = offsetRef.current !== null;
      offsetRef.current = res.offset;
      setFileSize(res.size);
      setWasTruncated(Boolean(res.truncated));

      if (res.reset) {
        if (hadPreviousOffset) {
          setRotatedNotice(true);
        }
        setClearedSinceOffset(false);
        const parsed = splitInitialChunk(res.chunk || '', nextLineIdRef, maxLines);
        partialLineRef.current = parsed.trailingPartial;
        setPartialLine(parsed.trailingPartial);
        setBufferCapped(parsed.trimmed);
        setLines(parsed.entries);
        return;
      }

      if (!res.chunk) return;

      const combined = `${partialLineRef.current}${res.chunk.replace(/\r\n?/g, '\n')}`;
      const endsWithNewline = combined.endsWith('\n');
      const parts = combined.split('\n');
      const nextPartial = endsWithNewline ? '' : parts.pop() ?? '';
      if (endsWithNewline && parts.length > 0 && parts[parts.length - 1] === '') {
        parts.pop();
      }

      partialLineRef.current = nextPartial;
      setPartialLine(nextPartial);

      if (parts.length > 0) {
        setRotatedNotice(false);
        setClearedSinceOffset(false);
        const appended: LogLineEntry[] = parts.map((text) => ({
          id: nextLineIdRef.current++,
          text,
          severity: detectSeverity(text),
        }));
        setLines((prev) => {
          const merged = prev.concat(appended);
          if (merged.length > maxLines) {
            setBufferCapped(true);
            return merged.slice(merged.length - maxLines);
          }
          return merged;
        });
      }
    },
    [maxLines]
  );

  const pollOnce = useCallback(
    async (forceReset = false) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const mySession = sessionRef.current;

      if (forceReset || offsetRef.current === null) {
        setLoading(true);
      }

      try {
        const res = await fetchTailRef.current(forceReset ? null : offsetRef.current);
        if (sessionRef.current !== mySession) return;
        setError(null);
        applyTailResponse(res);
      } catch (err) {
        if (sessionRef.current !== mySession) return;
        setError(err instanceof Error ? err.message : 'Failed to tail file');
      } finally {
        if (sessionRef.current === mySession) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [applyTailResponse]
  );

  // Reset state whenever filePath changes
  useEffect(() => {
    sessionRef.current += 1;
    inFlightRef.current = false;
    offsetRef.current = null;
    partialLineRef.current = '';
    setError(null);
    setRotatedNotice(false);
    setWasTruncated(false);
    setBufferCapped(false);
    setClearedSinceOffset(false);
    setFileSize(null);

    if (initialChunk) {
      const parsed = splitInitialChunk(initialChunk, nextLineIdRef, maxLines);
      partialLineRef.current = parsed.trailingPartial;
      setPartialLine(parsed.trailingPartial);
      setLines(parsed.entries);
      setBufferCapped(parsed.trimmed);
    } else {
      setLines([]);
      setPartialLine('');
    }

    void pollOnce(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath]);

  // Live polling interval (stops cleanly on pause or unmount)
  useEffect(() => {
    if (!isTailing) return;
    const intervalId = window.setInterval(() => {
      void pollOnce(false);
    }, Math.max(400, pollIntervalMs));
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isTailing, pollIntervalMs, pollOnce]);

  // Combine completed lines + active partial line (if non-empty) for display
  const allDisplayLines = useMemo<LogLineEntry[]>(() => {
    if (!partialLine) return lines;
    return [
      ...lines,
      {
        id: -1,
        text: partialLine,
        severity: detectSeverity(partialLine),
      },
    ];
  }, [lines, partialLine]);

  // Build filter matcher safely
  const { filterMatcher, filterRegexError } = useMemo<{
    filterMatcher: RegExp | null;
    filterRegexError: string | null;
  }>(() => {
    const q = filterQuery;
    if (!q) return { filterMatcher: null, filterRegexError: null };
    const flags = filterCaseSensitive ? 'g' : 'gi';
    try {
      const source = filterIsRegex ? q : escapeRegExp(q);
      const re = new RegExp(source, flags);
      return { filterMatcher: re, filterRegexError: null };
    } catch (err) {
      return {
        filterMatcher: null,
        filterRegexError: err instanceof Error ? err.message : 'Invalid regular expression',
      };
    }
  }, [filterCaseSensitive, filterIsRegex, filterQuery]);

  const filteredLines = useMemo(() => {
    if (!filterQuery || !filterMatcher) return allDisplayLines;
    return allDisplayLines.filter((entry) => {
      filterMatcher.lastIndex = 0;
      return filterMatcher.test(entry.text);
    });
  }, [allDisplayLines, filterMatcher, filterQuery]);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  // Auto-scroll to bottom when new filtered lines arrive
  useEffect(() => {
    if (!autoScroll) return;
    scrollToBottom();
  }, [autoScroll, filteredLines.length, partialLine, scrollToBottom]);

  // Pause auto-scroll automatically when user scrolls up
  const handleScroll = useCallback(() => {
    if (programmaticScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 36) {
      if (autoScroll) setAutoScroll(false);
    } else if (!autoScroll && distanceFromBottom <= 8) {
      setAutoScroll(true);
    }
  }, [autoScroll]);

  const handleToggleAutoScroll = useCallback(() => {
    setAutoScroll((prev) => {
      const next = !prev;
      if (next) {
        window.requestAnimationFrame(() => scrollToBottom());
      }
      return next;
    });
  }, [scrollToBottom]);

  const handleClearDisplay = useCallback(() => {
    setLines([]);
    partialLineRef.current = '';
    setPartialLine('');
    setBufferCapped(false);
    setClearedSinceOffset(true);
  }, []);

  const handleCopyFiltered = useCallback(async () => {
    if (filteredLines.length === 0) return;
    const output = filteredLines.map((l) => l.text).join('\n');
    const ok = await copyTextToClipboard(output);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }, [filteredLines]);

  return (
    <div
      data-testid="log-tail-viewer"
      className={`flex-1 flex flex-col min-h-0 min-w-0 bg-[#0b1017] relative ${className}`}
    >
      {/* Controls Bar */}
      <div className="px-3 py-2 bg-[#161e2b] border-b border-[#1e2c45] flex flex-wrap items-center justify-between gap-2 shrink-0">
        {/* Left: Live/Paused + Pause/Resume + Auto-scroll */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            data-testid="log-tail-status-badge"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              isTailing
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isTailing ? 'bg-emerald-400 animate-pulse' : 'bg-[#64748b]'
              }`}
            />
            <span>{isTailing ? 'Live' : 'Paused'}</span>
          </span>

          <button
            type="button"
            onClick={() => {
              setIsTailing((prev) => {
                const next = !prev;
                if (next) void pollOnce(false);
                return next;
              });
            }}
            data-testid="log-tail-toggle-btn"
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11.5px] font-medium transition-colors ${
              isTailing
                ? 'bg-[#111722] hover:bg-[#1b2433] border-[#1e2c45] text-[#cbd5e1] hover:text-white'
                : 'bg-[#0069ff] hover:bg-[#0080ff] border-[#0080ff] text-white'
            }`}
          >
            {isTailing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isTailing ? 'Pause' : 'Resume'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleAutoScroll}
            data-testid="log-tail-autoscroll-btn"
            title={autoScroll ? 'Auto-scroll enabled' : 'Auto-scroll paused (click to snap to bottom)'}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11.5px] font-medium transition-colors ${
              autoScroll
                ? 'bg-[#0069ff]/20 border-[#0080ff]/50 text-[#93c5fd]'
                : 'bg-[#111722] hover:bg-[#1b2433] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Auto-scroll</span>
          </button>
        </div>

        {/* Right: Filter + Regex/Case + Clear + Wrap + Copy */}
        <div className="flex items-center gap-1.5 flex-wrap flex-1 justify-end min-w-[220px]">
          <div className="relative flex-1 min-w-[160px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={filterIsRegex ? 'Filter regex...' : 'Filter log lines...'}
              data-testid="log-tail-filter-input"
              aria-label="Filter log lines"
              className={`w-full pl-8 pr-6 py-1 rounded-md bg-[#0b1017] border text-[12px] text-[#e2e8f0] placeholder:text-[#64748b] focus:outline-none transition-colors ${
                filterRegexError
                  ? 'border-rose-500/70 focus:border-rose-400'
                  : 'border-[#1e2c45] focus:border-[#0080ff]'
              }`}
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery('')}
                aria-label="Clear log filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#64748b] hover:text-[#e2e8f0]"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFilterIsRegex((v) => !v)}
            data-testid="log-tail-regex-btn"
            title="Toggle Regular Expression filter"
            aria-label="Toggle Regular Expression filter"
            className={`px-2 py-1 rounded-md border font-mono text-[11px] font-semibold transition-colors ${
              filterIsRegex
                ? 'bg-[#0069ff]/25 border-[#0080ff]/55 text-[#93c5fd]'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            .*
          </button>

          <button
            type="button"
            onClick={() => setFilterCaseSensitive((v) => !v)}
            data-testid="log-tail-case-btn"
            title="Toggle Case-Sensitive filter"
            aria-label="Toggle Case-Sensitive filter"
            className={`px-2 py-1 rounded-md border font-mono text-[11px] font-semibold transition-colors ${
              filterCaseSensitive
                ? 'bg-[#0069ff]/25 border-[#0080ff]/55 text-[#93c5fd]'
                : 'bg-[#111722] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            Aa
          </button>

          {filterQuery && !filterRegexError && (
            <span
              data-testid="log-tail-match-count"
              className="px-2 py-0.5 rounded-full bg-[#111722] border border-[#1e2c45] text-[11px] font-mono text-[#93c5fd] tabular-nums"
            >
              {filteredLines.length.toLocaleString()} / {allDisplayLines.length.toLocaleString()}
            </span>
          )}

          <button
            type="button"
            onClick={handleClearDisplay}
            data-testid="log-tail-clear-btn"
            title="Clear display buffer"
            aria-label="Clear display buffer"
            className="p-1.5 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            data-testid="log-tail-wrap-btn"
            title={wrapLines ? 'Disable line wrap' : 'Enable line wrap'}
            aria-label={wrapLines ? 'Disable line wrap' : 'Enable line wrap'}
            className={`p-1.5 rounded-md border transition-colors ${
              wrapLines
                ? 'bg-[#0069ff]/20 border-[#0080ff]/50 text-[#93c5fd]'
                : 'bg-[#111722] hover:bg-[#1b2433] border-[#1e2c45] text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <WrapText className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleCopyFiltered()}
            disabled={filteredLines.length === 0}
            data-testid="log-tail-copy-btn"
            title="Copy filtered log lines"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#111722] hover:bg-[#1b2433] border border-[#1e2c45] text-[11.5px] text-[#cbd5e1] hover:text-white transition-colors disabled:opacity-40"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-[#15cd72]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#94a3b8]" />
            )}
            <span className="hidden xl:inline">{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {/* Filter Regex Error Banner */}
      {filterRegexError && (
        <div className="px-3 py-1.5 bg-rose-950/50 border-b border-rose-500/35 text-rose-200 text-[11.5px] flex items-center gap-2 shrink-0">
          <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span className="truncate">Invalid regex: {filterRegexError}</span>
        </div>
      )}

      {/* Tail Error Banner */}
      {error && (
        <div
          data-testid="log-tail-error"
          className="px-3 py-1.5 bg-red-950/55 border-b border-red-500/35 text-red-200 text-[11.5px] flex items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void pollOnce(false)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/35 text-[11px] font-medium text-red-100 shrink-0 transition-colors"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Rotation / Truncation Notice */}
      {rotatedNotice && (
        <div className="px-3 py-1 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-[11px] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>File was truncated or rotated on disk — restarted tail from latest output.</span>
          </div>
          <button
            type="button"
            onClick={() => setRotatedNotice(false)}
            className="text-amber-300 hover:text-amber-100 p-0.5"
            aria-label="Dismiss rotation notice"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Log Output Body */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        data-testid="log-tail-output"
        className="flex-1 overflow-auto dark-scroll font-mono text-[12px] leading-[1.55] bg-[#0b1017]"
      >
        {loading && allDisplayLines.length === 0 ? (
          <div className="h-full flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
            <span className="w-4 h-4 rounded-full border-2 border-[#0080ff] border-t-transparent animate-spin" />
            <span>Loading tail...</span>
          </div>
        ) : filteredLines.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center text-[12px] text-[#64748b] gap-1.5">
            {filterQuery && !filterRegexError ? (
              <>
                <span className="text-[#94a3b8] font-medium">No log lines match your filter</span>
                <span>
                  Showing 0 of {allDisplayLines.length.toLocaleString()} buffered line
                  {allDisplayLines.length === 1 ? '' : 's'}.
                </span>
              </>
            ) : clearedSinceOffset ? (
              <>
                <span className="text-[#94a3b8] font-medium">Display cleared</span>
                <span>Waiting for new lines appended to {filePath}...</span>
              </>
            ) : (
              <>
                <span className="text-[#94a3b8] font-medium">No log output yet</span>
                <span>{isTailing ? 'Watching for new output...' : 'Tailing is paused.'}</span>
              </>
            )}
          </div>
        ) : (
          <div className="py-1.5 min-w-full">
            {filteredLines.map((entry, idx) => {
              const sev = getSeverityRowStyles(entry.severity);
              return (
                <div
                  key={`${entry.id}-${idx}`}
                  className={`flex items-start px-2.5 py-[1px] transition-colors ${sev.row}`}
                >
                  <span className="w-11 shrink-0 select-none text-right pr-3 text-[10.5px] text-[#475569] tabular-nums">
                    {idx + 1}
                  </span>
                  <span
                    className={`flex-1 min-w-0 ${sev.text} ${
                      wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                    }`}
                  >
                    {renderHighlightedLogLine(entry.text, filterRegexError ? null : filterMatcher)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Jump-to-Bottom Pill when Auto-scroll is paused */}
      {!autoScroll && filteredLines.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setAutoScroll(true);
            scrollToBottom();
          }}
          data-testid="log-tail-jump-bottom-btn"
          className="absolute bottom-9 right-5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shadow-lg shadow-black/40 border border-[#3b9eff]/50 transition-colors"
        >
          <ArrowDownToLine className="w-3.5 h-3.5" />
          <span>Jump to latest</span>
        </button>
      )}

      {/* Footer Status Bar */}
      <div className="px-3 py-1 bg-[#111722] border-t border-[#1e2c45] flex items-center justify-between gap-3 text-[11px] font-mono text-[#64748b] shrink-0">
        <div className="flex items-center gap-2.5 truncate">
          <span className="tabular-nums">
            {filteredLines.length.toLocaleString()}
            {filterQuery && !filterRegexError
              ? ` / ${allDisplayLines.length.toLocaleString()}`
              : ''}{' '}
            line{filteredLines.length === 1 ? '' : 's'}
          </span>
          {bufferCapped && (
            <span className="text-amber-300/90">Capped to last {maxLines.toLocaleString()} lines</span>
          )}
          {wasTruncated && <span className="text-[#93c5fd]">Initial tail capped</span>}
        </div>
        <div className="flex items-center gap-3 shrink-0 tabular-nums">
          {fileSize !== null && <span>Size: {formatBytes(fileSize)}</span>}
          <span className="hidden sm:inline">Poll: {(pollIntervalMs / 1000).toFixed(1)}s</span>
        </div>
      </div>
    </div>
  );
};
