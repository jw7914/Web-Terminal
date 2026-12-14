import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Terminal, Plus, AlertCircle, X, RefreshCw } from 'lucide-react';
import { api, setUnauthorizedHandler } from './api';
import type {
  AuthStatus,
  CreateSessionInput,
  PaneStatus,
  ServicesResponse,
  SessionInfo,
  SystemInfo,
  TerminalThemeId,
  WorkspaceView,
} from './types';
import { TERMINAL_THEMES } from './themes';
import { clamp } from './utils/format';
import { Sidebar } from './components/Sidebar';
import { ConsoleToolbar } from './components/ConsoleToolbar';
import { TerminalPane, type TerminalPaneHandle } from './components/TerminalPane';
import {
  TerminalDropOverlay,
  type TerminalDropAction,
  type TerminalSplitDirection,
} from './components/TerminalDropOverlay';
import { FilesDiffsPanel } from './components/FilesDiffsPanel';
import { NewSessionModal } from './components/NewSessionModal';
import { ConfirmModal } from './components/ConfirmModal';
import { PasteModal } from './components/PasteModal';
import { AuthGate } from './components/AuthGate';
import { PasskeysModal } from './components/PasskeysModal';

const STORAGE_THEME_KEY = 'termocean_theme';
const STORAGE_FONT_KEY = 'termocean_font_size';
const STORAGE_SIDEBAR_KEY = 'termocean_sidebar_open';
const STORAGE_SESSION_ORDER_KEY = 'web_terminal_session_order';
const STORAGE_EXPLORER_SPLIT_RATIO_KEY = 'termocean_explorer_split_ratio';
const STORAGE_TERMINAL_SPLIT_RATIO_KEY = 'termocean_terminal_split_ratio';
const STORAGE_TERMINAL_SPLIT_DIR_KEY = 'termocean_terminal_split_direction';

function loadSavedTerminalSplitRatio(): number {
  try {
    const raw = localStorage.getItem(STORAGE_TERMINAL_SPLIT_RATIO_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) return clamp(parsed, 20, 80);
    }
  } catch {
    // ignore
  }
  return 50;
}

function saveTerminalSplitRatio(ratio: number): void {
  try {
    localStorage.setItem(STORAGE_TERMINAL_SPLIT_RATIO_KEY, String(Math.round(ratio * 10) / 10));
  } catch {
    // ignore
  }
}

function loadSavedTerminalSplitDirection(): TerminalSplitDirection {
  try {
    const raw = localStorage.getItem(STORAGE_TERMINAL_SPLIT_DIR_KEY);
    if (raw === 'horizontal' || raw === 'vertical') return raw;
  } catch {
    // ignore
  }
  return 'horizontal';
}

function saveTerminalSplitDirection(dir: TerminalSplitDirection): void {
  try {
    localStorage.setItem(STORAGE_TERMINAL_SPLIT_DIR_KEY, dir);
  } catch {
    // ignore
  }
}

function loadSavedExplorerSplitRatio(): number {
  try {
    const raw = localStorage.getItem(STORAGE_EXPLORER_SPLIT_RATIO_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) return clamp(parsed, 25, 75);
    }
  } catch {
    // ignore
  }
  return 50;
}

function saveExplorerSplitRatio(ratio: number): void {
  try {
    localStorage.setItem(STORAGE_EXPLORER_SPLIT_RATIO_KEY, String(Math.round(ratio * 10) / 10));
  } catch {
    // ignore
  }
}

function loadSavedSessionOrder(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_SESSION_ORDER_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((id): id is string => typeof id === 'string');
      }
    }
  } catch {
    // ignore
  }
  return [];
}

function saveSessionOrder(order: string[]): void {
  try {
    localStorage.setItem(STORAGE_SESSION_ORDER_KEY, JSON.stringify(order));
  } catch {
    // ignore
  }
}

function reconcileSessionOrder(prevOrder: string[], currentSessions: SessionInfo[]): string[] {
  const validIds = new Set(currentSessions.map((s) => s.id));
  const next: string[] = [];
  const seen = new Set<string>();

  for (const id of prevOrder) {
    if (validIds.has(id) && !seen.has(id)) {
      next.push(id);
      seen.add(id);
    }
  }
  for (const s of currentSessions) {
    if (!seen.has(s.id)) {
      next.push(s.id);
      seen.add(s.id);
    }
  }
  return next;
}

function loadSavedSidebarOpen(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_SIDEBAR_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;
}

function loadSavedTheme(): TerminalThemeId {
  try {
    const val = localStorage.getItem(STORAGE_THEME_KEY) as TerminalThemeId | null;
    if (val && val in TERMINAL_THEMES) return val;
  } catch {
    // ignore
  }
  return 'do-dark';
}

function loadSavedFontSize(): number {
  try {
    const raw = localStorage.getItem(STORAGE_FONT_KEY);
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return clamp(parsed, 10, 24);
    }
  } catch {
    // ignore
  }
  return 13;
}

