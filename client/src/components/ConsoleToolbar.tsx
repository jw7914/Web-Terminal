import React, { useState, useRef, useEffect } from 'react';
import {
  Plus,
  X,
  Columns2,
  Search,
  Minus,
  Palette,
  Keyboard,
  Copy,
  ClipboardPaste,
  Download,
  Maximize2,
  Minimize2,
  Code2,
  Trash,
  ChevronDown,
  Check,
  RefreshCw,
} from 'lucide-react';
import { TERMINAL_THEME_LIST } from '../themes';
import type { PaneStatus, SessionInfo, TerminalThemeId } from '../types';

interface ConsoleToolbarProps {
  sessions: SessionInfo[];
  primarySessionId: string | null;
  secondarySessionId: string | null;
  splitMode: boolean;
  focusedPane: 'primary' | 'secondary';
  activePaneStatus: PaneStatus | null;
  activeSessionId: string | null;
  fontSize: number;
  themeId: TerminalThemeId;
  snippetsOpen: boolean;
  isFullscreen: boolean;
  onSelectSession: (id: string) => void;
  onQuickCreateSession: () => void;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onToggleSplitMode: () => void;
  onFontSizeChange: (delta: number) => void;
  onThemeChange: (themeId: TerminalThemeId) => void;
  onToggleSearch: () => void;
  onSendControlKey: (sequence: string) => void;
  onClearTerminal: () => void;
  onCopySelection: () => Promise<boolean>;
  onPasteClipboard: () => void;
  onDownloadTranscript: () => void;
  onToggleSnippets: () => void;
  onToggleFullscreen: () => void;
  onReconnect: () => void;
}

const CONTROL_KEYS = [
  { label: 'Ctrl+C', desc: 'Interrupt process', seq: '\x03' },
  { label: 'Ctrl+D', desc: 'Send EOF / logout', seq: '\x04' },
  { label: 'Ctrl+L', desc: 'Redraw / clear screen', seq: '\x0c' },
  { label: 'Ctrl+Z', desc: 'Suspend process', seq: '\x1a' },
  { label: 'Ctrl+A', desc: 'Start of line', seq: '\x01' },
  { label: 'Ctrl+E', desc: 'End of line', seq: '\x05' },
];

