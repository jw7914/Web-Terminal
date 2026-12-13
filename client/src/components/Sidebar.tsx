import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  Plus,
  SlidersHorizontal,
  Columns2,
  Pencil,
  Trash2,
  RefreshCw,
  Layers,
  Code2,
  ChevronRight,
  ChevronDown,
  PanelLeftClose,
  Server,
  Clock,
  Cpu,
  MemoryStick,
  HardDrive,
  Activity,
  Palette,
  Minus,
  Download,
} from 'lucide-react';
import { TERMINAL_THEME_LIST } from '../themes';
import type { SessionInfo, SystemInfo, TerminalThemeId, TmuxResponse } from '../types';
import { basename, formatBytes, formatUptime } from '../utils/format';

interface SidebarProps {
  open: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  system: SystemInfo | null;
  sessions: SessionInfo[];
  primarySessionId: string | null;
  secondarySessionId: string | null;
  splitMode: boolean;
  tmux: TmuxResponse | null;
  tmuxLoading: boolean;
  snippetsOpen: boolean;
  snippetCount: number;
  activeSessionId: string | null;
  fontSize: number;
  themeId: TerminalThemeId;
  onQuickCreateSession: () => void;
  onOpenNewSessionModal: () => void;
  onSelectSession: (id: string) => void;
  onOpenInSplit: (id: string) => void;
  onRenameSession: (id: string, name: string) => Promise<void>;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onRefreshTmux: () => void;
  onAttachTmux: (tmuxName: string) => void;
  onToggleSnippets: () => void;
  onFontSizeChange: (delta: number) => void;
  onThemeChange: (themeId: TerminalThemeId) => void;
  onDownloadTranscript: () => void;
}