export const App: React.FC = () => {
  // Authentication state
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authLoadError, setAuthLoadError] = useState<string | null>(null);

  // Core server data
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [services, setServices] = useState<ServicesResponse | null>(null);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [sessionOrder, setSessionOrder] = useState<string[]>(loadSavedSessionOrder);
  const [initialLoading, setInitialLoading] = useState(true);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Layout & pane state
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSavedSidebarOpen);
  const [activeView, setActiveView] = useState<WorkspaceView>('terminal');
  const [explorerSplit, setExplorerSplit] = useState(false);
  const [explorerSplitRatio, setExplorerSplitRatio] = useState<number>(
    loadSavedExplorerSplitRatio
  );
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isWideViewport, setIsWideViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [explorerMounted, setExplorerMounted] = useState(false);
  const [lastExplorerTab, setLastExplorerTab] = useState<'files' | 'diffs'>('files');
  const [splitMode, setSplitMode] = useState(false);
  const [splitDirection, setSplitDirection] = useState<TerminalSplitDirection>(
    loadSavedTerminalSplitDirection
  );
  const [terminalSplitRatio, setTerminalSplitRatio] = useState<number>(
    loadSavedTerminalSplitRatio
  );
  const [isDraggingTerminalSplit, setIsDraggingTerminalSplit] = useState(false);
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [primarySessionId, setPrimarySessionId] = useState<string | null>(null);
  const [secondarySessionId, setSecondarySessionId] = useState<string | null>(null);
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Terminal appearance
  const [themeId, setThemeId] = useState<TerminalThemeId>(loadSavedTheme);
  const [fontSize, setFontSize] = useState<number>(loadSavedFontSize);

  // Live pane statuses keyed by sessionId
  const [paneStatuses, setPaneStatuses] = useState<Record<string, PaneStatus>>({});

  // Modals
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<SessionInfo | null>(null);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [passkeysModalOpen, setPasskeysModalOpen] = useState(false);

  // Refs
  const primaryPaneRef = useRef<TerminalPaneHandle>(null);
  const secondaryPaneRef = useRef<TerminalPaneHandle>(null);
  const consoleCardRef = useRef<HTMLDivElement>(null);
  const mainViewportRef = useRef<HTMLElement>(null);
  const terminalPanesContainerRef = useRef<HTMLDivElement>(null);
  const explorerSplitRatioRef = useRef<number>(explorerSplitRatio);
  explorerSplitRatioRef.current = explorerSplitRatio;
  const terminalSplitRatioRef = useRef<number>(terminalSplitRatio);
  terminalSplitRatioRef.current = terminalSplitRatio;
  const dragFitRafRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const terminalDragFitRafRef = useRef<number | null>(null);
  const terminalDragCleanupRef = useRef<(() => void) | null>(null);
  const servicesRef = useRef<ServicesResponse | null>(services);
  servicesRef.current = services;
  const servicesLoadingRef = useRef<boolean>(servicesLoading);
  servicesLoadingRef.current = servicesLoading;
  const bootstrappedRef = useRef(false);
  const isAuthorizedRef = useRef(false);
  const handlingUnauthorizedRef = useRef(false);

  const isAuthorized =
    authStatus !== null && (!authStatus.authRequired || authStatus.authenticated);
  isAuthorizedRef.current = isAuthorized;

  const activeSessionId =
    splitMode && focusedPane === 'secondary' && secondarySessionId
      ? secondarySessionId
      : primarySessionId;

  const getActivePaneHandle = useCallback((): TerminalPaneHandle | null => {
    if (splitMode && focusedPane === 'secondary' && secondaryPaneRef.current) {
      return secondaryPaneRef.current;
    }
    return primaryPaneRef.current;
  }, [splitMode, focusedPane]);

  const activePaneStatus = activeSessionId ? paneStatuses[activeSessionId] ?? null : null;

  // Persist appearance preferences
  const handleThemeChange = (nextTheme: TerminalThemeId) => {
    setThemeId(nextTheme);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, nextTheme);
    } catch {
      // ignore
    }
  };

  const handleFontSizeChange = (delta: number) => {
    setFontSize((prev) => {
      const next = clamp(prev + delta, 10, 24);
      try {
        localStorage.setItem(STORAGE_FONT_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Auth status loader
  const refreshAuthStatus = useCallback(async (showSpinner = false) => {
    if (showSpinner) {
      setAuthLoading(true);
    }
    setAuthLoadError(null);
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
      return status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Terminal server';
      setAuthLoadError(msg);
      return null;
    } finally {
      if (showSpinner) {
        setAuthLoading(false);
      }
    }
  }, []);

  const resetTerminalState = useCallback(() => {
    bootstrappedRef.current = false;
    setInitialLoading(true);
    setBannerError(null);
    setSessions([]);
    setServices(null);
    setServicesLoading(false);
    setPrimarySessionId(null);
    setSecondarySessionId(null);
    setSplitMode(false);
    setFocusedPane('primary');
    setActiveView('terminal');
    setExplorerSplit(false);
    setExplorerMounted(false);
    setDraggingSessionId(null);
    setPaneStatuses({});
    setNewModalOpen(false);
    setConfirmDeleteSession(null);
    setPasteModalOpen(false);
    setPasskeysModalOpen(false);
  }, []);

  const handleUnauthorized = useCallback(() => {
    if (!isAuthorizedRef.current || handlingUnauthorizedRef.current) return;
    handlingUnauthorizedRef.current = true;
    resetTerminalState();
    setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    void refreshAuthStatus(false).finally(() => {
      handlingUnauthorizedRef.current = false;
    });
  }, [resetTerminalState, refreshAuthStatus]);

  const handleAuthenticated = useCallback(async () => {
    handlingUnauthorizedRef.current = false;
    bootstrappedRef.current = false;
    setInitialLoading(true);
    await refreshAuthStatus(false);
  }, [refreshAuthStatus]);

  const handleSignOut = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Proceed to local sign-out state even if session already expired
    }
    resetTerminalState();
    setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    await refreshAuthStatus(false);
  }, [resetTerminalState, refreshAuthStatus]);

  // Register global 401 handler
  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  // Step 1: Check auth status before any protected API calls
  useEffect(() => {
    void refreshAuthStatus(true);
  }, [refreshAuthStatus]);

  // Data fetchers
  const fetchSystem = useCallback(async () => {
    try {
      const data = await api.getSystem();
      setSystem(data);
    } catch {
      // Transient polling error ignored (401 handled globally)
    }
  }, []);

  const fetchSessions = useCallback(async (): Promise<SessionInfo[] | null> => {
    try {
      const list = await api.getSessions();
      setSessions(list);
      const serverOrder = list.map((s) => s.id);
      setSessionOrder(serverOrder);
      saveSessionOrder(serverOrder);
      return list;
    } catch {
      return null;
    }
  }, []);

  const fetchServices = useCallback(async (refresh = false) => {
    setServicesLoading(true);
    try {
      const data = await api.getServices(refresh);
      setServices(data);
    } catch {
      // Silently ignore errors so terminal startup/usage is never blocked
    } finally {
      setServicesLoading(false);
    }
  }, []);

  // Step 2: Bootstrap host & sessions once authorized
  useEffect(() => {
    if (!isAuthorized) return;
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;

    let cancelled = false;
    setInitialLoading(true);
    // Fetch optional Flame service discovery in parallel without blocking terminal bootstrap
    void fetchServices(false);
    (async () => {
      try {
        const [, initialSessions] = await Promise.all([
          fetchSystem(),
          fetchSessions(),
        ]);

        if (cancelled || !isAuthorizedRef.current) return;

        if (initialSessions && initialSessions.length > 0) {
          const preferred =
            initialSessions.find((s) => s.status === 'running') ?? initialSessions[0];
          setPrimarySessionId(preferred.id);
        } else if (initialSessions !== null) {
          // Auto-create a fresh session so the user lands directly in a live terminal
          try {
            const created = await api.createSession({});
            if (!cancelled && isAuthorizedRef.current) {
              setSessions([created]);
              setSessionOrder((prev) => {
                const next = reconcileSessionOrder(prev, [created]);
                saveSessionOrder(next);
                return next;
              });
              setPrimarySessionId(created.id);
            }
          } catch (err) {
            if (!cancelled && isAuthorizedRef.current) {
              setBannerError(
                err instanceof Error ? err.message : 'Unable to start initial terminal session'
              );
            }
          }
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthorized, fetchSystem, fetchSessions, fetchServices]);

  // Poll telemetry every 3 seconds when authorized
  useEffect(() => {
    if (!isAuthorized) return;
    const id = window.setInterval(() => {
      void fetchSystem();
    }, 3000);
    return () => window.clearInterval(id);
  }, [isAuthorized, fetchSystem]);

  // Poll sessions every 8 seconds when authorized (also auto-recovers Flame services if initial fetch failed)
  useEffect(() => {
    if (!isAuthorized) return;
    const sessTimer = window.setInterval(() => {
      void fetchSessions();
      if (servicesRef.current === null && !servicesLoadingRef.current) {
        void fetchServices(false);
      }
    }, 8000);
    return () => {
      window.clearInterval(sessTimer);
    };
  }, [isAuthorized, fetchSessions, fetchServices]);

  // Periodically refresh Flame services every 60 seconds when enabled so live status dots stay fresh
  useEffect(() => {
    if (!isAuthorized) return;
    const svcTimer = window.setInterval(() => {
      if (servicesRef.current?.enabled && !servicesLoadingRef.current) {
        void fetchServices(false);
      }
    }, 60000);
    return () => {
      window.clearInterval(svcTimer);
    };
  }, [isAuthorized, fetchServices]);

  // Sync browser fullscreen events
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleSetSidebarOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setSidebarOpen((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        try {
          localStorage.setItem(STORAGE_SIDEBAR_KEY, String(resolved));
        } catch {
          // ignore
        }
        return resolved;
      });
    },
    []
  );

  const handleToggleSidebar = useCallback(() => {
    handleSetSidebarOpen((v) => !v);
  }, [handleSetSidebarOpen]);

  // Global keyboard shortcut: Alt+B or Ctrl+Shift+B toggles sidebar (never hijacks Ctrl+B for tmux)
  useEffect(() => {
    if (!isAuthorized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const isB = e.code === 'KeyB' || e.key.toLowerCase() === 'b';
      if (!isB) return;

      const isAltB = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
      const isCtrlShiftB = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey;

      if (isAltB || isCtrlShiftB) {
        e.preventDefault();
        handleToggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthorized, handleToggleSidebar]);

  // Track responsive lg breakpoint for horizontal vs stacked Explorer split layout
  useEffect(() => {
    const onResize = () => {
      setIsWideViewport(window.innerWidth >= 1024);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const showTerminal = explorerSplit || activeView === 'terminal';
  const showExplorer = explorerSplit || activeView !== 'terminal';
  const activeExplorerTab: 'files' | 'diffs' =
    activeView === 'files' || activeView === 'diffs' ? activeView : lastExplorerTab;

  const fitTerminalsNow = useCallback(() => {
    primaryPaneRef.current?.fit();
    secondaryPaneRef.current?.fit();
  }, []);

  // Re-fit terminals smoothly immediately & after sidebar transition or layout switch completes
  useEffect(() => {
    if (!showTerminal) return;
    const raf = window.requestAnimationFrame(fitTerminalsNow);
    const t1 = window.setTimeout(fitTerminalsNow, 120);
    const t2 = window.setTimeout(fitTerminalsNow, 240);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [
    sidebarOpen,
    splitMode,
    splitDirection,
    isFullscreen,
    showTerminal,
    explorerSplit,
    isWideViewport,
    fitTerminalsNow,
  ]);

  const handleChangeView = useCallback(
    (nextView: WorkspaceView) => {
      if (nextView === 'terminal') {
        setExplorerSplit(false);
        setActiveView('terminal');
        window.setTimeout(() => getActivePaneHandle()?.focus(), 30);
        return;
      }
      setExplorerMounted(true);
      setLastExplorerTab(nextView);
      setActiveView(nextView);
    },
    [getActivePaneHandle]
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      terminalDragCleanupRef.current?.();
    };
  }, []);

  // Global safety net so drag-to-split overlay never gets stuck if drag ends outside drop targets
  useEffect(() => {
    if (!draggingSessionId) return;
    const clearDrag = () => setDraggingSessionId(null);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
    };
  }, [draggingSessionId]);

  const handleDragSessionStart = useCallback((sessionId: string) => {
    setDraggingSessionId(sessionId);
  }, []);

  const handleDragSessionEnd = useCallback(() => {
    setDraggingSessionId(null);
  }, []);

  const handleToggleSplitDirection = useCallback(() => {
    setSplitDirection((prev) => {
      const next: TerminalSplitDirection = prev === 'horizontal' ? 'vertical' : 'horizontal';
      saveTerminalSplitDirection(next);
      return next;
    });
  }, []);

  const handleResetTerminalSplitRatio = useCallback(() => {
    setTerminalSplitRatio(50);
    terminalSplitRatioRef.current = 50;
    saveTerminalSplitRatio(50);
    window.requestAnimationFrame(fitTerminalsNow);
    window.setTimeout(fitTerminalsNow, 60);
  }, [fitTerminalsNow]);

  const handleTerminalSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const container = terminalPanesContainerRef.current;
      if (!container) return;

      setIsDraggingTerminalSplit(true);
      const horizontal = splitDirection === 'horizontal';
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const scheduleFit = () => {
        if (terminalDragFitRafRef.current !== null) return;
        terminalDragFitRafRef.current = window.requestAnimationFrame(() => {
          terminalDragFitRafRef.current = null;
          fitTerminalsNow();
        });
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const rawPct = horizontal
          ? ((moveEvent.clientX - rect.left) / Math.max(rect.width, 1)) * 100
          : ((moveEvent.clientY - rect.top) / Math.max(rect.height, 1)) * 100;
        const clamped = clamp(rawPct, 20, 80);
        terminalSplitRatioRef.current = clamped;
        setTerminalSplitRatio(clamped);
        scheduleFit();
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        terminalDragCleanupRef.current = null;
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        if (terminalDragFitRafRef.current !== null) {
          window.cancelAnimationFrame(terminalDragFitRafRef.current);
          terminalDragFitRafRef.current = null;
        }
        setIsDraggingTerminalSplit(false);
        saveTerminalSplitRatio(terminalSplitRatioRef.current);
        window.requestAnimationFrame(fitTerminalsNow);
        window.setTimeout(fitTerminalsNow, 80);
      };

      terminalDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [splitDirection, fitTerminalsNow]
  );

  const handleTerminalSplitDividerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const decKey = splitDirection === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
      const incKey = splitDirection === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
      if (e.key === decKey || e.key === incKey) {
        e.preventDefault();
        const delta = e.key === decKey ? -2 : 2;
        const next = clamp(terminalSplitRatioRef.current + delta, 20, 80);
        terminalSplitRatioRef.current = next;
        setTerminalSplitRatio(next);
        saveTerminalSplitRatio(next);
        window.requestAnimationFrame(fitTerminalsNow);
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        handleResetTerminalSplitRatio();
      }
    },
    [splitDirection, fitTerminalsNow, handleResetTerminalSplitRatio]
  );

  const handleDropSessionOnTerminal = useCallback(
    (draggedId: string, action: TerminalDropAction) => {
      if (!draggedId || !sessions.some((s) => s.id === draggedId)) return;

      const { zone, targetPane } = action;
      const focusAfter = (pane: 'primary' | 'secondary') => {
        window.setTimeout(() => {
          if (pane === 'secondary') {
            secondaryPaneRef.current?.focus();
          } else {
            primaryPaneRef.current?.focus();
          }
          fitTerminalsNow();
        }, 40);
      };

      // Case 1 & 2: Single pane mode
      if (!splitMode || !secondarySessionId) {
        if (draggedId === primarySessionId) return;
        if (!primarySessionId || zone === 'center') {
          setPrimarySessionId(draggedId);
          setFocusedPane('primary');
          focusAfter('primary');
          return;
        }
        const nextDir: TerminalSplitDirection =
          zone === 'top' || zone === 'bottom' ? 'vertical' : 'horizontal';
        setSplitDirection(nextDir);
        saveTerminalSplitDirection(nextDir);
        setSplitMode(true);
        if (zone === 'left' || zone === 'top') {
          setPrimarySessionId(draggedId);
          setSecondarySessionId(primarySessionId);
          setFocusedPane('primary');
          focusAfter('primary');
        } else {
          setSecondarySessionId(draggedId);
          setFocusedPane('secondary');
          focusAfter('secondary');
        }
        return;
      }

      // Case 3: Already in split mode and dragging one of the active split panes
      if (draggedId === primarySessionId || draggedId === secondarySessionId) {
        const otherId =
          draggedId === primarySessionId ? secondarySessionId : primarySessionId;
        if (!otherId) return;

        if (zone === 'center') {
          if (draggedId === primarySessionId && targetPane === 'secondary') {
            setPrimarySessionId(otherId);
            setSecondarySessionId(draggedId);
            setFocusedPane('secondary');
            focusAfter('secondary');
          } else if (draggedId === secondarySessionId && targetPane === 'primary') {
            setPrimarySessionId(draggedId);
            setSecondarySessionId(otherId);
            setFocusedPane('primary');
            focusAfter('primary');
          }
          return;
        }

        const nextDir: TerminalSplitDirection =
          zone === 'top' || zone === 'bottom' ? 'vertical' : 'horizontal';
        setSplitDirection(nextDir);
        saveTerminalSplitDirection(nextDir);
        if (zone === 'left' || zone === 'top') {
          setPrimarySessionId(draggedId);
          setSecondarySessionId(otherId);
          setFocusedPane('primary');
          focusAfter('primary');
        } else {
          setPrimarySessionId(otherId);
          setSecondarySessionId(draggedId);
          setFocusedPane('secondary');
          focusAfter('secondary');
        }
        return;
      }

      // Case 4: Already in split mode and dragging a 3rd session
      if (zone === 'center') {
        if (targetPane === 'secondary') {
          setSecondarySessionId(draggedId);
          setFocusedPane('secondary');
          focusAfter('secondary');
        } else {
          setPrimarySessionId(draggedId);
          setFocusedPane('primary');
          focusAfter('primary');
        }
        return;
      }

      const nextDir: TerminalSplitDirection =
        zone === 'top' || zone === 'bottom' ? 'vertical' : 'horizontal';
      setSplitDirection(nextDir);
      saveTerminalSplitDirection(nextDir);
      if (zone === 'left' || zone === 'top') {
        setPrimarySessionId(draggedId);
        setFocusedPane('primary');
        focusAfter('primary');
      } else {
        setSecondarySessionId(draggedId);
        setFocusedPane('secondary');
        focusAfter('secondary');
      }
    },
    [sessions, splitMode, primarySessionId, secondarySessionId, fitTerminalsNow]
  );

  const handleToggleExplorerSplit = useCallback(() => {
    if (explorerSplit) {
      setExplorerSplit(false);
      setActiveView('terminal');
      window.setTimeout(() => getActivePaneHandle()?.focus(), 30);
    } else {
      setExplorerMounted(true);
      setExplorerSplit(true);
    }
  }, [explorerSplit, getActivePaneHandle]);

  const handleExpandExplorer = useCallback(() => {
    setExplorerSplit(false);
    setActiveView(activeExplorerTab);
  }, [activeExplorerTab]);

  const handleCloseExplorer = useCallback(() => {
    setExplorerSplit(false);
    setActiveView('terminal');
    window.setTimeout(() => getActivePaneHandle()?.focus(), 30);
  }, [getActivePaneHandle]);

  const handleResetSplitRatio = useCallback(() => {
    setExplorerSplitRatio(50);
    saveExplorerSplitRatio(50);
    window.requestAnimationFrame(fitTerminalsNow);
    window.setTimeout(fitTerminalsNow, 60);
  }, [fitTerminalsNow]);

  const handleSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const container = mainViewportRef.current;
      if (!container) return;

      setIsDraggingSplit(true);
      const horizontal = window.innerWidth >= 1024;
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const scheduleFit = () => {
        if (dragFitRafRef.current !== null) return;
        dragFitRafRef.current = window.requestAnimationFrame(() => {
          dragFitRafRef.current = null;
          fitTerminalsNow();
        });
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const rawPct = horizontal
          ? ((moveEvent.clientX - rect.left) / Math.max(rect.width, 1)) * 100
          : ((moveEvent.clientY - rect.top) / Math.max(rect.height, 1)) * 100;
        const clamped = clamp(rawPct, 25, 75);
        explorerSplitRatioRef.current = clamped;
        setExplorerSplitRatio(clamped);
        scheduleFit();
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        dragCleanupRef.current = null;
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        if (dragFitRafRef.current !== null) {
          window.cancelAnimationFrame(dragFitRafRef.current);
          dragFitRafRef.current = null;
        }
        setIsDraggingSplit(false);
        saveExplorerSplitRatio(explorerSplitRatioRef.current);
        window.requestAnimationFrame(fitTerminalsNow);
        window.setTimeout(fitTerminalsNow, 80);
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [fitTerminalsNow]
  );

  const handleSplitDividerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const decKey = isWideViewport ? 'ArrowLeft' : 'ArrowUp';
      const incKey = isWideViewport ? 'ArrowRight' : 'ArrowDown';
      if (e.key === decKey || e.key === incKey) {
        e.preventDefault();
        const delta = e.key === decKey ? -2 : 2;
        const next = clamp(explorerSplitRatioRef.current + delta, 25, 75);
        explorerSplitRatioRef.current = next;
        setExplorerSplitRatio(next);
        saveExplorerSplitRatio(next);
        window.requestAnimationFrame(fitTerminalsNow);
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        handleResetSplitRatio();
      }
    },
    [isWideViewport, fitTerminalsNow, handleResetSplitRatio]
  );

  // Session actions
  const handleCreateSession = useCallback(
    async (input: CreateSessionInput = {}, targetPane?: 'primary' | 'secondary') => {
      setBannerError(null);
      try {
        const payload: CreateSessionInput = { ...input };
        if (typeof payload.name === 'string') {
          const trimmed = payload.name.trim();
          if (trimmed) {
            payload.name = trimmed;
          } else {
            delete payload.name;
          }
        }
        const created = await api.createSession(payload);
        setSessions((prev) => {
          if (prev.some((s) => s.id === created.id)) return prev;
          return [...prev, created];
        });
        setSessionOrder((prev) => {
          if (prev.includes(created.id)) return prev;
          const next = [...prev, created.id];
          saveSessionOrder(next);
          return next;
        });
        if (targetPane === 'secondary') {
          setSecondarySessionId(created.id);
          setSplitMode(true);
          setFocusedPane('secondary');
        } else if (splitMode && focusedPane === 'secondary' && !targetPane) {
          setSecondarySessionId(created.id);
        } else {
          setPrimarySessionId(created.id);
          setFocusedPane('primary');
        }
        if (!explorerSplit) {
          setActiveView('terminal');
        } else {
          window.setTimeout(() => {
            if (targetPane === 'secondary' || (splitMode && focusedPane === 'secondary')) {
              secondaryPaneRef.current?.focus();
            } else {
              primaryPaneRef.current?.focus();
            }
          }, 30);
        }
        return created;
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Failed to create session');
        throw err;
      }
    },
    [splitMode, focusedPane, explorerSplit]
  );

  const handleQuickCreateSession = useCallback(() => {
    void handleCreateSession({});
  }, [handleCreateSession]);

  const handleSelectSession = useCallback(
    (id: string) => {
      if (!explorerSplit) {
        setActiveView('terminal');
      }
      if (!splitMode) {
        setPrimarySessionId(id);
        setFocusedPane('primary');
        setTimeout(() => primaryPaneRef.current?.focus(), 30);
        return;
      }

      // In split mode: if already shown in one of the panes, focus it; otherwise load into focused pane
      if (id === primarySessionId) {
        setFocusedPane('primary');
        setTimeout(() => primaryPaneRef.current?.focus(), 30);
      } else if (id === secondarySessionId) {
        setFocusedPane('secondary');
        setTimeout(() => secondaryPaneRef.current?.focus(), 30);
      } else if (focusedPane === 'secondary') {
        setSecondarySessionId(id);
        setTimeout(() => secondaryPaneRef.current?.focus(), 30);
      } else {
        setPrimarySessionId(id);
        setTimeout(() => primaryPaneRef.current?.focus(), 30);
      }
    },
    [splitMode, primarySessionId, secondarySessionId, focusedPane, explorerSplit]
  );

  const handleOpenInSplit = useCallback(
    async (id: string) => {
      if (!explorerSplit) {
        setActiveView('terminal');
      }
      if (!primarySessionId) {
        setPrimarySessionId(id);
        return;
      }
      if (id === primarySessionId) {
        // Need another session for the right pane
        const other = sessions.find((s) => s.id !== id);
        if (other) {
          setSecondarySessionId(other.id);
          setSplitMode(true);
          setFocusedPane('secondary');
        } else {
          await handleCreateSession({}, 'secondary');
        }
      } else {
        setSecondarySessionId(id);
        setSplitMode(true);
        setFocusedPane('secondary');
      }
    },
    [primarySessionId, sessions, handleCreateSession, explorerSplit]
  );

  const handleToggleSplitMode = useCallback(async () => {
    if (splitMode) {
      if (focusedPane === 'secondary' && secondarySessionId) {
        setPrimarySessionId(secondarySessionId);
      }
      setSplitMode(false);
      setFocusedPane('primary');
      return;
    }

    // Turn split mode ON
    const other = sessions.find((s) => s.id !== primarySessionId);
    if (other) {
      setSecondarySessionId(other.id);
      setSplitMode(true);
      setFocusedPane('secondary');
    } else {
      try {
        await handleCreateSession({}, 'secondary');
      } catch {
        // Error banner already shown
      }
    }
  }, [splitMode, focusedPane, secondarySessionId, sessions, primarySessionId, handleCreateSession]);

  const handleRenameSession = useCallback(async (id: string, name: string) => {
    try {
      const updated = await api.renameSession(id, name);
      setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to rename session');
    }
  }, []);

  const executeDeleteSession = useCallback(
    async (session: SessionInfo) => {
      try {
        await api.deleteSession(session.id);
        setSessions((prev) => {
          const remaining = prev.filter((s) => s.id !== session.id);

          if (session.id === primarySessionId) {
            const fallback =
              remaining.find((s) => s.id !== secondarySessionId) ?? remaining[0] ?? null;
            setPrimarySessionId(fallback ? fallback.id : null);
          }

          if (session.id === secondarySessionId) {
            const fallback = remaining.find((s) => s.id !== primarySessionId) ?? null;
            if (fallback) {
              setSecondarySessionId(fallback.id);
            } else {
              setSecondarySessionId(null);
              setSplitMode(false);
              setFocusedPane('primary');
            }
          }

          return remaining;
        });
        setSessionOrder((prev) => {
          const next = prev.filter((id) => id !== session.id);
          saveSessionOrder(next);
          return next;
        });
        setPaneStatuses((prev) => {
          const next = { ...prev };
          delete next[session.id];
          return next;
        });
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Failed to close session');
      }
    },
    [primarySessionId, secondarySessionId]
  );

  const handleRequestDeleteSession = useCallback(
    (session: SessionInfo) => {
      if (session.status === 'running') {
        setConfirmDeleteSession(session);
      } else {
        void executeDeleteSession(session);
      }
    },
    [executeDeleteSession]
  );

  const orderedSessions = useMemo(() => {
    if (sessions.length <= 1) return sessions;
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const result: SessionInfo[] = [];
    const seen = new Set<string>();
    for (const id of sessionOrder) {
      const s = byId.get(id);
      if (s && !seen.has(id)) {
        result.push(s);
        seen.add(id);
      }
    }
    for (const s of sessions) {
      if (!seen.has(s.id)) {
        result.push(s);
        seen.add(s.id);
      }
    }
    return result;
  }, [sessions, sessionOrder]);

  const handleReorderSessions = useCallback(
    (draggedId: string, targetId: string, position: 'before' | 'after') => {
      if (!draggedId || !targetId || draggedId === targetId) return;
      const baseOrder = reconcileSessionOrder(sessionOrder, sessions);
      if (!baseOrder.includes(draggedId)) return;

      const next = baseOrder.filter((id) => id !== draggedId);
      const targetIdx = next.indexOf(targetId);
      if (targetIdx === -1) return;

      const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
      next.splice(insertIdx, 0, draggedId);
      setSessionOrder(next);
      saveSessionOrder(next);
      void api.reorderSessions(next).catch(() => {
        // Non-fatal: local order is already updated and next poll will reconcile
      });
    },
    [sessionOrder, sessions]
  );

  // Pane callbacks
  const handlePaneStatusChange = useCallback((sessionId: string, status: PaneStatus) => {
    setPaneStatuses((prev) => ({ ...prev, [sessionId]: status }));
  }, []);

  const handleSessionUpdate = useCallback((updated: SessionInfo) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s))
    );
  }, []);

  const handleSessionExit = useCallback((sessionId: string, exitCode: number | null) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId ? { ...s, status: 'exited', exitCode } : s
      )
    );
  }, []);

  // Toolbar helpers
  const handlePasteClipboard = useCallback(async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        const text = await navigator.clipboard.readText();
        if (text) {
          getActivePaneHandle()?.sendInput(text);
          return;
        }
      }
    } catch {
      // Fall back to paste modal
    }
    setPasteModalOpen(true);
  }, [getActivePaneHandle]);

  const handleDownloadTranscript = useCallback(() => {
    if (!activeSessionId) return;
    const url = api.getTranscriptUrl(activeSessionId);
    const link = document.createElement('a');
    link.href = url;
    link.download = `transcript-${activeSessionId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [activeSessionId]);

  const handleToggleFullscreen = useCallback(async () => {
    const el = consoleCardRef.current;
    if (!isFullscreen) {
      setIsFullscreen(true);
      try {
        if (el && el.requestFullscreen) {
          await el.requestFullscreen();
        }
      } catch {
        // CSS fixed fullscreen fallback stays active
      }
    } else {
      setIsFullscreen(false);
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch {
        // ignore
      }
    }
  }, [isFullscreen]);

  const primarySession = sessions.find((s) => s.id === primarySessionId) ?? null;
  const secondarySession = sessions.find((s) => s.id === secondarySessionId) ?? null;
  const activeSessionObj =
    splitMode && focusedPane === 'secondary' && secondarySession
      ? secondarySession
      : primarySession;
  const activeSessionCwd = activeSessionObj?.cwd || system?.cwd || '';

  // Minimal dark loading screen while checking auth status
  if (authLoading) {
    return (
      <div
        data-testid="auth-loading"
        className="h-screen w-screen flex flex-col items-center justify-center bg-[#0b1220] text-[#f1f5f9] gap-3.5"
      >
        <div className="w-10 h-10 rounded-xl bg-[#0069ff] flex items-center justify-center shadow-lg shadow-[#0069ff]/35">
          <Terminal className="w-5 h-5 text-white" strokeWidth={2.4} />
        </div>
        <div className="flex items-center gap-2 text-[13px] text-[#94a3b8]">
          <span className="w-3.5 h-3.5 rounded-full border-2 border-[#0069ff] border-t-transparent animate-spin" />
          <span>Checking session...</span>
        </div>
      </div>
    );
  }

  // Network/server error while fetching initial auth status
  if (!authStatus) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#0b1220] text-[#f1f5f9] p-6">
        <div className="w-full max-w-sm rounded-2xl bg-[#1b2028] border border-[#2d3540] p-6 text-center space-y-4 shadow-2xl">
          <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 text-red-400 flex items-center justify-center mx-auto">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-[15px] font-semibold text-[#f1f5f9]">Unable to Connect</h2>
            <p className="text-[12.5px] text-[#94a3b8] mt-1">
              {authLoadError || 'Could not verify authentication status with the server.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshAuthStatus(true)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] text-white text-[13px] font-semibold transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  // Passkey Authentication Gate
  if (authStatus.authRequired && !authStatus.authenticated) {
    return <AuthGate status={authStatus} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-[#0b1220] text-[#031b4e]">
      {/* Left Collapsible DigitalOcean Navy Sidebar */}
      <Sidebar
        open={sidebarOpen}
        onCloseMobile={() => handleSetSidebarOpen(false)}
        system={system}
        services={services}
        servicesLoading={servicesLoading}
        onRefreshServices={(force) => void fetchServices(Boolean(force))}
        sessions={orderedSessions}
        primarySessionId={primarySessionId}
        secondarySessionId={secondarySessionId}
        splitMode={splitMode}
        splitDirection={splitDirection}
        activeSessionId={activeSessionId}
        fontSize={fontSize}
        themeId={themeId}
        onQuickCreateSession={handleQuickCreateSession}
        onOpenNewSessionModal={() => setNewModalOpen(true)}
        onSelectSession={handleSelectSession}
        onOpenInSplit={(id) => void handleOpenInSplit(id)}
        onRenameSession={handleRenameSession}
        onRequestDeleteSession={handleRequestDeleteSession}
        onReorderSessions={handleReorderSessions}
        onDragSessionStart={handleDragSessionStart}
        onDragSessionEnd={handleDragSessionEnd}
        onFontSizeChange={handleFontSizeChange}
        onThemeChange={handleThemeChange}
        onDownloadTranscript={handleDownloadTranscript}
        authRequired={authStatus.authRequired}
        onOpenPasskeysModal={() => setPasskeysModalOpen(true)}
        onSignOut={() => void handleSignOut()}
      />

      {/* Right Main Workspace: Single 40px Top Bar + Edge-to-Edge Terminal */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <div
          ref={consoleCardRef}
          className={`flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden ${
            isFullscreen ? 'fixed inset-0 z-50 bg-[#0b1220]' : ''
          }`}
        >
          {/* Single Ultra-Slim Top Bar (40px) */}
          <ConsoleToolbar
            sidebarOpen={sidebarOpen}
            onToggleSidebar={handleToggleSidebar}
            activeView={activeView}
            explorerSplit={explorerSplit}
            explorerTab={activeExplorerTab}
            onChangeView={handleChangeView}
            onToggleExplorerSplit={handleToggleExplorerSplit}
            sessions={orderedSessions}
            primarySessionId={primarySessionId}
            secondarySessionId={secondarySessionId}
            splitMode={splitMode}
            splitDirection={splitDirection}
            focusedPane={focusedPane}
            activePaneStatus={activePaneStatus}
            isFullscreen={isFullscreen}
            onSelectSession={handleSelectSession}
            onQuickCreateSession={handleQuickCreateSession}
            onRequestDeleteSession={handleRequestDeleteSession}
            onReorderSessions={handleReorderSessions}
            onDragSessionStart={handleDragSessionStart}
            onDragSessionEnd={handleDragSessionEnd}
            onToggleSplitMode={() => void handleToggleSplitMode()}
            onToggleSearch={() => getActivePaneHandle()?.toggleSearch()}
            onSendControlKey={(seq) => getActivePaneHandle()?.sendInput(seq)}
            onClearTerminal={() => getActivePaneHandle()?.clearTerminal()}
            onCopySelection={async () =>
              (await getActivePaneHandle()?.copySelection()) ?? false
            }
            onPasteClipboard={() => void handlePasteClipboard()}
            onToggleFullscreen={() => void handleToggleFullscreen()}
            onReconnect={() => getActivePaneHandle()?.reconnect()}
          />

          {/* Optional Inline Error Banner */}
          {bannerError && (
            <div className="shrink-0 px-3 py-1.5 bg-red-950/90 border-b border-red-500/40 text-red-200 text-[12px] flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-400" />
                {bannerError}
              </span>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="p-0.5 rounded hover:bg-red-900/60"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Edge-to-Edge Workspace Viewport (Terminal stays mounted when hidden!) */}
          <main
            ref={mainViewportRef}
            data-split-mode={explorerSplit ? 'true' : 'false'}
            className={`flex-1 flex min-h-0 min-w-0 relative p-0 overflow-hidden ${
              explorerSplit ? (isWideViewport ? 'flex-row' : 'flex-col') : ''
            }`}
          >
            <div
              data-testid="terminal-workspace"
              style={
                showTerminal && explorerSplit
                  ? isWideViewport
                    ? { flexBasis: `${explorerSplitRatio}%`, width: `${explorerSplitRatio}%` }
                    : { flexBasis: `${explorerSplitRatio}%`, height: `${explorerSplitRatio}%` }
                  : undefined
              }
              className={
                !showTerminal
                  ? 'hidden'
                  : explorerSplit
                    ? 'relative shrink-0 flex min-h-0 min-w-0 overflow-hidden'
                    : 'relative flex-1 flex min-h-0 min-w-0 overflow-hidden'
              }
            >
              {initialLoading ? (
                <div className="flex-1 flex flex-col items-center justify-center bg-[#0b1220] text-slate-300 gap-3">
                  <div className="w-8 h-8 rounded-full border-2 border-[#0069ff] border-t-transparent animate-spin" />
                  <p className="text-[13px] font-medium">Initializing Web Console...</p>
                </div>
              ) : !primarySession ? (
                <div className="flex-1 flex flex-col items-center justify-center bg-[#0b1220] text-slate-300 gap-4 p-6 text-center">
                  <div className="w-12 h-12 rounded-xl bg-[#0069ff]/15 border border-[#0069ff]/30 flex items-center justify-center text-[#3b9eff]">
                    <Terminal className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-[15px] font-semibold text-white">
                      No Active Console Session
                    </h3>
                    <p className="text-[12px] text-slate-400 mt-1">
                      Launch a new shell session to interact with this host.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleQuickCreateSession}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[13px] font-semibold shadow-sm transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Launch Console
                  </button>
                </div>
              ) : (
                <div
                  ref={terminalPanesContainerRef}
                  data-terminal-split-direction={splitDirection}
                  className={`flex-1 flex min-h-0 min-w-0 overflow-hidden ${
                    splitMode && secondarySession && splitDirection === 'vertical'
                      ? 'flex-col'
                      : 'flex-row'
                  }`}
                >
                  {/* Primary (Left / Top) Terminal Pane wrapper kept stable across split toggles */}
                  <div
                    style={
                      splitMode && secondarySession
                        ? splitDirection === 'horizontal'
                          ? {
                              flexBasis: `${terminalSplitRatio}%`,
                              width: `${terminalSplitRatio}%`,
                            }
                          : {
                              flexBasis: `${terminalSplitRatio}%`,
                              height: `${terminalSplitRatio}%`,
                            }
                        : undefined
                    }
                    className={
                      splitMode && secondarySession
                        ? 'shrink-0 flex min-h-0 min-w-0 overflow-hidden'
                        : 'flex-1 flex min-h-0 min-w-0 overflow-hidden'
                    }
                  >
                    <TerminalPane
                      key={primarySession.id}
                      ref={primaryPaneRef}
                      sessionId={primarySession.id}
                      sessionName={primarySession.name}
                      themeId={themeId}
                      fontSize={fontSize}
                      isFocused={!splitMode || focusedPane === 'primary'}
                      showPaneHeader={splitMode}
                      paneLabel={splitDirection === 'vertical' ? 'Top' : 'Left'}
                      splitDirection={splitDirection}
                      onFocusPane={() => setFocusedPane('primary')}
                      onStatusChange={handlePaneStatusChange}
                      onSessionUpdate={handleSessionUpdate}
                      onSessionExit={handleSessionExit}
                      onUnauthorized={handleUnauthorized}
                      onToggleSplitDirection={handleToggleSplitDirection}
                      onDragSessionStart={handleDragSessionStart}
                      onDragSessionEnd={handleDragSessionEnd}
                      onClosePane={
                        splitMode && secondarySession
                          ? () => {
                              setPrimarySessionId(secondarySession.id);
                              setSecondarySessionId(null);
                              setSplitMode(false);
                              setFocusedPane('primary');
                            }
                          : undefined
                      }
                    />
                  </div>

                  {/* Draggable Terminal Split Divider */}
                  {splitMode && secondarySession && (
                    <div
                      role="separator"
                      tabIndex={0}
                      aria-orientation={splitDirection === 'horizontal' ? 'vertical' : 'horizontal'}
                      aria-label="Resize split terminal panes"
                      aria-valuenow={Math.round(terminalSplitRatio)}
                      aria-valuemin={20}
                      aria-valuemax={80}
                      data-testid="terminal-split-divider"
                      title="Drag to resize • Double-click to reset 50/50"
                      onPointerDown={handleTerminalSplitPointerDown}
                      onDoubleClick={handleResetTerminalSplitRatio}
                      onKeyDown={handleTerminalSplitDividerKeyDown}
                      className={`group shrink-0 select-none touch-none flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0080ff] ${
                        splitDirection === 'horizontal'
                          ? 'w-1.5 cursor-col-resize border-x border-[#1e2c45]'
                          : 'h-1.5 cursor-row-resize border-y border-[#1e2c45]'
                      } ${
                        isDraggingTerminalSplit
                          ? 'bg-[#0069ff]/45 border-[#0080ff]'
                          : 'bg-[#121824] hover:bg-[#0069ff]/30'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`rounded-full transition-colors ${
                          splitDirection === 'horizontal' ? 'w-0.5 h-8' : 'h-0.5 w-8'
                        } ${
                          isDraggingTerminalSplit
                            ? 'bg-[#60a5fa]'
                            : 'bg-[#334155] group-hover:bg-[#60a5fa]'
                        }`}
                      />
                    </div>
                  )}

                  {/* Secondary (Right / Bottom) Terminal Pane when Split Mode is active */}
                  {splitMode && secondarySession && (
                    <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
                      <TerminalPane
                        key={`split-${secondarySession.id}`}
                        ref={secondaryPaneRef}
                        sessionId={secondarySession.id}
                        sessionName={secondarySession.name}
                        themeId={themeId}
                        fontSize={fontSize}
                        isFocused={focusedPane === 'secondary'}
                        showPaneHeader={true}
                        paneLabel={splitDirection === 'vertical' ? 'Bottom' : 'Right'}
                        splitDirection={splitDirection}
                        onFocusPane={() => setFocusedPane('secondary')}
                        onStatusChange={handlePaneStatusChange}
                        onSessionUpdate={handleSessionUpdate}
                        onSessionExit={handleSessionExit}
                        onUnauthorized={handleUnauthorized}
                        onToggleSplitDirection={handleToggleSplitDirection}
                        onDragSessionStart={handleDragSessionStart}
                        onDragSessionEnd={handleDragSessionEnd}
                        onClosePane={() => {
                          setSplitMode(false);
                          setFocusedPane('primary');
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Drag-and-Drop Terminal Split Capture & Preview Overlay */}
              {draggingSessionId && primarySession && (
                <TerminalDropOverlay
                  draggingSessionId={draggingSessionId}
                  draggingSessionName={
                    sessions.find((s) => s.id === draggingSessionId)?.name
                  }
                  primarySessionId={primarySessionId}
                  secondarySessionId={secondarySessionId}
                  splitMode={splitMode && Boolean(secondarySession)}
                  splitDirection={splitDirection}
                  terminalSplitRatio={terminalSplitRatio}
                  onDropSession={handleDropSessionOnTerminal}
                  onDragEndCleanup={handleDragSessionEnd}
                />
              )}
            </div>

            {/* Draggable Split Divider (Terminal <-> Files & Diffs) */}
            {explorerSplit && (
              <div
                role="separator"
                tabIndex={0}
                aria-orientation={isWideViewport ? 'vertical' : 'horizontal'}
                aria-label="Resize Terminal and Files/Diffs split pane"
                aria-valuenow={Math.round(explorerSplitRatio)}
                aria-valuemin={25}
                aria-valuemax={75}
                data-testid="explorer-split-divider"
                title="Drag to resize • Double-click to reset 50/50"
                onPointerDown={handleSplitPointerDown}
                onDoubleClick={handleResetSplitRatio}
                onKeyDown={handleSplitDividerKeyDown}
                className={`group shrink-0 select-none touch-none flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0080ff] ${
                  isWideViewport
                    ? 'w-1.5 cursor-col-resize border-x border-[#1e2634]'
                    : 'h-1.5 cursor-row-resize border-y border-[#1e2634]'
                } ${
                  isDraggingSplit
                    ? 'bg-[#0069ff]/45 border-[#0080ff]'
                    : 'bg-[#121824] hover:bg-[#0069ff]/30'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-full transition-colors ${
                    isWideViewport ? 'w-0.5 h-8' : 'h-0.5 w-8'
                  } ${
                    isDraggingSplit
                      ? 'bg-[#60a5fa]'
                      : 'bg-[#334155] group-hover:bg-[#60a5fa]'
                  }`}
                />
              </div>
            )}

            {explorerMounted && (
              <FilesDiffsPanel
                activeView={activeExplorerTab}
                isVisible={showExplorer}
                isSplitMode={explorerSplit}
                activeSessionCwd={activeSessionCwd}
                activeSessionName={activeSessionObj?.name}
                onChangeView={handleChangeView}
                onToggleSplitMode={handleToggleExplorerSplit}
                onExpandExplorer={handleExpandExplorer}
                onCloseExplorer={handleCloseExplorer}
              />
            )}
          </main>
        </div>
      </div>

      {/* Modals */}
      <NewSessionModal
        open={newModalOpen}
        system={system}
        sessions={orderedSessions}
        onClose={() => setNewModalOpen(false)}
        onCreate={async (input) => {
          await handleCreateSession(input);
        }}
      />

      <ConfirmModal
        open={confirmDeleteSession !== null}
        title="Kill Active Console?"
        message={
          confirmDeleteSession
            ? `Session "${confirmDeleteSession.name}" (PID ${confirmDeleteSession.pid}) is currently running. Closing it will terminate its shell process and discard its scrollback buffer.`
            : ''
        }
        confirmLabel="Kill Session"
        onConfirm={() => {
          if (confirmDeleteSession) {
            const target = confirmDeleteSession;
            setConfirmDeleteSession(null);
            void executeDeleteSession(target);
          }
        }}
        onCancel={() => setConfirmDeleteSession(null)}
      />

      <PasteModal
        open={pasteModalOpen}
        onClose={() => setPasteModalOpen(false)}
        onPaste={(text) => getActivePaneHandle()?.sendInput(text)}
      />

      {authStatus.authRequired && (
        <PasskeysModal
          open={passkeysModalOpen}
          authStatus={authStatus}
          onClose={() => setPasskeysModalOpen(false)}
          onPasskeysChanged={async () => {
            await refreshAuthStatus(false);
          }}
        />
      )}
    </div>
  );
};

export default App;
