import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  forwardRef,
  useCallback,
} from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import {
  Search,
  ChevronUp,
  ChevronDown,
  X,
  RefreshCw,
  AlertCircle,
  GripVertical,
  Columns2,
  Rows2,
  Maximize2,
  Minimize2,
  ChevronsDown,
} from 'lucide-react';
import { api } from '../api';
import { TERMINAL_THEMES } from '../themes';
import type {
  ConnectionState,
  PaneStatus,
  SessionInfo,
  TerminalThemeId,
  WsServerMessage,
} from '../types';
import { copyTextToClipboard } from '../utils/format';

const TERMINAL_FONT_FAMILY =
  '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export interface TerminalPaneHandle {
  sendInput: (data: string, options?: { focus?: boolean }) => void;
  clearTerminal: () => void;
  scrollToBottom: (options?: { focus?: boolean }) => void;
  focus: () => void;
  fit: (forceSend?: boolean) => void;
  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  copySelection: () => Promise<boolean>;
  reconnect: () => void;
}

interface TerminalPaneProps {
  sessionId: string;
  sessionName: string;
  themeId: TerminalThemeId;
  fontSize: number;
  isFocused: boolean;
  showPaneHeader: boolean;
  paneLabel?: string;
  isZoomed?: boolean;
  canSplitMore?: boolean;
  onFocusPane: () => void;
  onStatusChange: (sessionId: string, status: PaneStatus) => void;
  onSessionUpdate?: (session: SessionInfo) => void;
  onSessionExit?: (sessionId: string, exitCode: number | null) => void;
  onClosePane?: () => void;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
  onToggleZoom?: () => void;
  onDragSessionStart?: (sessionId: string) => void;
  onDragSessionEnd?: () => void;
  onUnauthorized?: () => void;
}

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(
  (
    {
      sessionId,
      sessionName,
      themeId,
      fontSize,
      isFocused,
      showPaneHeader,
      paneLabel,
      isZoomed = false,
      canSplitMore = true,
      onFocusPane,
      onStatusChange,
      onSessionUpdate,
      onSessionExit,
      onClosePane,
      onSplitRight,
      onSplitDown,
      onToggleZoom,
      onDragSessionStart,
      onDragSessionEnd,
      onUnauthorized,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const termRef = useRef<XTerm | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const searchRef = useRef<SearchAddon | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const reconnectTimerRef = useRef<number | null>(null);
    const pingTimerRef = useRef<number | null>(null);
    const reconnectAttemptRef = useRef(0);
    const lastSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
    const serverSizeRef = useRef<{ cols: number; rows: number } | null>(null);
    const unmountedRef = useRef(false);
    const exitedRef = useRef(false);

    // Latest callbacks in refs so WS/xterm effects don't recreate unnecessarily
    const onStatusChangeRef = useRef(onStatusChange);
    const onSessionUpdateRef = useRef(onSessionUpdate);
    const onSessionExitRef = useRef(onSessionExit);
    const onUnauthorizedRef = useRef(onUnauthorized);
    onStatusChangeRef.current = onStatusChange;
    onSessionUpdateRef.current = onSessionUpdate;
    onSessionExitRef.current = onSessionExit;
    onUnauthorizedRef.current = onUnauthorized;

    const statusRef = useRef<PaneStatus>({
      connectionState: 'connecting',
      latencyMs: null,
      exitCode: null,
      cols: 80,
      rows: 24,
      errorMessage: null,
    });

    const [localState, setLocalState] = useState<ConnectionState>('connecting');
    const [exitBanner, setExitBanner] = useState<string | null>(null);
    const [errorBanner, setErrorBanner] = useState<string | null>(null);
    const [isScrolledUp, setIsScrolledUp] = useState(false);
    const isScrolledUpRef = useRef(false);

    const updateScrollState = useCallback(() => {
      const term = termRef.current;
      if (!term) return;
      const buf = term.buffer.active;
      const scrolledUp =
        buf.type !== 'alternate' && buf.baseY > 0 && buf.viewportY < buf.baseY;
      if (scrolledUp !== isScrolledUpRef.current) {
        isScrolledUpRef.current = scrolledUp;
        setIsScrolledUp(scrolledUp);
      }
    }, []);

    const handleScrollToBottom = useCallback((shouldFocus = false) => {
      const term = termRef.current;
      if (!term) return;
      term.scrollToBottom();
      const viewport = containerRef.current?.querySelector('.xterm-viewport') as HTMLElement | null;
      if (viewport) {
        viewport.scrollTop = viewport.scrollHeight;
      }
      isScrolledUpRef.current = false;
      setIsScrolledUp(false);
      if (shouldFocus) {
        term.focus();
      }
    }, []);

    // Search UI state
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [caseSensitive, setCaseSensitive] = useState(false);
    const [useRegex, setUseRegex] = useState(false);
    const searchInputRef = useRef<HTMLInputElement>(null);

    const theme = TERMINAL_THEMES[themeId];

    const emitStatus = useCallback(
      (patch: Partial<PaneStatus>) => {
        const next: PaneStatus = { ...statusRef.current, ...patch };
        statusRef.current = next;
        setLocalState(next.connectionState);
        onStatusChangeRef.current(sessionId, next);
      },
      [sessionId]
    );

    const sendWsJson = useCallback((payload: unknown) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    }, []);

    const syncServerSizeIfNeeded = useCallback(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const term = termRef.current;
      const el = containerRef.current;
      if (!term || !el) return;
      if (el.clientWidth < 20 || el.clientHeight < 20) return;
      const { cols, rows } = term;
      if (cols <= 0 || rows <= 0) return;

      const serverSize = serverSizeRef.current;
      if (!serverSize || serverSize.cols !== cols || serverSize.rows !== rows) {
        lastSizeRef.current = { cols, rows };
        serverSizeRef.current = { cols, rows };
        emitStatus({ cols, rows });
        sendWsJson({ type: 'resize', cols, rows });
      }
    }, [emitStatus, sendWsJson]);

    const doFitAndResize = useCallback(
      (forceSend = false) => {
        const fit = fitRef.current;
        const term = termRef.current;
        const el = containerRef.current;
        if (!fit || !term || !el) return;
        if (el.clientWidth < 20 || el.clientHeight < 20) return;

        try {
          fit.fit();
          const { cols, rows } = term;
          if (cols > 0 && rows > 0) {
            const changed =
              cols !== lastSizeRef.current.cols || rows !== lastSizeRef.current.rows;
            const serverDiverged =
              serverSizeRef.current !== null &&
              (serverSizeRef.current.cols !== cols || serverSizeRef.current.rows !== rows);
            const isHidden =
              typeof document !== 'undefined' && document.visibilityState === 'hidden';
            if ((changed || serverDiverged || forceSend) && !isHidden) {
              lastSizeRef.current = { cols, rows };
              serverSizeRef.current = { cols, rows };
              emitStatus({ cols, rows });
              sendWsJson({ type: 'resize', cols, rows });
            }
          }
        } catch {
          // Ignore transient fit errors while container is hidden
        }
      },
      [emitStatus, sendWsJson]
    );

    const connectWs = useCallback(() => {
      if (unmountedRef.current) return;

      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (pingTimerRef.current !== null) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.onopen = null;
          wsRef.current.onmessage = null;
          wsRef.current.onerror = null;
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }

      setErrorBanner(null);
      emitStatus({
        connectionState: reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting',
        errorMessage: null,
      });

      const wsUrl = api.getTerminalWsUrl(sessionId);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        reconnectAttemptRef.current = 0;
        emitStatus({ connectionState: 'connected', errorMessage: null });
        // Send initial resize & ping
        doFitAndResize(true);
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));

        pingTimerRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          }
        }, 5000);
      };

      ws.onmessage = (event) => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsServerMessage;
        } catch {
          return;
        }

        const term = termRef.current;
        switch (msg.type) {
          case 'ready': {
            if (msg.session) {
              if (msg.session.cols > 0 && msg.session.rows > 0) {
                serverSizeRef.current = {
                  cols: msg.session.cols,
                  rows: msg.session.rows,
                };
              }
              onSessionUpdateRef.current?.(msg.session);
              if (msg.session.status === 'exited') {
                exitedRef.current = true;
                setExitBanner(`Process exited (code ${msg.session.exitCode ?? 0})`);
                emitStatus({
                  connectionState: 'exited',
                  exitCode: msg.session.exitCode ?? 0,
                });
              }
            }
            // Fit once ready to make sure backend PTY matches exact cols/rows when visible
            window.requestAnimationFrame(() => doFitAndResize(true));
            break;
          }
          case 'resized': {
            if (msg.cols > 0 && msg.rows > 0) {
              serverSizeRef.current = { cols: msg.cols, rows: msg.rows };
            }
            break;
          }
          case 'history': {
            if (term) {
              term.reset();
              if (msg.data) {
                term.write(msg.data);
              }
            }
            break;
          }
          case 'output': {
            if (term && msg.data) {
              term.write(msg.data);
            }
            break;
          }
          case 'exit': {
            exitedRef.current = true;
            const codeText =
              msg.signal != null
                ? `signal ${msg.signal}`
                : `code ${msg.exitCode ?? 0}`;
            setExitBanner(`Session exited (${codeText})`);
            emitStatus({
              connectionState: 'exited',
              exitCode: msg.exitCode ?? 0,
            });
            onSessionExitRef.current?.(sessionId, msg.exitCode ?? null);
            break;
          }
          case 'pong': {
            if (typeof msg.ts === 'number') {
              const rtt = Math.max(0, Date.now() - msg.ts);
              emitStatus({ latencyMs: rtt });
            }
            break;
          }
          case 'error': {
            setErrorBanner(msg.message || 'Terminal WebSocket error');
            emitStatus({ errorMessage: msg.message || 'Terminal WebSocket error' });
            break;
          }
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect backoff
      };

      ws.onclose = (event) => {
        if (unmountedRef.current || wsRef.current !== ws) return;
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }

        if (event.code === 4401 || event.code === 1008) {
          emitStatus({ connectionState: 'disconnected', latencyMs: null });
          onUnauthorizedRef.current?.();
          return;
        }

        if (exitedRef.current) {
          emitStatus({ connectionState: 'exited' });
          return;
        }

        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = Math.min(attempt + 1, 6);
        const delayMs = Math.min(5000, 500 * 2 ** attempt);
        emitStatus({ connectionState: 'reconnecting', latencyMs: null });
        reconnectTimerRef.current = window.setTimeout(() => {
          connectWs();
        }, delayMs);
      };
    }, [sessionId, emitStatus, doFitAndResize]);

    // Initialize xterm instance once per sessionId
    useEffect(() => {
      unmountedRef.current = false;
      exitedRef.current = false;
      reconnectAttemptRef.current = 0;
      lastSizeRef.current = { cols: 0, rows: 0 };
      serverSizeRef.current = null;
      setExitBanner(null);
      setErrorBanner(null);
      isScrolledUpRef.current = false;
      setIsScrolledUp(false);

      const container = containerRef.current;
      if (!container) return;

      const initialTheme = TERMINAL_THEMES[themeId].xterm;
      const term = new XTerm({
        cursorBlink: true,
        cursorStyle: 'block',
        fontFamily: TERMINAL_FONT_FAMILY,
        fontSize,
        lineHeight: 1.25,
        letterSpacing: 0,
        scrollback: 5000,
        allowProposedApi: true,
        theme: initialTheme,
      });

      const fitAddon = new FitAddon();
      const webLinksAddon = new WebLinksAddon();
      const searchAddon = new SearchAddon();

      term.loadAddon(fitAddon);
      term.loadAddon(webLinksAddon);
      term.loadAddon(searchAddon);
      term.open(container);

      termRef.current = term;
      fitRef.current = fitAddon;
      searchRef.current = searchAddon;

      // Custom keyboard shortcuts inside terminal
      term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
        if (ev.type !== 'keydown') return true;

        // Alt+B or Ctrl+Shift+B -> toggle sidebar (never hijack Ctrl+B used by tmux)
        const isB = ev.code === 'KeyB' || ev.key.toLowerCase() === 'b';
        if (
          isB &&
          ((ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) ||
            ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey))
        ) {
          ev.preventDefault();
          return false;
        }

        // Ctrl+Shift+F -> toggle in-terminal search
        if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'f') {
          ev.preventDefault();
          setSearchOpen(true);
          setTimeout(() => searchInputRef.current?.focus(), 20);
          return false;
        }

        // Ctrl+Shift+C -> copy selection
        if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'c') {
          const sel = term.getSelection();
          if (sel) {
            ev.preventDefault();
            void copyTextToClipboard(sel);
            return false;
          }
        }

        // Ctrl+Shift+V -> paste from clipboard
        if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'v') {
          if (navigator.clipboard && window.isSecureContext) {
            ev.preventDefault();
            navigator.clipboard
              .readText()
              .then((text) => {
                if (text) sendWsJson({ type: 'input', data: text });
              })
              .catch(() => {
                // ignore denied clipboard read
              });
            return false;
          }
        }

        return true;
      });

      const dataDisp = term.onData((data) => {
        syncServerSizeIfNeeded();
        sendWsJson({ type: 'input', data });
      });

      const binaryDisp = term.onBinary((data) => {
        syncServerSizeIfNeeded();
        sendWsJson({ type: 'input', data });
      });

      const scrollDisp = term.onScroll(() => {
        updateScrollState();
      });

      const writeParsedDisp = term.onWriteParsed(() => {
        updateScrollState();
      });

      const resizeDisp = term.onResize(() => {
        updateScrollState();
      });

      const bufferChangeDisp = term.buffer.onBufferChange(() => {
        updateScrollState();
      });

      const viewportEl = container.querySelector('.xterm-viewport');
      const onViewportScroll = () => {
        updateScrollState();
      };
      viewportEl?.addEventListener('scroll', onViewportScroll, { passive: true });

      // Fit immediately then connect WebSocket
      window.requestAnimationFrame(() => doFitAndResize(false));
      connectWs();

      // Re-measure xterm cell metrics & refit once web fonts (e.g. JetBrains Mono) finish loading
      let fontRefitRaf: number | null = null;
      const remeasureForLoadedFonts = () => {
        if (unmountedRef.current) return;
        const currentTerm = termRef.current;
        if (!currentTerm) return;
        // Briefly nudge fontFamily so xterm unconditionally runs CharSizeService.measure()
        currentTerm.options.fontFamily = `${TERMINAL_FONT_FAMILY}, sans-serif`;
        currentTerm.options.fontFamily = TERMINAL_FONT_FAMILY;
        currentTerm.clearTextureAtlas();
        if (fontRefitRaf !== null) window.cancelAnimationFrame(fontRefitRaf);
        fontRefitRaf = window.requestAnimationFrame(() => {
          fontRefitRaf = null;
          if (unmountedRef.current || termRef.current !== currentTerm) return;
          doFitAndResize(true);
          if (currentTerm.rows > 0) {
            currentTerm.refresh(0, currentTerm.rows - 1);
          }
        });
      };

      const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
      if (fontSet) {
        fontSet.addEventListener?.('loadingdone', remeasureForLoadedFonts);
        void fontSet.ready.then(remeasureForLoadedFonts).catch(() => {
          // ignore font loading errors
        });
        void Promise.all([
          fontSet.load('400 13px "JetBrains Mono"'),
          fontSet.load('700 13px "JetBrains Mono"'),
        ])
          .then(remeasureForLoadedFonts)
          .catch(() => {
            // ignore offline/blocked webfont load
          });
      }

      // Debounced ResizeObserver
      let resizeTimeout: number | null = null;
      const observer = new ResizeObserver(() => {
        if (resizeTimeout !== null) window.clearTimeout(resizeTimeout);
        resizeTimeout = window.setTimeout(() => {
          doFitAndResize(false);
        }, 40);
      });
      observer.observe(container);

      const onWindowResize = () => {
        if (resizeTimeout !== null) window.clearTimeout(resizeTimeout);
        resizeTimeout = window.setTimeout(() => {
          doFitAndResize(false);
        }, 50);
      };
      const onWindowFocus = () => {
        if (document.visibilityState !== 'hidden') {
          doFitAndResize(true);
        }
      };
      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          doFitAndResize(true);
        }
      };
      window.addEventListener('resize', onWindowResize);
      window.addEventListener('focus', onWindowFocus);
      document.addEventListener('visibilitychange', onVisibilityChange);

      return () => {
        unmountedRef.current = true;
        if (fontRefitRaf !== null) window.cancelAnimationFrame(fontRefitRaf);
        if (fontSet) {
          fontSet.removeEventListener?.('loadingdone', remeasureForLoadedFonts);
        }
        if (resizeTimeout !== null) window.clearTimeout(resizeTimeout);
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        if (pingTimerRef.current !== null) {
          window.clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        window.removeEventListener('resize', onWindowResize);
        window.removeEventListener('focus', onWindowFocus);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        observer.disconnect();
        viewportEl?.removeEventListener('scroll', onViewportScroll);
        scrollDisp.dispose();
        writeParsedDisp.dispose();
        resizeDisp.dispose();
        bufferChangeDisp.dispose();
        dataDisp.dispose();
        binaryDisp.dispose();
        if (wsRef.current) {
          try {
            wsRef.current.onopen = null;
            wsRef.current.onmessage = null;
            wsRef.current.onerror = null;
            wsRef.current.onclose = null;
            wsRef.current.close();
          } catch {
            // ignore
          }
          wsRef.current = null;
        }
        term.dispose();
        termRef.current = null;
        fitRef.current = null;
        searchRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionId]);

    // Update terminal theme dynamically without recreating PTY/WS
    useEffect(() => {
      if (termRef.current) {
        termRef.current.options.theme = TERMINAL_THEMES[themeId].xterm;
      }
    }, [themeId]);

    // Update font size dynamically and refit
    useEffect(() => {
      if (termRef.current) {
        termRef.current.options.fontSize = fontSize;
        window.requestAnimationFrame(() => doFitAndResize(false));
      }
    }, [fontSize, doFitAndResize]);

    // Focus search input when opened
    useEffect(() => {
      if (searchOpen) {
        setTimeout(() => searchInputRef.current?.focus(), 20);
      }
    }, [searchOpen]);

    // Perform live search when query/options change
    useEffect(() => {
      const searchAddon = searchRef.current;
      if (!searchAddon) return;
      if (!searchOpen || !searchQuery) {
        searchAddon.clearDecorations();
        return;
      }
      searchAddon.findNext(searchQuery, {
        caseSensitive,
        regex: useRegex,
        incremental: true,
      });
    }, [searchOpen, searchQuery, caseSensitive, useRegex]);

    const handleFindNext = () => {
      if (!searchQuery) return;
      searchRef.current?.findNext(searchQuery, { caseSensitive, regex: useRegex });
    };

    const handleFindPrev = () => {
      if (!searchQuery) return;
      searchRef.current?.findPrevious(searchQuery, { caseSensitive, regex: useRegex });
    };

    const handleCloseSearch = () => {
      setSearchOpen(false);
      searchRef.current?.clearDecorations();
      termRef.current?.focus();
    };

    useImperativeHandle(
      ref,
      () => ({
        sendInput: (data: string, options?: { focus?: boolean }) => {
          syncServerSizeIfNeeded();
          sendWsJson({ type: 'input', data });
          if (options?.focus !== false) {
            termRef.current?.focus();
          }
        },
        clearTerminal: () => {
          termRef.current?.clear();
          sendWsJson({ type: 'clear' });
          isScrolledUpRef.current = false;
          setIsScrolledUp(false);
          termRef.current?.focus();
        },
        scrollToBottom: (options?: { focus?: boolean }) => {
          handleScrollToBottom(Boolean(options?.focus));
        },
        focus: () => {
          syncServerSizeIfNeeded();
          termRef.current?.focus();
        },
        fit: (forceSend = false) => {
          doFitAndResize(Boolean(forceSend));
        },
        openSearch: () => {
          setSearchOpen(true);
        },
        closeSearch: () => {
          handleCloseSearch();
        },
        toggleSearch: () => {
          setSearchOpen((prev) => {
            if (prev) {
              searchRef.current?.clearDecorations();
              termRef.current?.focus();
              return false;
            }
            return true;
          });
        },
        copySelection: async () => {
          const sel = termRef.current?.getSelection() ?? '';
          if (!sel) return false;
          return copyTextToClipboard(sel);
        },
        reconnect: () => {
          exitedRef.current = false;
          reconnectAttemptRef.current = 0;
          connectWs();
        },
      }),
      [sendWsJson, doFitAndResize, connectWs, handleScrollToBottom, syncServerSizeIfNeeded]
    );

    return (
      <div
        onMouseDown={() => {
          onFocusPane();
          syncServerSizeIfNeeded();
        }}
        className={`relative flex flex-col flex-1 min-w-0 min-h-0 w-full overflow-hidden transition-shadow ${
          showPaneHeader && isFocused
            ? 'ring-2 ring-inset ring-[#0069ff]'
            : ''
        }`}
        style={{ backgroundColor: theme.viewportBg }}
      >
        {/* Split-view mini pane header (draggable to swap/re-split; double-click to zoom) */}
        {showPaneHeader && (
          <div
            draggable
            data-testid={`pane-header-${sessionId}`}
            title="Drag to move/swap pane • Double-click to zoom"
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              onToggleZoom?.();
            }}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              try {
                e.dataTransfer.setData('application/x-web-terminal-session', sessionId);
                e.dataTransfer.setData('text/plain', sessionId);
              } catch {
                // ignore
              }
              onDragSessionStart?.(sessionId);
            }}
            onDragEnd={() => {
              onDragSessionEnd?.();
            }}
            className="shrink-0 flex items-center justify-between px-2 py-1 text-[11px] font-medium bg-[#1e242c] border-b border-[#2d3540] text-[#e2e8f0] select-none cursor-grab active:cursor-grabbing"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <GripVertical className="w-3.5 h-3.5 text-[#64748b] shrink-0" />
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  localState === 'connected'
                    ? 'bg-[#15cd72]'
                    : localState === 'reconnecting' || localState === 'connecting'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-slate-400'
                }`}
              />
              {paneLabel && (
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-semibold uppercase tracking-wide ${
                    isFocused
                      ? 'bg-[#0069ff] text-white'
                      : 'bg-[#262d38] text-[#94a3b8]'
                  }`}
                >
                  {paneLabel}
                </span>
              )}
              <span className="truncate font-mono text-[#e2e8f0]">{sessionName}</span>
              {isZoomed && (
                <span
                  data-testid="pane-zoomed-badge"
                  className="px-1.5 py-0 rounded text-[9.5px] font-semibold uppercase bg-[#0069ff]/25 text-[#93c5fd] border border-[#0080ff]/45 shrink-0"
                >
                  Zoomed
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {onSplitRight && (
                <button
                  type="button"
                  draggable={false}
                  disabled={!canSplitMore}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplitRight();
                  }}
                  data-testid={`pane-split-right-${sessionId}`}
                  title={canSplitMore ? 'Split pane right (Alt+Shift+D)' : 'Maximum 8 panes reached'}
                  aria-label="Split pane right"
                  className="p-0.5 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#60a5fa] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                >
                  <Columns2 className="w-3.5 h-3.5" />
                </button>
              )}
              {onSplitDown && (
                <button
                  type="button"
                  draggable={false}
                  disabled={!canSplitMore}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplitDown();
                  }}
                  data-testid={`pane-split-down-${sessionId}`}
                  title={canSplitMore ? 'Split pane down (Alt+Shift+S)' : 'Maximum 8 panes reached'}
                  aria-label="Split pane down"
                  className="p-0.5 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#60a5fa] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                >
                  <Rows2 className="w-3.5 h-3.5" />
                </button>
              )}
              {onToggleZoom && (
                <button
                  type="button"
                  draggable={false}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleZoom();
                  }}
                  data-testid={`pane-zoom-${sessionId}`}
                  title={isZoomed ? 'Unzoom pane (Alt+Shift+Z)' : 'Zoom pane (Alt+Shift+Z)'}
                  aria-label={isZoomed ? 'Unzoom pane' : 'Zoom pane'}
                  className={`p-0.5 rounded transition-colors ${
                    isZoomed
                      ? 'bg-[#0069ff] text-white'
                      : 'hover:bg-[#262d38] text-[#94a3b8] hover:text-[#60a5fa]'
                  }`}
                >
                  {isZoomed ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              {onClosePane && (
                <button
                  type="button"
                  draggable={false}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClosePane();
                  }}
                  data-testid={`pane-close-${sessionId}`}
                  title="Close split pane (keeps session running)"
                  aria-label="Close split pane"
                  className="p-0.5 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* In-terminal Search Overlay */}
        {searchOpen && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="absolute top-2 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1e242c] text-[#e2e8f0] shadow-xl shadow-black/40 border border-[#2d3540]"
          >
            <Search className="w-3.5 h-3.5 text-[#94a3b8] shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.shiftKey) handleFindPrev();
                  else handleFindNext();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  handleCloseSearch();
                }
              }}
              placeholder="Search terminal..."
              className="w-44 text-[12px] bg-transparent text-[#e2e8f0] placeholder:text-[#94a3b8]/70 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              title="Match case"
              className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold border transition-colors ${
                caseSensitive
                  ? 'bg-[#0069ff] text-white border-[#0069ff]'
                  : 'bg-[#151a21] text-[#94a3b8] border-[#2d3540] hover:text-[#e2e8f0]'
              }`}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setUseRegex((v) => !v)}
              title="Use regular expression"
              className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold border transition-colors ${
                useRegex
                  ? 'bg-[#0069ff] text-white border-[#0069ff]'
                  : 'bg-[#151a21] text-[#94a3b8] border-[#2d3540] hover:text-[#e2e8f0]'
              }`}
            >
              .*
            </button>
            <div className="h-4 w-px bg-[#2d3540] mx-0.5" />
            <button
              type="button"
              onClick={handleFindPrev}
              title="Previous match (Shift+Enter)"
              className="p-1 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFindNext}
              title="Next match (Enter)"
              className="p-1 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleCloseSearch}
              title="Close search (Esc)"
              className="p-1 rounded hover:bg-[#262d38] text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Exited / Error inline banners */}
        {(exitBanner || errorBanner) && (
          <div className="shrink-0 px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-amber-200 text-[12px] flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {errorBanner || exitBanner}
            </span>
            {errorBanner && (
              <button
                type="button"
                onClick={connectWs}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-[11px]"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
            )}
          </div>
        )}

        {/* xterm.js Canvas Mount */}
        <div className="flex-1 min-h-0 min-w-0 w-full px-1.5 py-1.5 overflow-hidden">
          <div
            ref={containerRef}
            data-testid={`xterm-container-${sessionId}`}
            className="w-full h-full"
          />
        </div>

        {/* Floating Jump-to-Bottom Pill (visible when scrolled up in normal buffer) */}
        {isScrolledUp && (
          <button
            type="button"
            data-testid="terminal-scroll-bottom-btn"
            aria-label="Jump to bottom of terminal"
            title="Jump to bottom"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              handleScrollToBottom(false);
            }}
            className="absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] right-3 z-20 min-h-[36px] px-3 py-1.5 rounded-full bg-[#1b2028]/95 hover:bg-[#262d38] active:bg-[#0069ff] border border-[#3b9eff]/50 text-[#f1f5f9] text-[12px] font-semibold shadow-lg shadow-black/50 backdrop-blur-sm inline-flex items-center gap-1.5 touch-manipulation select-none transition-colors"
          >
            <ChevronsDown className="w-4 h-4 text-[#60a5fa]" />
            <span>Bottom</span>
          </button>
        )}
      </div>
    );
  }
);

TerminalPane.displayName = 'TerminalPane';
