import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Terminal, Plus, AlertCircle, X, RefreshCw } from 'lucide-react';
import { ApiError, api, setUnauthorizedHandler } from './api';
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
import { TerminalSplitTree } from './components/TerminalSplitTree';
import { MobileKeybar } from './components/MobileKeybar';
import {
  MAX_PANES,
  applyPresetLayout,
  countLeaves,
  createLeaf,
  deserializePaneTree,
  equalizeSplits,
  findAdjacentLeaf,
  findLeaf,
  findLeafBySession,
  listLeaves,
  moveOrDropSession,
  reconcilePaneTree,
  removeLeaf,
  replaceLeafSession,
  serializePaneTree,
  splitLeaf,
  updateSplitRatio,
  type DropZone,
  type PaneNode,
  type PanePreset,
  type SplitDirection,
} from './utils/paneTree';
import { FilesDiffsPanel } from './components/FilesDiffsPanel';
import { NewSessionModal } from './components/NewSessionModal';
import { ConfirmModal } from './components/ConfirmModal';
import { PasteModal } from './components/PasteModal';
import { AuthGate } from './components/AuthGate';
import { AccessModal } from './components/AccessModal';
import {
  clearUrlState,
  readUrlState,
  syncUrlState,
  type ExplorerUrlState,
  type WorkspaceUrlState,
} from './utils/urlState';

const STORAGE_THEME_KEY = 'termocean_theme';
const STORAGE_FONT_KEY = 'termocean_font_size';
const STORAGE_SIDEBAR_KEY = 'termocean_sidebar_open';
const STORAGE_SESSION_ORDER_KEY = 'web_terminal_session_order';
const STORAGE_EXPLORER_SPLIT_RATIO_KEY = 'termocean_explorer_split_ratio';
const STORAGE_PANE_TREE_KEY = 'termocean_pane_tree';
const STORAGE_MOBILE_KEYBAR_KEY = 'termocean_mobile_keybar';

function loadSavedMobileKeybarOpen(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_MOBILE_KEYBAR_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return typeof window !== 'undefined' ? window.innerWidth < 768 : false;
}

function getPaneTreeStorageKey(userId?: string | null): string {
  return userId ? `${STORAGE_PANE_TREE_KEY}_${userId}` : STORAGE_PANE_TREE_KEY;
}

function loadSavedPaneTree(userId?: string | null): PaneNode | null {
  try {
    const scoped = deserializePaneTree(localStorage.getItem(getPaneTreeStorageKey(userId)));
    if (scoped) return scoped;
    if (!userId) {
      return deserializePaneTree(localStorage.getItem(STORAGE_PANE_TREE_KEY));
    }
    return null;
  } catch {
    return null;
  }
}

function savePaneTree(root: PaneNode | null, userId?: string | null): void {
  try {
    const key = getPaneTreeStorageKey(userId);
    if (!root) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, serializePaneTree(root));
    }
  } catch {
    // ignore
  }
}