export const ConsoleToolbar: React.FC<ConsoleToolbarProps> = ({
  sessions,
  primarySessionId,
  secondarySessionId,
  splitMode,
  focusedPane,
  activePaneStatus,
  activeSessionId,
  fontSize,
  themeId,
  snippetsOpen,
  isFullscreen,
  onSelectSession,
  onQuickCreateSession,
  onRequestDeleteSession,
  onToggleSplitMode,
  onFontSizeChange,
  onThemeChange,
  onToggleSearch,
  onSendControlKey,
  onClearTerminal,
  onCopySelection,
  onPasteClipboard,
  onDownloadTranscript,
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
    <div className="shrink-0 bg-white border-b border-[#e5e8ed]">
      {/* Row 1: Session Tabs + Split Toggle */}
      <div className="flex items-center justify-between gap-2 px-3 pt-2 border-b border-[#e5e8ed] bg-[#f5f7fb]">
        <div className="flex items-center gap-1 overflow-x-auto panel-scroll min-w-0">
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
                className={`group flex items-center gap-2 px-3 py-1.5 rounded-t-md text-[12px] font-medium cursor-pointer border border-b-0 transition-colors shrink-0 max-w-[200px] ${
                  isSelected
                    ? 'bg-white text-[#031b4e] border-[#e5e8ed] -mb-px relative z-10 shadow-[0_-1px_0_0_#0069ff_inset]'
                    : isPrimary || isSecondary
                      ? 'bg-white/70 text-[#031b4e] border-[#e5e8ed]/80'
                      : 'bg-transparent text-[#5b6987] border-transparent hover:bg-white/60 hover:text-[#031b4e]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    session.status === 'running' ? 'bg-[#15cd72]' : 'bg-amber-400'
                  }`}
                />
                <span className="truncate">{session.name}</span>
                {splitMode && isPrimary && (
                  <span className="text-[9px] font-bold uppercase px-1 py-0.2 rounded bg-[#0069ff]/10 text-[#0069ff]">
                    L
                  </span>
                )}
                {splitMode && isSecondary && (
                  <span className="text-[9px] font-bold uppercase px-1 py-0.2 rounded bg-[#0069ff]/10 text-[#0069ff]">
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
                  className="p-0.5 rounded opacity-50 hover:opacity-100 hover:bg-[#e5e8ed] text-[#5b6987] hover:text-[#031b4e] transition-opacity"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={onQuickCreateSession}
            title="Open new console tab"
            className="mb-1 ml-1 p-1.5 rounded-md text-[#5b6987] hover:text-[#0069ff] hover:bg-white border border-transparent hover:border-[#e5e8ed] transition-colors shrink-0"
            aria-label="New console tab"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 pb-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleSplitMode}
            data-testid="split-pane-toggle"
            title={splitMode ? 'Switch to single pane' : 'Split pane (2 side-by-side terminals)'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium border transition-colors ${
              splitMode
                ? 'bg-[#0069ff] text-white border-[#0069ff] shadow-sm'
                : 'bg-white text-[#031b4e] border-[#e5e8ed] hover:border-[#cbd5e1] hover:bg-[#f5f7fb]'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            <span>{splitMode ? 'Split View On' : 'Split Pane'}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Connection Badge & Terminal Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-white">
        {/* Left: Connection status + dimensions */}
        <div className="flex items-center gap-2.5 text-[12px]">
          <div className="inline-flex items-center gap-1.5">
            {connState === 'connected' ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#15cd72]/12 text-[#0b7a42] border border-[#15cd72]/30">
                <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                Connected
                {activePaneStatus?.latencyMs != null && (
                  <span className="font-mono text-[10px] opacity-85">
                    • {activePaneStatus.latencyMs}ms
                  </span>
                )}
              </span>
            ) : connState === 'reconnecting' || connState === 'connecting' ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                <RefreshCw className="w-3 h-3 animate-spin" />
                {connState === 'connecting' ? 'Connecting...' : 'Reconnecting...'}
              </span>
            ) : connState === 'exited' ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                Exited ({activePaneStatus?.exitCode ?? 0})
              </span>
            ) : (
              <button
                type="button"
                onClick={onReconnect}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-50 text-red-700 border border-red-200 hover:bg-red-100"
              >
                Disconnected • Retry
              </button>
            )}
          </div>

          {activePaneStatus && activePaneStatus.cols > 0 && (
            <span className="hidden sm:inline-block font-mono text-[11px] text-[#5b6987]">
              {activePaneStatus.cols}×{activePaneStatus.rows}
            </span>
          )}

          {splitMode && (
            <span className="text-[11px] font-medium text-[#0069ff] bg-[#0069ff]/8 px-2 py-0.5 rounded border border-[#0069ff]/20">
              Target: {focusedPane === 'primary' ? 'Left Pane' : 'Right Pane'}
            </span>
          )}
        </div>

        {/* Right: Controls */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Font size */}
          <div className="inline-flex items-center rounded-md border border-[#e5e8ed] bg-[#f5f7fb] overflow-hidden">
            <button
              type="button"
              onClick={() => onFontSizeChange(-1)}
              title="Decrease font size"
              className="px-1.5 py-1 text-[#5b6987] hover:text-[#031b4e] hover:bg-white transition-colors"
              aria-label="Decrease font size"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1.5 text-[11px] font-mono font-medium text-[#031b4e] border-x border-[#e5e8ed] bg-white py-0.5">
              {fontSize}px
            </span>
            <button
              type="button"
              onClick={() => onFontSizeChange(1)}
              title="Increase font size"
              className="px-1.5 py-1 text-[#5b6987] hover:text-[#031b4e] hover:bg-white transition-colors"
              aria-label="Increase font size"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {/* Theme selector */}
          <div className="relative inline-flex items-center">
            <Palette className="w-3.5 h-3.5 text-[#5b6987] absolute left-2 pointer-events-none" />
            <select
              value={themeId}
              onChange={(e) => onThemeChange(e.target.value as TerminalThemeId)}
              title="Terminal theme"
              aria-label="Terminal theme"
              className="pl-7 pr-6 py-1 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[12px] font-medium text-[#031b4e] focus:outline-none focus:border-[#0069ff] cursor-pointer appearance-none"
            >
              {TERMINAL_THEME_LIST.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3 h-3 text-[#5b6987] absolute right-2 pointer-events-none" />
          </div>

          {/* Search */}
          <button
            type="button"
            onClick={onToggleSearch}
            title="Search terminal (Ctrl+Shift+F)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[12px] font-medium text-[#031b4e] transition-colors"
          >
            <Search className="w-3.5 h-3.5 text-[#5b6987]" />
            <span className="hidden xl:inline">Search</span>
          </button>

          {/* Quick Control Keys Dropdown */}
          <div className="relative" ref={keysMenuRef}>
            <button
              type="button"
              onClick={() => setKeysMenuOpen((v) => !v)}
              title="Send control keys (Ctrl+C, Ctrl+D, Ctrl+L, Clear)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[12px] font-medium text-[#031b4e] transition-colors"
            >
              <Keyboard className="w-3.5 h-3.5 text-[#5b6987]" />
              <span className="hidden md:inline">Keys</span>
              <ChevronDown className="w-3 h-3 text-[#5b6987]" />
            </button>

            {keysMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-52 rounded-lg bg-white border border-[#e5e8ed] shadow-lg py-1 z-30">
                {CONTROL_KEYS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      onSendControlKey(item.seq);
                      setKeysMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[12px] hover:bg-[#f5f7fb] text-[#031b4e]"
                  >
                    <span className="text-[#5b6987]">{item.desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[#f5f7fb] border border-[#e5e8ed] font-mono text-[10px] font-semibold text-[#031b4e]">
                      {item.label}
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

          {/* Direct Ctrl+C shortcut pill */}
          <button
            type="button"
            onClick={() => onSendControlKey('\x03')}
            title="Send Ctrl+C (Interrupt)"
            className="hidden sm:inline-flex items-center px-2 py-1 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-red-50 hover:border-red-200 hover:text-red-700 text-[11px] font-mono font-semibold text-[#5b6987] transition-colors"
          >
            ^C
          </button>

          {/* Copy / Paste */}
          <div className="inline-flex items-center rounded-md border border-[#e5e8ed] bg-[#f5f7fb] overflow-hidden">
            <button
              type="button"
              onClick={handleCopy}
              title="Copy selected terminal text (Ctrl+Shift+C)"
              className="px-2 py-1 text-[#5b6987] hover:text-[#031b4e] hover:bg-white transition-colors border-r border-[#e5e8ed]"
              aria-label="Copy selection"
            >
              {copiedFlash ? (
                <Check className="w-3.5 h-3.5 text-[#15cd72]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onPasteClipboard}
              title="Paste clipboard into terminal"
              className="px-2 py-1 text-[#5b6987] hover:text-[#031b4e] hover:bg-white transition-colors"
              aria-label="Paste clipboard"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Download Transcript */}
          <button
            type="button"
            disabled={!activeSessionId}
            onClick={onDownloadTranscript}
            title="Download terminal transcript (.txt)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[12px] font-medium text-[#031b4e] disabled:opacity-40 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-[#5b6987]" />
            <span className="hidden xl:inline">Transcript</span>
          </button>

          {/* Snippets Toggle */}
          <button
            type="button"
            onClick={onToggleSnippets}
            data-testid="toolbar-snippets-btn"
            title="Toggle Quick Snippets drawer"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[12px] font-medium transition-colors ${
              snippetsOpen
                ? 'bg-[#0069ff]/10 border-[#0069ff]/40 text-[#0069ff]'
                : 'border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[#031b4e]'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Snippets</span>
          </button>

          {/* Fullscreen */}
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen console'}
            className="p-1.5 rounded-md border border-[#e5e8ed] bg-[#f5f7fb] hover:bg-white text-[#5b6987] hover:text-[#031b4e] transition-colors"
            aria-label="Toggle fullscreen"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