function barColor(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-400';
  return 'bg-[#0080ff]';
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  onToggleCollapse,
  onCloseMobile,
  system,
  sessions,
  primarySessionId,
  secondarySessionId,
  splitMode,
  tmux,
  tmuxLoading,
  snippetsOpen,
  snippetCount,
  activeSessionId,
  fontSize,
  themeId,
  onQuickCreateSession,
  onOpenNewSessionModal,
  onSelectSession,
  onOpenInSplit,
  onRenameSession,
  onRequestDeleteSession,
  onRefreshTmux,
  onAttachTmux,
  onToggleSnippets,
  onFontSizeChange,
  onThemeChange,
  onDownloadTranscript,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  const startRename = (session: SessionInfo, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingId(session.id);
    setEditValue(session.name);
  };

  const commitRename = async () => {
    if (!editingId) return;
    const trimmed = editValue.trim();
    const targetId = editingId;
    setEditingId(null);
    const current = sessions.find((s) => s.id === targetId);
    if (trimmed && current && trimmed !== current.name) {
      await onRenameSession(targetId, trimmed);
    }
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditValue('');
  };

  const cpuPct = Math.min(100, Math.max(0, Math.round(system?.cpuPercent ?? 0)));
  const memPct =
    system && system.memTotalBytes > 0
      ? Math.min(100, Math.round((system.memUsedBytes / system.memTotalBytes) * 100))
      : 0;
  const diskPct =
    system && system.diskTotalBytes > 0
      ? Math.min(100, Math.round((system.diskUsedBytes / system.diskTotalBytes) * 100))
      : 0;
  const loadStr =
    system && Array.isArray(system.loadAvg) && system.loadAvg.length > 0
      ? system.loadAvg.map((v) => Number(v).toFixed(2)).join(' / ')
      : '—';

  return (
    <>
      {/* Mobile backdrop */}
      {open && (
        <div
          className="fixed inset-0 bg-[#031b4e]/55 backdrop-blur-[1px] z-30 lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        data-testid="sidebar"
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open}
        className={`fixed lg:static inset-y-0 left-0 z-40 shrink-0 overflow-hidden bg-[#031b4e] text-white select-none transition-all duration-200 ease-out ${
          open
            ? 'w-[272px] translate-x-0 opacity-100 visible border-r border-white/10'
            : 'w-[272px] -translate-x-full lg:translate-x-0 lg:w-0 opacity-0 invisible pointer-events-none border-r-0'
        }`}
      >
        <div className="w-[272px] h-full flex flex-col">
          {/* Compact Brand Header (40px tall to align with top bar) */}
          <div className="h-10 px-3 flex items-center justify-between gap-2 border-b border-white/10 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 rounded-md bg-[#0069ff] flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
                <Terminal className="w-3.5 h-3.5 text-white" strokeWidth={2.4} />
              </div>
              <span className="font-bold text-[14px] tracking-tight text-white truncate">
                TermOcean
              </span>
              <span
                className="w-2 h-2 rounded-full bg-[#15cd72] shadow-[0_0_8px_rgba(21,205,114,0.85)] shrink-0"
                title="Host online"
              />
            </div>

            <button
              type="button"
              onClick={onToggleCollapse}
              data-testid="sidebar-collapse-btn"
              title="Collapse sidebar (Alt+B or Ctrl+Shift+B)"
              aria-label="Collapse sidebar"
              className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Middle Sections */}
          <div className="flex-1 overflow-y-auto sidebar-scroll px-3 py-2.5 space-y-3.5">
            {/* Compact Host & Live Telemetry Card */}
            <section
              data-testid="sidebar-telemetry"
              className="rounded-lg bg-[#02143a] border border-white/10 p-2.5 space-y-2"
            >
              {/* Hostname + Online Badge */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Server className="w-3.5 h-3.5 text-[#3b9eff] shrink-0" />
                  <h1
                    className="text-[13px] font-semibold text-white truncate"
                    title={system?.hostname ?? 'Connecting host...'}
                  >
                    {system?.hostname ?? 'Connecting...'}
                  </h1>
                </div>

                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#15cd72]/15 border border-[#15cd72]/30 text-[10px] font-medium text-[#4ade80] shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                  Online
                </span>
              </div>

              {/* user@host, distro, uptime */}
              <div className="text-[10.5px] text-slate-300/85 space-y-0.5">
                {system ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-blue-200/90 truncate">
                        {system.user}@{system.hostname}
                      </span>
                      <span className="inline-flex items-center gap-1 text-slate-300/80 whitespace-nowrap shrink-0">
                        <Clock className="w-2.5 h-2.5 text-slate-400" />
                        Up {formatUptime(system.uptimeSeconds)}
                      </span>
                    </div>
                    <div
                      className="text-[10px] text-slate-400 truncate"
                      title={`${system.distro || system.platform} • ${system.kernel} (${system.arch})`}
                    >
                      {system.distro || system.platform}
                    </div>
                  </>
                ) : (
                  <div className="text-slate-400">Loading host telemetry...</div>
                )}
              </div>

              {/* Live Metrics */}
              <div className="pt-2 border-t border-white/10 space-y-2">
                {/* CPU */}
                <div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="inline-flex items-center gap-1 text-slate-300/85">
                      <Cpu className="w-3 h-3 text-[#3b9eff]" />
                      CPU
                    </span>
                    <span className="font-mono font-medium text-white">
                      {cpuPct}%
                      {system?.cpuCores ? (
                        <span className="text-slate-400 font-normal ml-1">
                          ({system.cpuCores}c)
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="w-full h-1 bg-white/10 rounded-full overflow-hidden mt-1">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor(cpuPct)}`}
                      style={{ width: `${cpuPct}%` }}
                    />
                  </div>
                </div>

                {/* RAM */}
                <div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="inline-flex items-center gap-1 text-slate-300/85">
                      <MemoryStick className="w-3 h-3 text-[#3b9eff]" />
                      RAM
                    </span>
                    <span className="font-mono font-medium text-white whitespace-nowrap">
                      {system
                        ? `${formatBytes(system.memUsedBytes)} / ${formatBytes(system.memTotalBytes)}`
                        : '—'}
                    </span>
                  </div>
                  <div className="w-full h-1 bg-white/10 rounded-full overflow-hidden mt-1">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor(memPct)}`}
                      style={{ width: `${memPct}%` }}
                    />
                  </div>
                </div>

                {/* Disk */}
                <div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="inline-flex items-center gap-1 text-slate-300/85 min-w-0">
                      <HardDrive className="w-3 h-3 text-[#3b9eff] shrink-0" />
                      <span>Disk</span>
                      {system?.diskMount && (
                        <span className="font-mono text-[9.5px] text-slate-400 truncate">
                          {system.diskMount}
                        </span>
                      )}
                    </span>
                    <span className="font-mono font-medium text-white whitespace-nowrap shrink-0">
                      {system
                        ? `${formatBytes(system.diskUsedBytes)} / ${formatBytes(system.diskTotalBytes)}`
                        : '—'}
                    </span>
                  </div>
                  <div className="w-full h-1 bg-white/10 rounded-full overflow-hidden mt-1">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor(diskPct)}`}
                      style={{ width: `${diskPct}%` }}
                    />
                  </div>
                </div>

                {/* Load Avg */}
                <div className="flex items-center justify-between text-[10.5px] pt-0.5">
                  <span className="inline-flex items-center gap-1 text-slate-300/85">
                    <Activity className="w-3 h-3 text-[#3b9eff]" />
                    Load Avg
                  </span>
                  <span className="font-mono font-medium text-slate-200 whitespace-nowrap">
                    {loadStr}
                  </span>
                </div>
              </div>
            </section>

            {/* Primary Action: New Console */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onQuickCreateSession}
                data-testid="new-console-btn"
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] text-white text-[12.5px] font-semibold shadow-sm transition-colors"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2.5} />
                New Console
              </button>
              <button
                type="button"
                onClick={onOpenNewSessionModal}
                title="Custom console options (Name, CWD, Shell)"
                data-testid="custom-console-btn"
                className="px-2 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-slate-200 hover:text-white border border-white/10 transition-colors"
                aria-label="Custom console options"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Active Sessions */}
            <section>
              <div className="flex items-center justify-between px-1 mb-1.5">
                <h2 className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-300/75">
                  Active Sessions
                </h2>
                <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-slate-200">
                  {sessions.length}
                </span>
              </div>

              {sessions.length === 0 ? (
                <div className="px-3 py-3 rounded-md bg-white/[0.04] border border-white/10 text-center text-[11.5px] text-slate-300/80">
                  No active console sessions.
                </div>
              ) : (
                <ul className="space-y-1">
                  {sessions.map((session) => {
                    const isPrimary = session.id === primarySessionId;
                    const isSecondary = splitMode && session.id === secondarySessionId;
                    const isActive = isPrimary || isSecondary;
                    const isEditing = editingId === session.id;

                    return (
                      <li key={session.id}>
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => !isEditing && onSelectSession(session.id)}
                          onDoubleClick={(e) => startRename(session, e)}
                          onKeyDown={(e) => {
                            if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onSelectSession(session.id);
                            }
                          }}
                          data-testid={`sidebar-session-${session.id}`}
                          className={`group relative rounded-md px-2.5 py-1.5 transition-colors cursor-pointer border ${
                            isPrimary
                              ? 'bg-[#0069ff] border-[#3b9eff]/50 text-white shadow-sm'
                              : isSecondary
                                ? 'bg-[#0069ff]/25 border-[#0080ff]/50 text-white'
                                : 'bg-transparent border-transparent text-slate-200 hover:bg-white/[0.08]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  session.status === 'running'
                                    ? 'bg-[#15cd72]'
                                    : 'bg-amber-400'
                                }`}
                                title={
                                  session.status === 'running'
                                    ? 'Running'
                                    : `Exited (${session.exitCode ?? '?'})`
                                }
                              />

                              {isEditing ? (
                                <input
                                  ref={editInputRef}
                                  type="text"
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  onBlur={commitRename}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitRename();
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      cancelRename();
                                    }
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                  className="w-full px-1.5 py-0.5 text-[12px] font-medium rounded bg-[#031b4e] text-white border border-white/40 focus:outline-none focus:border-white"
                                />
                              ) : (
                                <span
                                  className="text-[12.5px] font-medium truncate"
                                  title={`${session.name} (double-click to rename)`}
                                >
                                  {session.name}
                                </span>
                              )}
                            </div>

                            {/* Action buttons */}
                            {!isEditing && (
                              <div
                                className={`flex items-center gap-0.5 shrink-0 ${
                                  isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                } transition-opacity`}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenInSplit(session.id);
                                  }}
                                  title="Open in Split Pane"
                                  className="p-1 rounded hover:bg-white/20 text-white/80 hover:text-white"
                                >
                                  <Columns2 className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => startRename(session, e)}
                                  title="Rename session"
                                  className="p-1 rounded hover:bg-white/20 text-white/80 hover:text-white"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRequestDeleteSession(session);
                                  }}
                                  title="Kill / close session"
                                  className="p-1 rounded hover:bg-red-500/80 text-white/80 hover:text-white"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Metadata badges */}
                          <div className="mt-1 flex items-center gap-1 flex-wrap pl-3.5">
                            <span
                              className={`text-[9.5px] font-mono px-1.5 py-0.2 rounded ${
                                isPrimary
                                  ? 'bg-black/20 text-blue-100'
                                  : 'bg-white/10 text-slate-300'
                              }`}
                            >
                              {basename(session.shell)}
                            </span>
                            {session.pid > 0 && (
                              <span
                                className={`text-[9.5px] font-mono px-1.5 py-0.2 rounded ${
                                  isPrimary
                                    ? 'bg-black/20 text-blue-100'
                                    : 'bg-white/10 text-slate-300'
                                }`}
                              >
                                PID {session.pid}
                              </span>
                            )}
                            {session.tmuxSession && (
                              <span className="text-[9.5px] font-mono px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                                tmux:{session.tmuxSession}
                              </span>
                            )}
                            {isPrimary && splitMode && (
                              <span className="text-[9.5px] font-semibold px-1.5 py-0.2 rounded bg-white/20 text-white">
                                Left
                              </span>
                            )}
                            {isSecondary && splitMode && (
                              <span className="text-[9.5px] font-semibold px-1.5 py-0.2 rounded bg-[#0080ff]/40 text-blue-100">
                                Right
                              </span>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* tmux Sessions */}
            <section className="pt-2.5 border-t border-white/10">
              <div className="flex items-center justify-between px-1 mb-1.5">
                <div className="flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-300/80" />
                  <h2 className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-300/75">
                    tmux Sessions
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={onRefreshTmux}
                  title="Refresh tmux sessions"
                  className="p-1 rounded text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${tmuxLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {!tmux || !tmux.available ? (
                <p className="px-1.5 py-1 text-[11px] text-slate-400">
                  {tmux ? 'tmux not available on host.' : 'Scanning tmux...'}
                </p>
              ) : tmux.sessions.length === 0 ? (
                <p className="px-1.5 py-1 text-[11px] text-slate-400">
                  No running tmux sessions found.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {tmux.sessions.map((ts) => (
                    <li
                      key={ts.name}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-white/[0.05] border border-white/10"
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-mono font-medium text-white truncate">
                          {ts.name}
                        </div>
                        <div className="text-[10px] text-slate-300/80">
                          {ts.windows} {ts.windows === 1 ? 'window' : 'windows'}
                          {ts.attached ? ' • attached' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onAttachTmux(ts.name)}
                        className="shrink-0 px-2 py-1 rounded text-[11px] font-semibold bg-[#0069ff]/80 hover:bg-[#0080ff] text-white transition-colors"
                      >
                        Attach
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Bottom Console Appearance & Tools Footer */}
          <div className="p-2.5 border-t border-white/10 space-y-2 bg-[#02143a] shrink-0">
            {/* Theme Selector */}
            <div className="relative flex items-center">
              <Palette className="w-3.5 h-3.5 text-[#3b9eff] absolute left-2.5 pointer-events-none" />
              <select
                value={themeId}
                onChange={(e) => onThemeChange(e.target.value as TerminalThemeId)}
                data-testid="sidebar-theme-select"
                title="Terminal color theme"
                aria-label="Terminal theme"
                className="w-full pl-8 pr-7 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.11] border border-white/10 text-[12px] font-medium text-slate-100 focus:outline-none focus:border-[#0080ff] cursor-pointer appearance-none transition-colors"
              >
                {TERMINAL_THEME_LIST.map((t) => (
                  <option key={t.id} value={t.id} className="bg-[#031b4e] text-white">
                    {t.label}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
            </div>

            {/* Font Size + Download Transcript */}
            <div className="flex items-center gap-1.5">
              <div
                className="inline-flex items-center rounded-md border border-white/10 bg-white/[0.07] overflow-hidden shrink-0"
                title="Terminal font size"
              >
                <button
                  type="button"
                  onClick={() => onFontSizeChange(-1)}
                  data-testid="font-decrease-btn"
                  title="Decrease font size"
                  aria-label="Decrease font size"
                  className="px-2 py-1.5 text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span
                  data-testid="font-size-value"
                  className="px-2 text-[11px] font-mono font-medium text-white border-x border-white/10 select-none"
                >
                  {fontSize}px
                </span>
                <button
                  type="button"
                  onClick={() => onFontSizeChange(1)}
                  data-testid="font-increase-btn"
                  title="Increase font size"
                  aria-label="Increase font size"
                  className="px-2 py-1.5 text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <button
                type="button"
                disabled={!activeSessionId}
                onClick={onDownloadTranscript}
                data-testid="sidebar-transcript-btn"
                title="Download terminal transcript (.txt)"
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-[11.5px] font-medium text-slate-200 hover:text-white disabled:opacity-40 transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[#3b9eff]" />
                <span>Transcript</span>
              </button>
            </div>

            {/* Quick Snippets Toggle */}
            <button
              type="button"
              onClick={onToggleSnippets}
              data-testid="sidebar-snippets-btn"
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[12px] font-medium transition-colors border ${
                snippetsOpen
                  ? 'bg-[#0069ff]/25 border-[#0080ff]/60 text-white'
                  : 'bg-white/[0.07] hover:bg-white/[0.12] border-white/10 text-slate-200'
              }`}
            >
              <span className="flex items-center gap-2">
                <Code2 className="w-3.5 h-3.5 text-[#3b9eff]" />
                Quick Snippets
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="text-[10.5px] font-mono px-1.5 py-0.2 rounded bg-white/10 text-slate-200">
                  {snippetCount}
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-slate-300 transition-transform ${
                    snippetsOpen ? 'rotate-180' : ''
                  }`}
                />
              </span>
            </button>

            {system && (
              <div className="px-0.5 flex items-center justify-between text-[9.5px] text-slate-400/85 font-mono">
                <span className="truncate">{system.arch}</span>
                <span className="truncate ml-2" title={system.kernel}>
                  {system.kernel}
                </span>
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
};