function formatSessionCreateError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 503) {
    return (
      err.message ||
      'Docker sandbox is currently unavailable. Ask your server administrator to enable Docker access.'
    );
  }
  return err instanceof Error ? err.message : fallback;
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
  // Capture initial stateful URL parameters once on mount before auth/bootstrap runs
  const initialUrlStateRef = useRef<Partial<WorkspaceUrlState>>(
    typeof window !== 'undefined' ? readUrlState(window.location.search) : {}
  );
  const initialUrl = initialUrlStateRef.current;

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

  // Layout & pane state (restored from URL query params when present)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSavedSidebarOpen);
  const [mobileKeybarOpen, setMobileKeybarOpen] = useState<boolean>(loadSavedMobileKeybarOpen);
  const [activeView, setActiveView] = useState<WorkspaceView>(() => {
    if (initialUrl.view) return initialUrl.view;
    if (initialUrl.split) return 'files';
    return 'terminal';
  });
  const [explorerSplit, setExplorerSplit] = useState<boolean>(() => Boolean(initialUrl.split));
  const [explorerSplitRatio, setExplorerSplitRatio] = useState<number>(
    loadSavedExplorerSplitRatio
  );
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isWideViewport, setIsWideViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [mobileViewportHeight, setMobileViewportHeight] = useState<number | null>(null);
  const [explorerMounted, setExplorerMounted] = useState<boolean>(() =>
    Boolean(initialUrl.split || (initialUrl.view && initialUrl.view !== 'terminal'))
  );
  const [lastExplorerTab, setLastExplorerTab] = useState<'files' | 'diffs'>(() =>
    initialUrl.view === 'diffs' ? 'diffs' : 'files'
  );
  const [explorerUrlState, setExplorerUrlState] = useState<ExplorerUrlState>(() => ({
    path: initialUrl.path ?? null,
    file: initialUrl.file ?? null,
    ref: initialUrl.ref ?? null,
    diffMode: initialUrl.diffMode === 'split' ? 'split' : 'unified',
  }));
  const [paneTree, setPaneTree] = useState<PaneNode | null>(null);
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
  const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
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
  const [accessModalOpen, setAccessModalOpen] = useState(false);

  // Refs
  const paneHandlesRef = useRef<Map<string, TerminalPaneHandle>>(new Map());
  const consoleCardRef = useRef<HTMLDivElement>(null);
  const mainViewportRef = useRef<HTMLElement>(null);
  const explorerSplitRatioRef = useRef<number>(explorerSplitRatio);
  explorerSplitRatioRef.current = explorerSplitRatio;
  const dragFitRafRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const servicesRef = useRef<ServicesResponse | null>(services);
  servicesRef.current = services;
  const servicesLoadingRef = useRef<boolean>(servicesLoading);
  servicesLoadingRef.current = servicesLoading;
  const paneTreeRef = useRef<PaneNode | null>(paneTree);
  paneTreeRef.current = paneTree;
  const focusedPaneIdRef = useRef<string | null>(focusedPaneId);
  focusedPaneIdRef.current = focusedPaneId;
  const sessionsRef = useRef<SessionInfo[]>(sessions);
  sessionsRef.current = sessions;
  const bootstrappedRef = useRef(false);
  const isAuthorizedRef = useRef(false);
  const handlingUnauthorizedRef = useRef(false);

  const isAuthorized =
    authStatus !== null && (!authStatus.authRequired || authStatus.authenticated);
  isAuthorizedRef.current = isAuthorized;

  const currentUser = authStatus?.currentUser ?? null;
  const currentUserId = currentUser?.id ?? null;
  const isMember = currentUser?.role === 'member' || system?.mode === 'sandbox';
  const isAdmin = currentUser?.role === 'admin';
  const workspaceRoot = system?.workspaceRoot ?? null;

  const leaves = useMemo(() => listLeaves(paneTree), [paneTree]);
  const paneCount = leaves.length;
  const canSplitMore = paneCount < MAX_PANES;

  const paneIndexBySessionId = useMemo(() => {
    const map: Record<string, number> = {};
    leaves.forEach((leaf, idx) => {
      map[leaf.sessionId] = idx + 1;
    });
    return map;
  }, [leaves]);

  const focusedLeaf = useMemo(() => {
    if (focusedPaneId && paneTree) {
      const found = findLeaf(paneTree, focusedPaneId);
      if (found) return found;
    }
    return leaves[0] ?? null;
  }, [focusedPaneId, paneTree, leaves]);

  const activeSessionId = focusedLeaf?.sessionId ?? null;

  const getActivePaneHandle = useCallback((): TerminalPaneHandle | null => {
    const targetId = focusedLeaf?.paneId ?? focusedPaneIdRef.current;
    if (targetId) {
      const handle = paneHandlesRef.current.get(targetId);
      if (handle) return handle;
    }
    const first = paneHandlesRef.current.values().next();
    return first.done ? null : first.value;
  }, [focusedLeaf?.paneId]);

  const focusPaneById = useCallback((paneId: string | null) => {
    if (!paneId) return;
    window.setTimeout(() => {
      paneHandlesRef.current.get(paneId)?.focus();
    }, 35);
  }, []);

  // Persist pane tree layout whenever it changes (scoped per user)
  useEffect(() => {
    if (!isAuthorized || initialLoading) return;
    savePaneTree(paneTree, currentUserId);
  }, [isAuthorized, initialLoading, paneTree, currentUserId]);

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
    initialUrlStateRef.current = {};
    setInitialLoading(true);
    setBannerError(null);
    setSystem(null);
    setSessions([]);
    setServices(null);
    setServicesLoading(false);
    setPaneTree(null);
    setFocusedPaneId(null);
    setZoomedPaneId(null);
    setActiveView('terminal');
    setExplorerSplit(false);
    setExplorerMounted(false);
    setExplorerUrlState({ path: null, file: null, ref: null, diffMode: 'unified' });
    setDraggingSessionId(null);
    setPaneStatuses({});
    setNewModalOpen(false);
    setConfirmDeleteSession(null);
    setPasteModalOpen(false);
    setAccessModalOpen(false);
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
    clearUrlState();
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
      if (paneTreeRef.current) {
        const reconciled = reconcilePaneTree(paneTreeRef.current, serverOrder);
        if (reconciled !== paneTreeRef.current) {
          if (reconciled) {
            setPaneTree(reconciled);
            if (focusedPaneIdRef.current && !findLeaf(reconciled, focusedPaneIdRef.current)) {
              setFocusedPaneId(listLeaves(reconciled)[0]?.paneId ?? null);
            }
          } else if (list.length > 0) {
            const fallback = createLeaf(list[0].id);
            setPaneTree(fallback);
            setFocusedPaneId(fallback.paneId);
          } else {
            setPaneTree(null);
            setFocusedPaneId(null);
          }
          setZoomedPaneId(null);
        }
      }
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
    // Fetch optional Flame service discovery for admins without blocking terminal bootstrap
    if (currentUser?.role !== 'member') {
      void fetchServices(false);
    }
    (async () => {
      try {
        const [, initialSessions] = await Promise.all([
          fetchSystem(),
          fetchSessions(),
        ]);

        if (cancelled || !isAuthorizedRef.current) return;

        if (initialSessions && initialSessions.length > 0) {
          const validIds = initialSessions.map((s) => s.id);
          const requestedSessionId = initialUrlStateRef.current.session ?? null;
          const hasRequestedSession = Boolean(
            requestedSessionId && validIds.includes(requestedSessionId)
          );
          const restored = reconcilePaneTree(loadSavedPaneTree(currentUserId), validIds);
          if (restored) {
            if (hasRequestedSession && requestedSessionId) {
              const existingLeaf = findLeafBySession(restored, requestedSessionId);
              if (existingLeaf) {
                setPaneTree(restored);
                setFocusedPaneId(existingLeaf.paneId);
              } else {
                const firstLeaf = listLeaves(restored)[0];
                if (firstLeaf) {
                  setPaneTree(replaceLeafSession(restored, firstLeaf.paneId, requestedSessionId));
                  setFocusedPaneId(firstLeaf.paneId);
                } else {
                  const leaf = createLeaf(requestedSessionId);
                  setPaneTree(leaf);
                  setFocusedPaneId(leaf.paneId);
                }
              }
            } else {
              const firstLeaf = listLeaves(restored)[0];
              setPaneTree(restored);
              setFocusedPaneId(firstLeaf?.paneId ?? null);
            }
          } else {
            const preferred =
              (hasRequestedSession
                ? initialSessions.find((s) => s.id === requestedSessionId)
                : null) ??
              initialSessions.find((s) => s.status === 'running') ??
              initialSessions[0];
            const leaf = createLeaf(preferred.id);
            setPaneTree(leaf);
            setFocusedPaneId(leaf.paneId);
          }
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
              const leaf = createLeaf(created.id);
              setPaneTree(leaf);
              setFocusedPaneId(leaf.paneId);
            }
          } catch (err) {
            if (!cancelled && isAuthorizedRef.current) {
              setBannerError(
                formatSessionCreateError(err, 'Unable to start initial terminal session')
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
  }, [isAuthorized, currentUser?.role, currentUserId, fetchSystem, fetchSessions, fetchServices]);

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
      if (currentUser?.role !== 'member' && servicesRef.current === null && !servicesLoadingRef.current) {
        void fetchServices(false);
      }
    }, 8000);
    return () => {
      window.clearInterval(sessTimer);
    };
  }, [isAuthorized, currentUser?.role, fetchSessions, fetchServices]);

  // Periodically refresh Flame services every 60 seconds when enabled so live status dots stay fresh
  useEffect(() => {
    if (!isAuthorized || currentUser?.role === 'member') return;
    const svcTimer = window.setInterval(() => {
      if (servicesRef.current?.enabled && !servicesLoadingRef.current) {
        void fetchServices(false);
      }
    }, 60000);
    return () => {
      window.clearInterval(svcTimer);
    };
  }, [isAuthorized, currentUser?.role, fetchServices]);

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

  const handleToggleMobileKeybar = useCallback(() => {
    setMobileKeybarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_MOBILE_KEYBAR_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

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

  const handleExplorerUrlStateChange = useCallback((next: ExplorerUrlState) => {
    setExplorerUrlState((prev) => {
      if (
        prev.path === next.path &&
        prev.file === next.file &&
        prev.ref === next.ref &&
        prev.diffMode === next.diffMode
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  // Sync workspace view/session when browser Back/Forward fires popstate
  useEffect(() => {
    if (!isAuthorized) return;
    const onPopState = () => {
      const parsed = readUrlState(window.location.search);
      const nextSplit = Boolean(parsed.split);
      const nextView: WorkspaceView = parsed.view ?? (nextSplit ? 'files' : 'terminal');
      setExplorerSplit(nextSplit);
      if (nextView === 'files' || nextView === 'diffs') {
        setExplorerMounted(true);
        setLastExplorerTab(nextView);
      } else if (nextSplit) {
        setExplorerMounted(true);
      }
      setActiveView(nextView);
      if (parsed.session && sessionsRef.current.some((s) => s.id === parsed.session)) {
        const currentTree = paneTreeRef.current;
        if (currentTree) {
          const existing = findLeafBySession(currentTree, parsed.session);
          if (existing) {
            setFocusedPaneId(existing.paneId);
          } else {
            const targetId = focusedPaneIdRef.current ?? listLeaves(currentTree)[0]?.paneId;
            if (targetId) {
              setPaneTree(replaceLeafSession(currentTree, targetId, parsed.session));
              setFocusedPaneId(targetId);
            }
          }
        }
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isAuthorized]);

  // Keep browser URL query parameters synced with active workspace state (post-auth/bootstrap only)
  useEffect(() => {
    if (!isAuthorized || initialLoading) return;
    const effectiveView: WorkspaceView = explorerSplit ? activeExplorerTab : activeView;
    syncUrlState({
      view: effectiveView,
      split: explorerSplit,
      session: activeSessionId,
      path: explorerUrlState.path,
      file: explorerUrlState.file,
      ref: explorerUrlState.ref,
      diffMode: explorerUrlState.diffMode,
    });
  }, [
    isAuthorized,
    initialLoading,
    activeView,
    explorerSplit,
    activeExplorerTab,
    activeSessionId,
    explorerUrlState,
  ]);

  const fitTerminalsNow = useCallback((forceSend = false) => {
    for (const handle of paneHandlesRef.current.values()) {
      handle.fit(forceSend);
    }
  }, []);

  // Track iOS Safari / mobile visualViewport so bottom-docked keybar stays above Safari chrome & virtual keyboard
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    let rafId: number | null = null;
    const syncVisualViewport = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (window.innerWidth < 1024 && vv.height > 0) {
          const nextH = Math.round(vv.height);
          setMobileViewportHeight((prev) => (prev === nextH ? prev : nextH));
          if (vv.offsetTop > 0) {
            window.scrollTo(0, 0);
          }
        } else {
          setMobileViewportHeight((prev) => (prev === null ? prev : null));
        }
        fitTerminalsNow();
      });
    };

    syncVisualViewport();
    vv.addEventListener('resize', syncVisualViewport);
    vv.addEventListener('scroll', syncVisualViewport);
    window.addEventListener('resize', syncVisualViewport);
    window.addEventListener('orientationchange', syncVisualViewport);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      vv.removeEventListener('resize', syncVisualViewport);
      vv.removeEventListener('scroll', syncVisualViewport);
      window.removeEventListener('resize', syncVisualViewport);
      window.removeEventListener('orientationchange', syncVisualViewport);
    };
  }, [fitTerminalsNow]);

  // Re-fit terminals smoothly immediately & after sidebar transition or layout switch completes
  useEffect(() => {
    if (!showTerminal) return;
    const raf = window.requestAnimationFrame(() => fitTerminalsNow(false));
    const t1 = window.setTimeout(() => fitTerminalsNow(false), 120);
    const t2 = window.setTimeout(() => fitTerminalsNow(true), 240);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [
    sidebarOpen,
    paneCount,
    zoomedPaneId,
    isFullscreen,
    showTerminal,
    explorerSplit,
    isWideViewport,
    mobileKeybarOpen,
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

  // Multi-pane split tree actions
  const handleUpdatePaneSplitRatio = useCallback((splitId: string, ratio: number) => {
    setPaneTree((prev) => (prev ? updateSplitRatio(prev, splitId, ratio) : prev));
  }, []);

  const handleEqualizePanes = useCallback(() => {
    setPaneTree((prev) => (prev ? equalizeSplits(prev) : prev));
    window.requestAnimationFrame(() => fitTerminalsNow(false));
    window.setTimeout(() => fitTerminalsNow(true), 80);
  }, [fitTerminalsNow]);

  const handleToggleZoomPane = useCallback(
    (explicitPaneId?: string) => {
      const targetId = explicitPaneId ?? focusedLeaf?.paneId ?? null;
      if (!targetId) return;
      setZoomedPaneId((prev) => {
        if (prev === targetId) return null;
        if (countLeaves(paneTreeRef.current) <= 1) return null;
        return targetId;
      });
      setFocusedPaneId(targetId);
      window.setTimeout(() => {
        fitTerminalsNow();
        paneHandlesRef.current.get(targetId)?.focus();
      }, 40);
    },
    [focusedLeaf?.paneId, fitTerminalsNow]
  );

  // Invariant: clear zoomedPaneId whenever pane count drops to <= 1 or the zoomed leaf no longer exists
  useEffect(() => {
    if (!zoomedPaneId) return;
    if (!paneTree || paneCount <= 1 || !findLeaf(paneTree, zoomedPaneId)) {
      setZoomedPaneId(null);
    }
  }, [paneTree, paneCount, zoomedPaneId]);

  const handleClosePane = useCallback(
    (paneId: string) => {
      const currentTree = paneTreeRef.current;
      if (!currentTree) return;
      const res = removeLeaf(currentTree, paneId);
      setPaneTree(res.root);
      if (zoomedPaneId === paneId || countLeaves(res.root) <= 1) {
        setZoomedPaneId(null);
      }
      if (res.nextFocusedPaneId) {
        setFocusedPaneId(res.nextFocusedPaneId);
        focusPaneById(res.nextFocusedPaneId);
      } else {
        setFocusedPaneId(null);
      }
      window.setTimeout(fitTerminalsNow, 50);
    },
    [zoomedPaneId, focusPaneById, fitTerminalsNow]
  );

  const handleDropOnPane = useCallback(
    (draggedId: string, targetPaneId: string, zone: DropZone) => {
      setDraggingSessionId(null);
      const currentTree = paneTreeRef.current;
      if (!currentTree || !draggedId || !sessions.some((s) => s.id === draggedId)) return;

      const res = moveOrDropSession(currentTree, draggedId, targetPaneId, zone);
      if (!res) {
        const alreadyInTree = findLeafBySession(currentTree, draggedId) !== null;
        if (!alreadyInTree && zone !== 'center' && countLeaves(currentTree) >= MAX_PANES) {
          setBannerError(`Maximum of ${MAX_PANES} split panes reached.`);
        }
        return;
      }

      setBannerError(null);
      setPaneTree(res.root);
      setZoomedPaneId(null);
      setFocusedPaneId(res.focusedPaneId);
      window.setTimeout(() => {
        fitTerminalsNow();
        paneHandlesRef.current.get(res.focusedPaneId)?.focus();
      }, 40);
    },
    [sessions, fitTerminalsNow]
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
    window.requestAnimationFrame(() => fitTerminalsNow(false));
    window.setTimeout(() => fitTerminalsNow(true), 60);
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
        window.requestAnimationFrame(() => fitTerminalsNow(false));
        window.setTimeout(() => fitTerminalsNow(true), 80);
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
        window.requestAnimationFrame(() => fitTerminalsNow(true));
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        handleResetSplitRatio();
      }
    },
    [isWideViewport, fitTerminalsNow, handleResetSplitRatio]
  );

  // Session actions
  const handleCreateSession = useCallback(
    async (
      input: CreateSessionInput = {},
      splitTarget?: { targetPaneId: string; direction: SplitDirection } | null
    ) => {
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
        if (isMember) {
          delete payload.shell;
          delete payload.tmuxSession;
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

        const currentTree = paneTreeRef.current;
        if (splitTarget && currentTree) {
          const res = splitLeaf(
            currentTree,
            splitTarget.targetPaneId,
            splitTarget.direction,
            created.id,
            'after'
          );
          if (res) {
            setPaneTree(res.root);
            setZoomedPaneId(null);
            setFocusedPaneId(res.newPaneId);
            focusPaneById(res.newPaneId);
          }
        } else if (!currentTree) {
          const leaf = createLeaf(created.id);
          setPaneTree(leaf);
          setFocusedPaneId(leaf.paneId);
          focusPaneById(leaf.paneId);
        } else {
          const targetId = focusedPaneIdRef.current ?? listLeaves(currentTree)[0]?.paneId;
          if (targetId) {
            setPaneTree(replaceLeafSession(currentTree, targetId, created.id));
            setFocusedPaneId(targetId);
            focusPaneById(targetId);
          }
        }

        if (!explorerSplit) {
          setActiveView('terminal');
        }
        return created;
      } catch (err) {
        setBannerError(formatSessionCreateError(err, 'Failed to create session'));
        throw err;
      }
    },
    [explorerSplit, focusPaneById, isMember]
  );

  const handleQuickCreateSession = useCallback(() => {
    void handleCreateSession({});
  }, [handleCreateSession]);

  const handleSelectSession = useCallback(
    (id: string) => {
      if (!explorerSplit) {
        setActiveView('terminal');
      }
      const currentTree = paneTreeRef.current;
      if (!currentTree) {
        const leaf = createLeaf(id);
        setPaneTree(leaf);
        setFocusedPaneId(leaf.paneId);
        focusPaneById(leaf.paneId);
        return;
      }

      const existing = findLeafBySession(currentTree, id);
      if (existing) {
        setFocusedPaneId(existing.paneId);
        if (zoomedPaneId && zoomedPaneId !== existing.paneId) {
          setZoomedPaneId(null);
        }
        focusPaneById(existing.paneId);
        return;
      }

      const targetId = focusedPaneIdRef.current ?? listLeaves(currentTree)[0]?.paneId;
      if (targetId) {
        setPaneTree(replaceLeafSession(currentTree, targetId, id));
        setFocusedPaneId(targetId);
        focusPaneById(targetId);
      }
    },
    [explorerSplit, zoomedPaneId, focusPaneById]
  );

  const handleSplitPane = useCallback(
    async (
      targetPaneId: string | null,
      direction: SplitDirection,
      explicitSessionId?: string
    ) => {
      const currentTree = paneTreeRef.current;
      if (!currentTree) {
        if (explicitSessionId) {
          const leaf = createLeaf(explicitSessionId);
          setPaneTree(leaf);
          setFocusedPaneId(leaf.paneId);
          focusPaneById(leaf.paneId);
        } else {
          await handleCreateSession({});
        }
        return;
      }

      if (explicitSessionId) {
        const alreadyOpen = findLeafBySession(currentTree, explicitSessionId);
        if (alreadyOpen) {
          setFocusedPaneId(alreadyOpen.paneId);
          if (zoomedPaneId && zoomedPaneId !== alreadyOpen.paneId) {
            setZoomedPaneId(null);
          }
          focusPaneById(alreadyOpen.paneId);
          return;
        }
      }

      if (countLeaves(currentTree) >= MAX_PANES) {
        setBannerError(`Maximum of ${MAX_PANES} split panes reached.`);
        return;
      }

      const resolvedTargetId =
        (targetPaneId && findLeaf(currentTree, targetPaneId) ? targetPaneId : null) ??
        focusedPaneIdRef.current ??
        listLeaves(currentTree)[0]?.paneId;
      if (!resolvedTargetId) return;

      const visibleIds = new Set(listLeaves(currentTree).map((l) => l.sessionId));
      const candidateId =
        explicitSessionId ??
        sessions.find((s) => s.status === 'running' && !visibleIds.has(s.id))?.id ??
        sessions.find((s) => !visibleIds.has(s.id))?.id ??
        null;

      if (candidateId) {
        const res = splitLeaf(currentTree, resolvedTargetId, direction, candidateId, 'after');
        if (res) {
          setBannerError(null);
          setPaneTree(res.root);
          setZoomedPaneId(null);
          setFocusedPaneId(res.newPaneId);
          if (!explorerSplit) {
            setActiveView('terminal');
          }
          focusPaneById(res.newPaneId);
        }
      } else {
        try {
          await handleCreateSession({}, { targetPaneId: resolvedTargetId, direction });
        } catch {
          // Error banner already shown
        }
      }
    },
    [sessions, zoomedPaneId, explorerSplit, focusPaneById, handleCreateSession]
  );

  const handleOpenInSplit = useCallback(
    async (id: string) => {
      if (!explorerSplit) {
        setActiveView('terminal');
      }
      const currentTree = paneTreeRef.current;
      if (!currentTree) {
        const leaf = createLeaf(id);
        setPaneTree(leaf);
        setFocusedPaneId(leaf.paneId);
        focusPaneById(leaf.paneId);
        return;
      }
      const alreadyOpen = findLeafBySession(currentTree, id);
      if (alreadyOpen) {
        // Clicking split on an already-visible session splits that pane with a fresh/unused session
        await handleSplitPane(alreadyOpen.paneId, 'horizontal');
      } else {
        await handleSplitPane(focusedPaneIdRef.current, 'horizontal', id);
      }
    },
    [explorerSplit, focusPaneById, handleSplitPane]
  );

  const handleApplyLayoutPreset = useCallback(
    async (preset: PanePreset) => {
      const neededMap: Record<PanePreset, number> = {
        single: 1,
        'cols-2': 2,
        'rows-2': 2,
        'cols-3': 3,
        'main-left': 3,
        'grid-2x2': 4,
      };
      const needed = neededMap[preset];
      const currentTree = paneTreeRef.current;
      const currentLeaves = listLeaves(currentTree);
      const focusedId =
        (focusedPaneIdRef.current && findLeaf(currentTree, focusedPaneIdRef.current)?.sessionId) ||
        currentLeaves[0]?.sessionId ||
        null;

      const chosen: string[] = [];
      const seen = new Set<string>();
      const pushUnique = (id: string | null | undefined) => {
        if (!id || seen.has(id)) return;
        seen.add(id);
        chosen.push(id);
      };

      pushUnique(focusedId);
      for (const leaf of currentLeaves) pushUnique(leaf.sessionId);
      for (const s of sessions) {
        if (chosen.length >= needed) break;
        if (s.status === 'running') pushUnique(s.id);
      }
      for (const s of sessions) {
        if (chosen.length >= needed) break;
        pushUnique(s.id);
      }

      // Auto-spawn any additional sessions required by the preset
      const createdList: SessionInfo[] = [];
      let creationFailed = false;
      while (chosen.length < needed) {
        try {
          const created = await api.createSession({});
          createdList.push(created);
          pushUnique(created.id);
        } catch (err) {
          creationFailed = true;
          setBannerError(
            formatSessionCreateError(err, 'Failed to create session for layout preset')
          );
          break;
        }
      }

      if (createdList.length > 0) {
        setSessions((prev) => {
          const existing = new Set(prev.map((s) => s.id));
          return [...prev, ...createdList.filter((c) => !existing.has(c.id))];
        });
        setSessionOrder((prev) => {
          const next = [...prev];
          for (const c of createdList) {
            if (!next.includes(c.id)) next.push(c.id);
          }
          saveSessionOrder(next);
          return next;
        });
      }

      const nextTree = applyPresetLayout(chosen.slice(0, needed), preset);
      if (nextTree) {
        if (!creationFailed) {
          setBannerError(null);
        }
        setPaneTree(nextTree);
        setZoomedPaneId(null);
        const keepLeaf =
          (focusedId ? findLeafBySession(nextTree, focusedId) : null) ?? listLeaves(nextTree)[0];
        if (keepLeaf) {
          setFocusedPaneId(keepLeaf.paneId);
          focusPaneById(keepLeaf.paneId);
        }
        window.setTimeout(fitTerminalsNow, 60);
      }
    },
    [sessions, focusPaneById, fitTerminalsNow]
  );

  // tmux-style keyboard shortcuts (capture phase so xterm never receives leaked ANSI escapes; ignores non-xterm editable controls)
  useEffect(() => {
    if (!isAuthorized || !showTerminal) return;
    const isNonXtermEditable = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return true;
      if (tag === 'TEXTAREA') {
        return !target.classList.contains('xterm-helper-textarea');
      }
      if (target.isContentEditable || target.closest('[contenteditable="true"]')) return true;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (
        newModalOpen ||
        confirmDeleteSession !== null ||
        pasteModalOpen ||
        accessModalOpen
      ) {
        return;
      }
      if (isNonXtermEditable(e.target)) return;

      const currentTree = paneTreeRef.current;
      const curFocusId = focusedPaneIdRef.current ?? listLeaves(currentTree)[0]?.paneId ?? null;

      if (!e.shiftKey) {
        const dirMap: Record<string, 'left' | 'right' | 'up' | 'down'> = {
          ArrowLeft: 'left',
          ArrowRight: 'right',
          ArrowUp: 'up',
          ArrowDown: 'down',
        };
        const dir = dirMap[e.key];
        if (dir && currentTree && curFocusId && countLeaves(currentTree) > 1 && !zoomedPaneId) {
          const nextId = findAdjacentLeaf(currentTree, curFocusId, dir);
          if (nextId) {
            e.preventDefault();
            e.stopPropagation();
            setFocusedPaneId(nextId);
            focusPaneById(nextId);
          }
        }
        return;
      }

      const code = e.code;
      if (code === 'KeyZ' && currentTree && curFocusId && countLeaves(currentTree) > 1) {
        e.preventDefault();
        e.stopPropagation();
        handleToggleZoomPane(curFocusId);
      } else if (code === 'KeyE' && currentTree && countLeaves(currentTree) > 1) {
        e.preventDefault();
        e.stopPropagation();
        handleEqualizePanes();
      } else if (code === 'KeyD') {
        e.preventDefault();
        e.stopPropagation();
        void handleSplitPane(curFocusId, 'horizontal');
      } else if (code === 'KeyS') {
        e.preventDefault();
        e.stopPropagation();
        void handleSplitPane(curFocusId, 'vertical');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    isAuthorized,
    showTerminal,
    newModalOpen,
    confirmDeleteSession,
    pasteModalOpen,
    accessModalOpen,
    zoomedPaneId,
    focusPaneById,
    handleToggleZoomPane,
    handleEqualizePanes,
    handleSplitPane,
  ]);

  const handleRenameSession = useCallback(async (id: string, name: string) => {
    try {
      const updated = await api.renameSession(id, name);
      setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to rename session');
    }
  }, []);

  const executeDeleteSession = useCallback(async (session: SessionInfo) => {
    try {
      await api.deleteSession(session.id);

      const remaining = sessionsRef.current.filter((s) => s.id !== session.id);
      const remainingIds = remaining.map((s) => s.id);
      const pruned = reconcilePaneTree(paneTreeRef.current, remainingIds);

      let nextTree: PaneNode | null = pruned;
      let nextFocusId: string | null = focusedPaneIdRef.current;

      if (nextTree) {
        if (!nextFocusId || !findLeaf(nextTree, nextFocusId)) {
          nextFocusId = listLeaves(nextTree)[0]?.paneId ?? null;
        }
      } else if (remaining.length > 0) {
        const fallbackLeaf = createLeaf(remaining[0].id);
        nextTree = fallbackLeaf;
        nextFocusId = fallbackLeaf.paneId;
      } else {
        nextFocusId = null;
      }

      setSessions(remaining);
      setPaneTree(nextTree);
      setFocusedPaneId(nextFocusId);
      setZoomedPaneId((prevZoom) => {
        if (!prevZoom || !nextTree || countLeaves(nextTree) <= 1) return null;
        return findLeaf(nextTree, prevZoom) ? prevZoom : null;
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
  }, []);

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

  const sessionsById = useMemo(() => {
    const map = new Map<string, SessionInfo>();
    for (const s of sessions) {
      map.set(s.id, s);
    }
    return map;
  }, [sessions]);

  const sessionNamesById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of sessions) {
      map[s.id] = s.name;
    }
    return map;
  }, [sessions]);

  const activeSessionObj = activeSessionId ? sessionsById.get(activeSessionId) ?? null : null;
  const activeSessionCwd = activeSessionObj?.cwd || system?.cwd || '';

  // Minimal dark loading screen while checking auth status
  if (authLoading) {
    return (
      <div
        data-testid="auth-loading"
        className="h-dvh w-full flex flex-col items-center justify-center bg-[#0b1220] text-[#f1f5f9] gap-3.5"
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
      <div className="h-dvh w-full flex flex-col items-center justify-center bg-[#0b1220] text-[#f1f5f9] p-6">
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
    <div
      style={mobileViewportHeight !== null ? { height: `${mobileViewportHeight}px` } : undefined}
      className="h-dvh w-full flex overflow-hidden bg-[#0b1220] text-[#031b4e]"
    >
      {/* Left Collapsible DigitalOcean Navy Sidebar */}
      <Sidebar
        open={sidebarOpen}
        onCloseMobile={() => handleSetSidebarOpen(false)}
        system={system}
        services={services}
        servicesLoading={servicesLoading}
        onRefreshServices={(force) => void fetchServices(Boolean(force))}
        sessions={orderedSessions}
        paneIndexBySessionId={paneIndexBySessionId}
        focusedSessionId={activeSessionId}
        paneCount={paneCount}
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
        currentUser={currentUser}
        onOpenAccessModal={() => setAccessModalOpen(true)}
        onSignOut={() => void handleSignOut()}
      />

      {/* Right Main Workspace: Single 40px Top Bar + Edge-to-Edge Terminal */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 w-full">
        <div
          ref={consoleCardRef}
          style={
            isFullscreen && mobileViewportHeight !== null
              ? { height: `${mobileViewportHeight}px` }
              : undefined
          }
          className={`flex-1 flex flex-col min-h-0 min-w-0 w-full overflow-hidden ${
            isFullscreen ? 'fixed inset-0 h-dvh z-50 bg-[#0b1220]' : ''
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
            paneIndexBySessionId={paneIndexBySessionId}
            focusedSessionId={activeSessionId}
            paneCount={paneCount}
            isZoomed={zoomedPaneId !== null}
            canSplitMore={canSplitMore}
            activePaneStatus={activePaneStatus}
            isFullscreen={isFullscreen}
            onSelectSession={handleSelectSession}
            onQuickCreateSession={handleQuickCreateSession}
            onRequestDeleteSession={handleRequestDeleteSession}
            onReorderSessions={handleReorderSessions}
            onDragSessionStart={handleDragSessionStart}
            onDragSessionEnd={handleDragSessionEnd}
            onSplitRight={() => void handleSplitPane(focusedLeaf?.paneId ?? null, 'horizontal')}
            onSplitDown={() => void handleSplitPane(focusedLeaf?.paneId ?? null, 'vertical')}
            onApplyLayoutPreset={(preset) => void handleApplyLayoutPreset(preset)}
            onEqualizePanes={handleEqualizePanes}
            onToggleZoomPane={() => handleToggleZoomPane()}
            onToggleSearch={() => getActivePaneHandle()?.toggleSearch()}
            onSendControlKey={(seq) => getActivePaneHandle()?.sendInput(seq, { focus: false })}
            onClearTerminal={() => getActivePaneHandle()?.clearTerminal()}
            onScrollToBottom={() => getActivePaneHandle()?.scrollToBottom({ focus: false })}
            mobileKeybarOpen={mobileKeybarOpen}
            onToggleMobileKeybar={handleToggleMobileKeybar}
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
            className={`flex-1 flex min-h-0 min-w-0 w-full relative p-0 overflow-hidden ${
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
                    : 'relative flex-1 flex min-h-0 min-w-0 w-full overflow-hidden'
              }
            >
              {initialLoading ? (
                <div className="flex-1 flex flex-col items-center justify-center bg-[#0b1220] text-slate-300 gap-3">
                  <div className="w-8 h-8 rounded-full border-2 border-[#0069ff] border-t-transparent animate-spin" />
                  <p className="text-[13px] font-medium">Initializing Web Console...</p>
                </div>
              ) : !paneTree || paneCount === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center bg-[#0b1220] text-slate-300 gap-4 p-6 text-center">
                  <div className="w-12 h-12 rounded-xl bg-[#0069ff]/15 border border-[#0069ff]/30 flex items-center justify-center text-[#3b9eff]">
                    <Terminal className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-[15px] font-semibold text-white">
                      {isMember && system?.dockerAvailable === false
                        ? 'Docker Sandbox Unavailable'
                        : 'No Active Console Session'}
                    </h3>
                    <p className="text-[12px] text-slate-400 mt-1 max-w-sm">
                      {isMember && system?.dockerAvailable === false
                        ? 'Your sandboxed container cannot be started right now because Docker is unavailable on this server. Ask your administrator to start Docker.'
                        : isMember
                          ? 'Launch a new sandboxed shell session inside your /workspace container.'
                          : 'Launch a new shell session to interact with this host.'}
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
                <div className="relative flex-1 flex flex-col min-h-0 min-w-0 w-full max-w-full overflow-hidden">
                  <div className="relative flex-1 flex min-h-0 min-w-0 w-full overflow-hidden">
                    <TerminalSplitTree
                      root={paneTree}
                      focusedPaneId={focusedLeaf?.paneId ?? null}
                      zoomedPaneId={zoomedPaneId}
                      draggingSessionId={draggingSessionId}
                      sessionNamesById={sessionNamesById}
                      onUpdateRatio={handleUpdatePaneSplitRatio}
                      onDropOnPane={handleDropOnPane}
                      onLayoutResize={fitTerminalsNow}
                      renderLeaf={({
                        paneId,
                        sessionId,
                        paneIndex,
                        totalPanes,
                        isFocused,
                        isZoomed,
                      }) => {
                        const sess = sessionsById.get(sessionId);
                        if (!sess) return null;
                        const showHeader = totalPanes > 1;
                        return (
                          <TerminalPane
                            key={sess.id}
                            ref={(handle) => {
                              if (handle) {
                                paneHandlesRef.current.set(paneId, handle);
                              } else {
                                paneHandlesRef.current.delete(paneId);
                              }
                            }}
                            sessionId={sess.id}
                            sessionName={sess.name}
                            themeId={themeId}
                            fontSize={fontSize}
                            isFocused={isFocused}
                            showPaneHeader={showHeader}
                            paneLabel={`#${paneIndex + 1}`}
                            isZoomed={isZoomed}
                            canSplitMore={canSplitMore}
                            onFocusPane={() => setFocusedPaneId(paneId)}
                            onStatusChange={handlePaneStatusChange}
                            onSessionUpdate={handleSessionUpdate}
                            onSessionExit={handleSessionExit}
                            onUnauthorized={handleUnauthorized}
                            onSplitRight={() => void handleSplitPane(paneId, 'horizontal')}
                            onSplitDown={() => void handleSplitPane(paneId, 'vertical')}
                            onToggleZoom={() => handleToggleZoomPane(paneId)}
                            onDragSessionStart={handleDragSessionStart}
                            onDragSessionEnd={handleDragSessionEnd}
                            onClosePane={showHeader ? () => handleClosePane(paneId) : undefined}
                          />
                        );
                      }}
                    />
                  </div>
                  <MobileKeybar
                    open={mobileKeybarOpen}
                    onSendInput={(seq) => getActivePaneHandle()?.sendInput(seq, { focus: false })}
                    onToggleOpen={handleToggleMobileKeybar}
                  />
                </div>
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
                workspaceRoot={isMember ? workspaceRoot : null}
                isMemberSandbox={isMember}
                initialUrlState={initialUrlStateRef.current}
                onUrlStateChange={handleExplorerUrlStateChange}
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
        <AccessModal
          open={accessModalOpen}
          authStatus={authStatus}
          isAdmin={isAdmin}
          onClose={() => setAccessModalOpen(false)}
          onAuthChanged={async () => {
            await refreshAuthStatus(false);
          }}
        />
      )}
    </div>
  );
};

export default App;
