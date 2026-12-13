import React, { useState, useRef, useEffect } from 'react';
import {
  Plus,
  X,
  Columns2,
  Search,
  Keyboard,
  Copy,
  ClipboardPaste,
  Maximize2,
  Minimize2,
  Code2,
  Trash,
  Check,
  RefreshCw,
  PanelLeftOpen,
  PanelLeftClose,
} from 'lucide-react';
import type { PaneStatus, SessionInfo } from '../types';

interface ConsoleToolbarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  sessions: SessionInfo[];
  primarySessionId: string | null;
  secondarySessionId: string | null;
  splitMode: boolean;
  focusedPane: 'primary' | 'secondary';
  activePaneStatus: PaneStatus | null;
  snippetsOpen: boolean;
  isFullscreen: boolean;
  onSelectSession: (id: string) => void;
  onQuickCreateSession: () => void;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onToggleSplitMode: () => void;
  onToggleSearch: () => void;
  onSendControlKey: (sequence: string) => void;
  onClearTerminal: () => void;
  onCopySelection: () => Promise<boolean>;
  onPasteClipboard: () => void;
  onToggleSnippets: () => void;
  onToggleFullscreen: () => void;
  onReconnect: () => void;
}

const CONTROL_KEYS = [
  { label: '^C', name: 'Ctrl+C', desc: 'Interrupt process', seq: '\x03' },
  { label: '^D', name: 'Ctrl+D', desc: 'Send EOF / logout', seq: '\x04' },
  { label: '^L', name: 'Ctrl+L', desc: 'Redraw / clear screen', seq: '\x0c' },
  { label: '^Z', name: 'Ctrl+Z', desc: 'Suspend process', seq: '\x1a' },
  { label: '^A', name: 'Ctrl+A', desc: 'Start of line', seq: '\x01' },
  { label: '^E', name: 'Ctrl+E', desc: 'End of line', seq: '\x05' },
];

