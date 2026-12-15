import React, { useState, useRef, useEffect } from 'react';
import {
  Plus,
  X,
  Columns2,
  Rows2,
  LayoutGrid,
  LayoutPanelLeft,
  Square,
  Columns3,
  Scale,
  Search,
  MoreHorizontal,
  Copy,
  ClipboardPaste,
  Maximize2,
  Minimize2,
  Trash,
  Check,
  RefreshCw,
  PanelLeftOpen,
  PanelLeftClose,
  Terminal,
  FolderOpen,
  GitCompareArrows,
  PanelRight,
  ChevronsDown,
  Keyboard,
} from 'lucide-react';
import type { PaneStatus, SessionInfo, WorkspaceView } from '../types';
import type { PanePreset } from '../utils/paneTree';

interface ConsoleToolbarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  activeView: WorkspaceView;
  explorerSplit: boolean;
  explorerTab: 'files' | 'diffs';
  onChangeView: (view: WorkspaceView) => void;
  onToggleExplorerSplit: () => void;
  sessions: SessionInfo[];
  paneIndexBySessionId: Record<string, number>;
  focusedSessionId: string | null;
  paneCount: number;
  isZoomed: boolean;
  canSplitMore: boolean;
  activePaneStatus: PaneStatus | null;
  isFullscreen: boolean;
  onSelectSession: (id: string) => void;
  onQuickCreateSession: () => void;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onReorderSessions: (draggedId: string, targetId: string, position: 'before' | 'after') => void;
  onDragSessionStart?: (id: string) => void;
  onDragSessionEnd?: () => void;
  onSplitRight: () => void;
  onSplitDown: () => void;
  onApplyLayoutPreset: (preset: PanePreset) => void;
  onEqualizePanes: () => void;
  onToggleZoomPane: () => void;
  onToggleSearch: () => void;
  onSendControlKey: (sequence: string) => void;
  onClearTerminal: () => void;
  onScrollToBottom?: () => void;
  mobileKeybarOpen?: boolean;
  onToggleMobileKeybar?: () => void;
  onCopySelection: () => Promise<boolean>;
  onPasteClipboard: () => void;
  onToggleFullscreen: () => void;
  onReconnect: () => void;
}

const CONTROL_KEYS = [
  { label: '^C', title: 'Ctrl+C — Interrupt process', seq: '\x03' },
  { label: '^D', title: 'Ctrl+D — Send EOF / logout', seq: '\x04' },
  { label: '^Z', title: 'Ctrl+Z — Suspend process', seq: '\x1a' },
  { label: '^L', title: 'Ctrl+L — Redraw screen', seq: '\x0c' },
  { label: 'Esc', title: 'Escape key', seq: '\x1b' },
  { label: 'Tab', title: 'Tab completion', seq: '\t' },
];

export const ConsoleToolbar: React.FC<ConsoleToolbarProps> = ({
  sidebarOpen,
  onToggleSidebar,
  activeView,
  explorerSplit,
  explorerTab,
  onChangeView,
  onToggleExplorerSplit,
  sessions,
  paneIndexBySessionId,
  focusedSessionId,
  paneCount,
  isZoomed,
  canSplitMore,
  activePaneStatus,
  isFullscreen,
  onSelectSession,
  onQuickCreateSession,
  onRequestDeleteSession,
  onReorderSessions,
  onDragSessionStart,
  onDragSessionEnd,
  onSplitRight,
  onSplitDown,
  onApplyLayoutPreset,
  onEqualizePanes,
  onToggleZoomPane,
  onToggleSearch,
  onSendControlKey,
  onClearTerminal,
  onScrollToBottom,
  mobileKeybarOpen = false,
  onToggleMobileKeybar,
  onCopySelection,
  onPasteClipboard,
  onToggleFullscreen,
  onReconnect,
}) => {
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [layoutsMenuOpen, setLayoutsMenuOpen] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    targetId: string;
    position: 'before' | 'after';
  } | null>(null);
  const draggedIdRef = useRef<string | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const layoutsMenuRef = useRef<HTMLDivElement>(null);

  const clearDragState = () => {
    draggedIdRef.current = null;
    setDraggedSessionId(null);
    setDropIndicator(null);
    onDragSessionEnd?.();
  };

  const readDraggedId = (e: React.DragEvent): string =>
    draggedIdRef.current ||
    e.dataTransfer.getData('application/x-web-terminal-session') ||
    e.dataTransfer.getData('text/plain');

  useEffect(() => {
    if (!toolsMenuOpen && !layoutsMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (toolsMenuOpen && toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
      if (
        layoutsMenuOpen &&
        layoutsMenuRef.current &&
        !layoutsMenuRef.current.contains(e.target as Node)
      ) {
        setLayoutsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolsMenuOpen(false);
        setLayoutsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [toolsMenuOpen, layoutsMenuOpen]);

  const handleCopy = async () => {
    const ok = await onCopySelection();
    if (ok) {
      setCopiedFlash(true);
      window.setTimeout(() => {
        setCopiedFlash(false);
        setToolsMenuOpen(false);
      }, 650);
    } else {
      setToolsMenuOpen(false);
    }
  };

  const showTerminalActions = activeView === 'terminal' || explorerSplit;
  const connState = activePaneStatus?.connectionState ?? 'connecting';
  const connectedTooltip =
    activePaneStatus?.latencyMs != null
      ? `Connected • ${activePaneStatus.latencyMs}ms`
      : 'Connected';

  return (
    <header
      data-testid="top-bar"
      className="h-10 shrink-0 bg-[#1b2028] border-b border-[#2d3540] px-2 flex items-center justify-between gap-2 select-none"
    >
      {/* Left: Sidebar toggle + Session Tabs */}
      <div className="flex items-center gap-1 min-w-0 flex-1 h-full">
        <button
          type="button"
          onClick={onToggleSidebar}
          data-testid="topbar-sidebar-toggle"
          title={
            sidebarOpen
              ? 'Collapse sidebar (Alt+B or Ctrl+Shift+B)'
              : 'Expand sidebar (Alt+B or Ctrl+Shift+B)'
          }
          aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          className={`p-1.5 rounded-md transition-colors shrink-0 ${
            sidebarOpen
              ? 'text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#262d38]'
              : 'text-[#60a5fa] bg-[#0069ff]/20 hover:bg-[#0069ff]/30 border border-[#0069ff]/40'
          }`}
        >
          {sidebarOpen ? (
            <PanelLeftClose className="w-4 h-4" />
          ) : (
            <PanelLeftOpen className="w-4 h-4" />
          )}
        </button>

        <div className="h-4 w-px bg-[#2d3540] mx-0.5 shrink-0" />

        {/* Compact Session Tabs */}
        <div
          role="tablist"
          aria-label="Console sessions"
          className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 h-full py-1"
        >
          {sessions.map((session) => {
            const paneNumber = paneIndexBySessionId[session.id];
            const isVisibleInSplit = paneNumber !== undefined;
            const isSelected = session.id === focusedSessionId;

            const isDragging = draggedSessionId === session.id;
            const showDropBefore =
              dropIndicator?.targetId === session.id && dropIndicator.position === 'before';
            const showDropAfter =
              dropIndicator?.targetId === session.id && dropIndicator.position === 'after';

            return (
              <div
                key={session.id}
                role="tab"
                aria-selected={isSelected}
                data-testid={`topbar-tab-${session.id}`}
                data-session-id={session.id}
                draggable
                onClick={() => onSelectSession(session.id)}
                onDragStart={(e) => {
                  draggedIdRef.current = session.id;
                  setDraggedSessionId(session.id);
                  onDragSessionStart?.(session.id);
                  e.dataTransfer.effectAllowed = 'move';
                  try {
                    e.dataTransfer.setData('application/x-web-terminal-session', session.id);
                    e.dataTransfer.setData('text/plain', session.id);
                  } catch {
                    // ignore
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  const sourceId = readDraggedId(e);
                  if (sourceId && sourceId === session.id) {
                    if (dropIndicator) setDropIndicator(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const position: 'before' | 'after' =
                    e.clientX > 0 && e.clientX > rect.left + rect.width / 2 ? 'after' : 'before';
                  if (
                    !dropIndicator ||
                    dropIndicator.targetId !== session.id ||
                    dropIndicator.position !== position
                  ) {
                    setDropIndicator({ targetId: session.id, position });
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropIndicator((prev) => (prev?.targetId === session.id ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const sourceId = readDraggedId(e);
                  if (sourceId && sourceId !== session.id) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const position: 'before' | 'after' =
                      dropIndicator && dropIndicator.targetId === session.id
                        ? dropIndicator.position
                        : e.clientX > 0 && e.clientX > rect.left + rect.width / 2
                          ? 'after'
                          : 'before';
                    onReorderSessions(sourceId, session.id, position);
                  }
                  clearDragState();
                }}
                onDragEnd={clearDragState}
                className={`relative group h-7 flex items-center gap-1.5 px-2.5 rounded-md text-[12px] cursor-pointer border transition-colors shrink-0 max-w-[180px] ${
                  isDragging ? 'opacity-45' : ''
                } ${
                  isSelected
                    ? 'bg-[#262d38] text-[#f1f5f9] border-[#384252] font-semibold shadow-[0_-2px_0_0_#0069ff_inset]'
                    : isVisibleInSplit
                      ? 'bg-[#222832] text-[#cbd5e1] border-[#2d3540] font-medium'
                      : 'bg-transparent text-[#94a3b8] border-transparent hover:bg-[#242b35] hover:text-[#e2e8f0] font-medium'
                }`}
              >
                {showDropBefore && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -left-[3px] top-0.5 bottom-0.5 w-[2px] rounded-full bg-[#0069ff] shadow-[0_0_6px_rgba(0,105,255,0.85)]"
                  />
                )}
                {showDropAfter && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -right-[3px] top-0.5 bottom-0.5 w-[2px] rounded-full bg-[#0069ff] shadow-[0_0_6px_rgba(0,105,255,0.85)]"
                  />
                )}
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    session.status === 'running' ? 'bg-[#15cd72]' : 'bg-amber-400'
                  }`}
                />
                <span className="truncate">{session.name}</span>
                {paneCount > 1 && paneNumber !== undefined && (
                  <span
                    className={`text-[9px] font-mono font-bold px-1 rounded ${
                      isSelected
                        ? 'bg-[#0069ff] text-white'
                        : 'bg-[#0069ff]/25 text-[#60a5fa]'
                    }`}
                    title={`Open in pane ${paneNumber}`}
                  >
                    {paneNumber}
                  </span>
                )}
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
                    onRequestDeleteSession(session);
                  }}
                  title="Close session"
                  aria-label={`Close ${session.name}`}
                  className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-white/10 text-[#94a3b8] hover:text-white transition-opacity"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={onQuickCreateSession}
            data-testid="topbar-new-tab-btn"
            title="New console tab"
            aria-label="New console tab"
            className="h-7 w-7 flex items-center justify-center rounded-md text-[#94a3b8] hover:text-[#60a5fa] hover:bg-[#262d38] transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Right: Compact Connection Status + Consolidated Menus + Workspace View Switcher */}
      <div className="flex items-center gap-1 shrink-0">
        {/* Compact Connection Status */}
        <div className="flex items-center mr-0.5">
          {connState === 'connected' ? (
            <span
              data-testid="connection-status"
              title={connectedTooltip}
              aria-label={connectedTooltip}
              className="inline-flex items-center gap-1.5 px-1.5 xl:px-2 py-1 xl:py-0.5 rounded-full text-[11px] font-medium xl:bg-[#15cd72]/10 text-[#4ade80] xl:border xl:border-[#15cd72]/25 whitespace-nowrap"
            >
              <span className="w-2 h-2 rounded-full bg-[#15cd72] shadow-[0_0_6px_rgba(21,205,114,0.75)] shrink-0" />
              {activePaneStatus?.latencyMs != null && (
                <span className="hidden xl:inline font-mono text-[10px] opacity-90">
                  {activePaneStatus.latencyMs}ms
                </span>
              )}
            </span>
          ) : connState === 'reconnecting' || connState === 'connecting' ? (
            <span
              data-testid="connection-status"
              title={connState === 'connecting' ? 'Connecting...' : 'Reconnecting...'}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-400/30 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span className="hidden xl:inline">
                {connState === 'connecting' ? 'Connecting...' : 'Reconnecting...'}
              </span>
            </span>
          ) : connState === 'exited' ? (
            <span
              data-testid="connection-status"
              title={`Session exited (${activePaneStatus?.exitCode ?? 0})`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-500/15 text-slate-300 border border-slate-500/30 whitespace-nowrap"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
              <span className="hidden sm:inline">Exited</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onReconnect}
              data-testid="connection-status"
              title="Disconnected — click to reconnect"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 text-red-300 border border-red-400/30 hover:bg-red-500/25 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          )}
        </div>

        {/* Consolidated Pane Layouts Dropdown (with inline pane-count / ZOOM badge) */}
        {showTerminalActions && (
          <div className="relative" ref={layoutsMenuRef}>
            <button
              type="button"
              onClick={() => {
                setToolsMenuOpen(false);
                setLayoutsMenuOpen((v) => !v);
              }}
              data-testid="pane-layouts-btn"
              title={
                isZoomed
                  ? `${paneCount} panes active (Zoomed) — split layouts & pane actions`
                  : paneCount > 1
                    ? `${paneCount} split panes active — split layouts & pane actions`
                    : 'Terminal split layouts & pane actions'
              }
              aria-label="Terminal split layouts"
              aria-expanded={layoutsMenuOpen}
              className={`h-7 px-1.5 inline-flex items-center gap-1 rounded-md transition-colors ${
                isZoomed
                  ? 'bg-[#0069ff] text-white'
                  : layoutsMenuOpen || paneCount > 1
                    ? 'bg-[#262d38] text-[#60a5fa]'
                    : 'text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#262d38]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              {(paneCount > 1 || isZoomed) && (
                <span className="font-mono text-[10px] font-semibold leading-none">
                  {isZoomed ? 'ZOOM' : `${paneCount}p`}
                </span>
              )}
            </button>

            {layoutsMenuOpen && (
              <div
                data-testid="pane-layouts-menu"
                className="absolute right-0 mt-1.5 w-56 max-w-[calc(100vw-16px)] rounded-lg bg-[#1e242c] border border-[#2d3540] shadow-xl shadow-black/50 py-1.5 z-40"
              >
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748b]">
                  Split Focused Pane
                </div>
                <button
                  type="button"
                  disabled={!canSplitMore}
                  onClick={() => {
                    onSplitRight();
                    setLayoutsMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] disabled:opacity-35 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Columns2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                    Split Right
                  </span>
                  <kbd className="text-[10px] font-mono text-[#64748b]">Alt+⇧D</kbd>
                </button>
                <button
                  type="button"
                  disabled={!canSplitMore}
                  onClick={() => {
                    onSplitDown();
                    setLayoutsMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] disabled:opacity-35 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Rows2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                    Split Down
                  </span>
                  <kbd className="text-[10px] font-mono text-[#64748b]">Alt+⇧S</kbd>
                </button>

                <div className="my-1.5 border-t border-[#2d3540]" />
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748b]">
                  Layout Presets
                </div>
                {(
                  [
                    { id: 'single', label: 'Single Pane', hint: '1', icon: Square },
                    { id: 'cols-2', label: '2 Columns', hint: '1 | 2', icon: Columns2 },
                    { id: 'rows-2', label: '2 Rows', hint: '1 / 2', icon: Rows2 },
                    { id: 'cols-3', label: '3 Columns', hint: '1 | 2 | 3', icon: Columns3 },
                    {
                      id: 'main-left',
                      label: 'Main + Stack',
                      hint: '1 | 2/3',
                      icon: LayoutPanelLeft,
                    },
                    { id: 'grid-2x2', label: '2×2 Grid', hint: '4 panes', icon: LayoutGrid },
                  ] as const
                ).map((preset) => {
                  const Icon = preset.icon;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`layout-preset-${preset.id}`}
                      onClick={() => {
                        onApplyLayoutPreset(preset.id);
                        setLayoutsMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Icon className="w-3.5 h-3.5 text-[#94a3b8]" />
                        {preset.label}
                      </span>
                      <span className="text-[10px] font-mono text-[#64748b]">{preset.hint}</span>
                    </button>
                  );
                })}

                {paneCount > 1 && (
                  <>
                    <div className="my-1.5 border-t border-[#2d3540]" />
                    <button
                      type="button"
                      data-testid="pane-equalize-btn"
                      onClick={() => {
                        onEqualizePanes();
                        setLayoutsMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Scale className="w-3.5 h-3.5 text-[#3b9eff]" />
                        Equalize Splits
                      </span>
                      <kbd className="text-[10px] font-mono text-[#64748b]">Alt+⇧E</kbd>
                    </button>
                    <button
                      type="button"
                      data-testid="pane-zoom-menu-btn"
                      onClick={() => {
                        onToggleZoomPane();
                        setLayoutsMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        {isZoomed ? (
                          <Minimize2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                        ) : (
                          <Maximize2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                        )}
                        {isZoomed ? 'Unzoom Pane' : 'Zoom Focused Pane'}
                      </span>
                      <kbd className="text-[10px] font-mono text-[#64748b]">Alt+⇧Z</kbd>
                    </button>
                  </>
                )}

                <div className="mt-1.5 pt-1.5 px-3 border-t border-[#2d3540] text-[10px] text-[#64748b]">
                  Alt+Arrows: Move focus • Up to 8 panes
                </div>
              </div>
            )}
          </div>
        )}

        {/* Consolidated More / Terminal Tools Dropdown */}
        <div
          className={`relative ${!showTerminalActions ? 'hidden sm:block' : ''}`}
          ref={toolsMenuRef}
        >
          <button
            type="button"
            onClick={() => {
              setLayoutsMenuOpen(false);
              setToolsMenuOpen((v) => !v);
            }}
            data-testid="terminal-tools-menu-btn"
            title="Terminal tools, control keys & actions"
            aria-label="Terminal tools"
            aria-expanded={toolsMenuOpen}
            className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors ${
              toolsMenuOpen
                ? 'bg-[#262d38] text-[#60a5fa]'
                : 'text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#262d38]'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {toolsMenuOpen && (
            <div
              data-testid="terminal-tools-menu"
              className="absolute right-0 mt-1.5 w-60 max-w-[calc(100vw-16px)] rounded-lg bg-[#1e242c] border border-[#2d3540] shadow-xl shadow-black/50 py-1.5 z-40"
            >
              {showTerminalActions && (
                <>
                  <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#64748b]">
                    Quick Actions
                  </div>
                  <button
                    type="button"
                    data-testid="tools-search-btn"
                    onClick={() => {
                      onToggleSearch();
                      setToolsMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Search className="w-3.5 h-3.5 text-[#3b9eff]" />
                      Search Terminal
                    </span>
                    <kbd className="text-[10px] font-mono text-[#64748b]">Ctrl+⇧F</kbd>
                  </button>

                  <button
                    type="button"
                    data-testid="tools-paste-btn"
                    onClick={() => {
                      onPasteClipboard();
                      setToolsMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                  >
                    <span className="inline-flex items-center gap-2">
                      <ClipboardPaste className="w-3.5 h-3.5 text-[#3b9eff]" />
                      Paste
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="tools-copy-btn"
                    onClick={() => void handleCopy()}
                    className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                  >
                    <span className="inline-flex items-center gap-2">
                      {copiedFlash ? (
                        <Check className="w-3.5 h-3.5 text-[#15cd72]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[#3b9eff]" />
                      )}
                      {copiedFlash ? (
                        <span className="text-[#4ade80] font-medium">Copied!</span>
                      ) : (
                        'Copy Selection'
                      )}
                    </span>
                    <kbd className="text-[10px] font-mono text-[#64748b]">Ctrl+⇧C</kbd>
                  </button>

                  {onToggleMobileKeybar && (
                    <button
                      type="button"
                      data-testid="tools-mobile-keybar-toggle"
                      onClick={() => {
                        onToggleMobileKeybar();
                        setToolsMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Keyboard className="w-3.5 h-3.5 text-[#3b9eff]" />
                        Touch Keybar (Arrows &amp; agy)
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                          mobileKeybarOpen
                            ? 'bg-[#0069ff]/25 text-[#93c5fd]'
                            : 'bg-[#151a21] text-[#64748b]'
                        }`}
                      >
                        {mobileKeybarOpen ? 'On' : 'Off'}
                      </span>
                    </button>
                  )}

                  {onScrollToBottom && (
                    <button
                      type="button"
                      data-testid="tools-scroll-bottom-btn"
                      onClick={() => {
                        onScrollToBottom();
                        setToolsMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ChevronsDown className="w-3.5 h-3.5 text-[#3b9eff]" />
                        Jump to Bottom
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="tools-clear-btn"
                    onClick={() => {
                      onClearTerminal();
                      setToolsMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Trash className="w-3.5 h-3.5 text-[#94a3b8]" />
                      Clear Terminal
                    </span>
                  </button>
                </>
              )}

              <button
                type="button"
                data-testid="fullscreen-btn"
                onClick={() => {
                  onToggleFullscreen();
                  setToolsMenuOpen(false);
                }}
                className="hidden sm:flex w-full px-3 py-1.5 items-center justify-between text-left text-[12px] hover:bg-[#262d38] text-[#e2e8f0] transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  {isFullscreen ? (
                    <Minimize2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                  )}
                  {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                </span>
              </button>

              {showTerminalActions && (
                <>
                  <div className="my-1.5 border-t border-[#2d3540]" />
                  <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#64748b]">
                    Control Keys
                  </div>
                  <div
                    data-testid="tools-control-keys"
                    className="px-2.5 pb-1 grid grid-cols-3 gap-1.5"
                  >
                    {CONTROL_KEYS.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        title={item.title}
                        onClick={() => {
                          onSendControlKey(item.seq);
                          setToolsMenuOpen(false);
                        }}
                        className="h-8 rounded-md bg-[#11161e] hover:bg-[#0069ff]/25 active:bg-[#0069ff]/40 border border-[#2d3540] hover:border-[#0080ff]/50 font-mono text-[11.5px] font-semibold text-[#e2e8f0] hover:text-white transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="h-4 w-px bg-[#2d3540] mx-0.5 shrink-0" />

        {/* Mobile-friendly Workspace View Switcher: Terminal | Files | Diffs (+ Split on md+) */}
        <div
          role="tablist"
          aria-label="Workspace mode"
          data-testid="workspace-view-switcher"
          className="inline-flex items-center rounded-md bg-[#11161e] border border-[#2d3540] p-0.5 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!explorerSplit && activeView === 'terminal'}
            data-testid="view-tab-terminal"
            onClick={() => onChangeView('terminal')}
            title={
              explorerSplit
                ? 'Switch to full-width Terminal (close Explorer split)'
                : 'Live Terminal Console'
            }
            className={`h-6 px-1.5 sm:px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              !explorerSplit && activeView === 'terminal'
                ? 'bg-[#0069ff] text-white shadow-sm'
                : explorerSplit
                  ? 'bg-[#0069ff]/20 text-[#93c5fd] hover:bg-[#0069ff]/30'
                  : 'text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Terminal</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={
              explorerSplit ? explorerTab === 'files' : activeView === 'files'
            }
            data-testid="view-tab-files"
            onClick={() => onChangeView('files')}
            title={
              explorerSplit
                ? 'Show Files in split pane'
                : 'Browse and inspect files'
            }
            className={`h-6 px-1.5 sm:px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              (explorerSplit ? explorerTab === 'files' : activeView === 'files')
                ? 'bg-[#0069ff] text-white shadow-sm'
                : 'text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Files</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={
              explorerSplit ? explorerTab === 'diffs' : activeView === 'diffs'
            }
            data-testid="view-tab-diffs"
            onClick={() => onChangeView('diffs')}
            title={
              explorerSplit
                ? 'Show Diffs in split pane'
                : 'Traverse repository diffs and commits'
            }
            className={`h-6 px-1.5 sm:px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              (explorerSplit ? explorerTab === 'diffs' : activeView === 'diffs')
                ? 'bg-[#0069ff] text-white shadow-sm'
                : 'text-[#94a3b8] hover:text-[#e2e8f0]'
            }`}
          >
            <GitCompareArrows className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Diffs</span>
          </button>

          <div className="hidden md:block h-3.5 w-px bg-[#2d3540] mx-0.5 shrink-0" />

          <button
            type="button"
            aria-pressed={explorerSplit}
            data-testid="view-tab-split"
            onClick={onToggleExplorerSplit}
            title={
              explorerSplit
                ? 'Close Terminal + Files/Diffs split pane'
                : 'Split pane: Terminal side-by-side with Files & Diffs'
            }
            className={`hidden md:inline-flex h-6 px-2 rounded text-[11.5px] font-medium items-center gap-1 transition-colors ${
              explorerSplit
                ? 'bg-[#0069ff] text-white shadow-sm'
                : 'text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#1e2633]'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden lg:inline">Split</span>
          </button>
        </div>
      </div>
    </header>
  );
};