export const ConsoleToolbar: React.FC<ConsoleToolbarProps> = ({
  sidebarOpen,
  onToggleSidebar,
  sessions,
  primarySessionId,
  secondarySessionId,
  splitMode,
  focusedPane,
  activePaneStatus,
  snippetsOpen,
  isFullscreen,
  onSelectSession,
  onQuickCreateSession,
  onRequestDeleteSession,
  onToggleSplitMode,
  onToggleSearch,
  onSendControlKey,
  onClearTerminal,
  onCopySelection,
  onPasteClipboard,
  onToggleSnippets,
  onToggleFullscreen,
  onReconnect,
}) => {
  const [keysMenuOpen, setKeysMenuOpen] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);
  const keysMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!keysMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (keysMenuRef.current && !keysMenuRef.current.contains(e.target as Node)) {
        setKeysMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [keysMenuOpen]);

  const handleCopy = async () => {
    const ok = await onCopySelection();
    if (ok) {
      setCopiedFlash(true);
      setTimeout(() => setCopiedFlash(false), 1500);
    }
  };

  const connState = activePaneStatus?.connectionState ?? 'connecting';

  return (
    <header
      data-testid="top-bar"
      className="h-10 shrink-0 bg-white border-b border-[#e5e8ed] px-2 flex items-center justify-between gap-2 select-none"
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
              ? 'text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa]'
              : 'text-[#0069ff] bg-[#0069ff]/10 hover:bg-[#0069ff]/15 border border-[#0069ff]/25'
          }`}
        >
          {sidebarOpen ? (
            <PanelLeftClose className="w-4 h-4" />
          ) : (
            <PanelLeftOpen className="w-4 h-4" />
          )}
        </button>

        <div className="h-4 w-px bg-[#e5e8ed] mx-0.5 shrink-0" />

        {/* Compact Session Tabs */}
        <div
          role="tablist"
          aria-label="Console sessions"
          className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 h-full py-1"
        >
          {sessions.map((session) => {
            const isPrimary = session.id === primarySessionId;
            const isSecondary = splitMode && session.id === secondarySessionId;
            const isSelected =
              (!splitMode && isPrimary) ||
              (splitMode &&
                ((focusedPane === 'primary' && isPrimary) ||
                  (focusedPane === 'secondary' && isSecondary)));

            return (
              <div
                key={session.id}
                role="tab"
                aria-selected={isSelected}
                onClick={() => onSelectSession(session.id)}
                className={`group h-7 flex items-center gap-1.5 px-2.5 rounded-md text-[12px] cursor-pointer border transition-colors shrink-0 max-w-[180px] ${
                  isSelected
                    ? 'bg-[#eef5ff] text-[#031b4e] border-[#b8d4ff] font-semibold'
                    : isPrimary || isSecondary
                      ? 'bg-[#f5f7fb] text-[#031b4e] border-[#e5e8ed] font-medium'
                      : 'bg-transparent text-[#5b6987] border-transparent hover:bg-[#f5f7fb] hover:text-[#031b4e] font-medium'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    session.status === 'running' ? 'bg-[#15cd72]' : 'bg-amber-400'
                  }`}
                />
                <span className="truncate">{session.name}</span>
                {splitMode && isPrimary && (
                  <span className="text-[9px] font-bold uppercase px-1 rounded bg-[#0069ff]/15 text-[#0069ff]">
                    L
                  </span>
                )}
                {splitMode && isSecondary && (
                  <span className="text-[9px] font-bold uppercase px-1 rounded bg-[#0069ff]/15 text-[#0069ff]">
                    R
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRequestDeleteSession(session);
                  }}
                  title="Close session"
                  aria-label={`Close ${session.name}`}
                  className="p-0.5 rounded opacity-55 hover:opacity-100 hover:bg-[#031b4e]/10 text-[#5b6987] hover:text-[#031b4e] transition-opacity"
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
            className="h-7 w-7 flex items-center justify-center rounded-md text-[#5b6987] hover:text-[#0069ff] hover:bg-[#f0f4fa] transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Right: Compact Live Status + Dims + Icon-only Quick Actions */}
      <div className="flex items-center gap-1 shrink-0">
        {/* Connection Status Pill */}
        <div className="flex items-center gap-1.5 mr-0.5">
          {connState === 'connected' ? (
            <span
              data-testid="connection-status"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#15cd72]/12 text-[#0b7a42] border border-[#15cd72]/30 whitespace-nowrap"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
              <span className="hidden sm:inline">Connected</span>
              {activePaneStatus?.latencyMs != null && (
                <span className="font-mono text-[10px] opacity-85">
                  <span className="hidden sm:inline">• </span>
                  {activePaneStatus.latencyMs}ms
                </span>
              )}
            </span>
          ) : connState === 'reconnecting' || connState === 'connecting' ? (
            <span
              data-testid="connection-status"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span className="hidden sm:inline">
                {connState === 'connecting' ? 'Connecting...' : 'Reconnecting...'}
              </span>
            </span>
          ) : connState === 'exited' ? (
            <span
              data-testid="connection-status"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
              Exited ({activePaneStatus?.exitCode ?? 0})
            </span>
          ) : (
            <button
              type="button"
              onClick={onReconnect}
              data-testid="connection-status"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 whitespace-nowrap"
            >
              Retry
            </button>
          )}

          {activePaneStatus && activePaneStatus.cols > 0 && (
            <span
              data-testid="terminal-dims"
              className="hidden md:inline-block font-mono text-[11px] text-[#5b6987] tabular-nums"
              title="Terminal columns × rows"
            >
              {activePaneStatus.cols}×{activePaneStatus.rows}
            </span>
          )}

          {splitMode && (
            <span
              className="hidden lg:inline-block text-[10px] font-semibold text-[#0069ff] bg-[#0069ff]/10 px-1.5 py-0.5 rounded border border-[#0069ff]/20"
              title={`Active pane: ${focusedPane === 'primary' ? 'Left' : 'Right'}`}
            >
              {focusedPane === 'primary' ? 'L' : 'R'}
            </span>
          )}
        </div>

        <div className="h-4 w-px bg-[#e5e8ed] mx-0.5 hidden sm:block" />

        {/* Split Pane */}
        <button
          type="button"
          onClick={onToggleSplitMode}
          data-testid="split-pane-toggle"
          title={splitMode ? 'Switch to single pane' : 'Split pane (2 side-by-side terminals)'}
          aria-label={splitMode ? 'Switch to single pane' : 'Split pane'}
          className={`p-1.5 rounded-md transition-colors ${
            splitMode
              ? 'bg-[#0069ff] text-white shadow-sm'
              : 'text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa]'
          }`}
        >
          <Columns2 className="w-3.5 h-3.5" />
        </button>

        {/* Search */}
        <button
          type="button"
          onClick={onToggleSearch}
          data-testid="search-toggle-btn"
          title="Search terminal (Ctrl+Shift+F)"
          aria-label="Search terminal"
          className="p-1.5 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa] transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
        </button>

        {/* Keys Menu (^C, ^D, ^L, ^Z, Clear) */}
        <div className="relative" ref={keysMenuRef}>
          <button
            type="button"
            onClick={() => setKeysMenuOpen((v) => !v)}
            data-testid="keys-menu-btn"
            title="Send control keys (^C, ^D, ^L, ^Z, Clear)"
            aria-label="Send control keys"
            className={`p-1.5 rounded-md transition-colors ${
              keysMenuOpen
                ? 'bg-[#eef5ff] text-[#0069ff]'
                : 'text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa]'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>

          {keysMenuOpen && (
            <div className="absolute right-0 mt-1.5 w-52 rounded-lg bg-white border border-[#e5e8ed] shadow-lg py-1 z-30">
              {CONTROL_KEYS.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => {
                    onSendControlKey(item.seq);
                    setKeysMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#f5f7fb] text-[#031b4e]"
                >
                  <span className="text-[#5b6987]">{item.desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-[#f5f7fb] border border-[#e5e8ed] font-mono text-[10px] font-semibold text-[#031b4e]">
                    {item.name}
                  </kbd>
                </button>
              ))}
              <div className="my-1 border-t border-[#e5e8ed]" />
              <button
                type="button"
                onClick={() => {
                  onClearTerminal();
                  setKeysMenuOpen(false);
                }}
                className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#f5f7fb] text-[#031b4e]"
              >
                <span className="inline-flex items-center gap-1.5 text-[#5b6987]">
                  <Trash className="w-3.5 h-3.5" />
                  Clear scrollback
                </span>
                <span className="text-[10px] font-mono text-[#5b6987]">Clear</span>
              </button>
            </div>
          )}
        </div>

        {/* Copy Selection */}
        <button
          type="button"
          onClick={handleCopy}
          title="Copy selection (Ctrl+Shift+C)"
          aria-label="Copy selection"
          className="p-1.5 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa] transition-colors"
        >
          {copiedFlash ? (
            <Check className="w-3.5 h-3.5 text-[#15cd72]" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
        </button>

        {/* Paste Clipboard */}
        <button
          type="button"
          onClick={onPasteClipboard}
          title="Paste clipboard into terminal"
          aria-label="Paste clipboard"
          className="p-1.5 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa] transition-colors"
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
        </button>

        {/* Quick Snippets Toggle */}
        <button
          type="button"
          onClick={onToggleSnippets}
          data-testid="toolbar-snippets-btn"
          title="Toggle Quick Snippets drawer"
          aria-label="Toggle Quick Snippets"
          className={`p-1.5 rounded-md transition-colors ${
            snippetsOpen
              ? 'bg-[#0069ff]/15 text-[#0069ff]'
              : 'text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa]'
          }`}
        >
          <Code2 className="w-3.5 h-3.5" />
        </button>

        {/* Fullscreen */}
        <button
          type="button"
          onClick={onToggleFullscreen}
          data-testid="fullscreen-btn"
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen console'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen console'}
          className="p-1.5 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f0f4fa] transition-colors"
        >
          {isFullscreen ? (
            <Minimize2 className="w-3.5 h-3.5" />
          ) : (
            <Maximize2 className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    </header>
  );
};
