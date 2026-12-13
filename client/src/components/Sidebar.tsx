import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  Plus,
  SlidersHorizontal,
  Columns2,
  Pencil,
  Trash2,
  Check,
  Copy,
  RefreshCw,
  Layers,
  Code2,
  ChevronRight,
  X,
  Wifi,
} from 'lucide-react';
import type { SessionInfo, SystemInfo, TmuxResponse } from '../types';
import { basename, copyTextToClipboard } from '../utils/format';

interface SidebarProps {
  open: boolean;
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
  onQuickCreateSession: () => void;
  onOpenNewSessionModal: () => void;
  onSelectSession: (id: string) => void;
  onOpenInSplit: (id: string) => void;
  onRenameSession: (id: string, name: string) => Promise<void>;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onRefreshTmux: () => void;
  onAttachTmux: (tmuxName: string) => void;
  onToggleSnippets: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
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
  onQuickCreateSession,
  onOpenNewSessionModal,
  onSelectSession,
  onOpenInSplit,
  onRenameSession,
  onRequestDeleteSession,
  onRefreshTmux,
  onAttachTmux,
  onToggleSnippets,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  const tailscaleIp = system?.tailscaleIp;
  const tailscaleUrl = tailscaleIp
    ? `${window.location.protocol}//${tailscaleIp}${window.location.port ? `:${window.location.port}` : ''}`
    : window.location.origin;

  const handleCopyTailscaleUrl = async () => {
    const ok = await copyTextToClipboard(tailscaleUrl);
    if (ok) {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    }
  };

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

  if (!open) return null;

  return (
    <>
      {/* Mobile backdrop */}
      <div
        className="fixed inset-0 bg-[#031b4e]/50 z-30 lg:hidden"
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      <aside className="fixed lg:static inset-y-0 left-0 z-40 w-[264px] shrink-0 bg-[#031b4e] text-white flex flex-col border-r border-white/10 select-none">
        {/* Brand Header */}
        <div className="px-4 pt-4 pb-3.5 border-b border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#0069ff] flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
                <Terminal className="w-4 h-4 text-white" strokeWidth={2.4} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-[15px] tracking-tight text-white">TermOcean</span>
                  <span
                    className="w-2 h-2 rounded-full bg-[#15cd72] shadow-[0_0_8px_rgba(21,205,114,0.8)] shrink-0"
                    title="Host online"
                  />
                </div>
                <p className="text-[10px] uppercase tracking-wider text-slate-300/75 font-semibold">
                  Local Console
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden p-1 rounded text-slate-300 hover:text-white hover:bg-white/10"
              aria-label="Close sidebar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Tailscale IP / URL Pill */}
          <button
            type="button"
            onClick={handleCopyTailscaleUrl}
            title={`Click to copy ${tailscaleUrl}`}
            className="mt-3 w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-left transition-colors group"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Wifi className="w-3.5 h-3.5 text-[#15cd72] shrink-0" />
              <span className="text-[11px] font-mono text-slate-200 truncate">
                {tailscaleIp ? tailscaleIp : window.location.host}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-300 group-hover:text-white shrink-0">
              {copiedUrl ? (
                <>
                  <Check className="w-3 h-3 text-[#15cd72]" />
                  <span className="text-[#15cd72]">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>URL</span>
                </>
              )}
            </span>
          </button>

          {/* Primary Action: New Console */}
          <div className="mt-3 flex items-center gap-1.5">
            <button
              type="button"
              onClick={onQuickCreateSession}
              data-testid="new-console-btn"
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] text-white text-[13px] font-semibold shadow-sm transition-colors"
            >
              <Plus className="w-4 h-4" strokeWidth={2.4} />
              New Console
            </button>
            <button
              type="button"
              onClick={onOpenNewSessionModal}
              title="Custom console options (Name, CWD, Shell)"
              data-testid="custom-console-btn"
              className="px-2.5 py-2 rounded-md bg-white/10 hover:bg-white/15 text-slate-200 hover:text-white border border-white/10 transition-colors"
              aria-label="Custom console options"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Middle Sections */}
        <div className="flex-1 overflow-y-auto sidebar-scroll px-3 py-3 space-y-5">
          {/* Active Sessions */}
          <section>
            <div className="flex items-center justify-between px-1.5 mb-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300/75">
                Active Sessions
              </h2>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-slate-200">
                {sessions.length}
              </span>
            </div>

            {sessions.length === 0 ? (
              <div className="px-3 py-4 rounded-md bg-white/[0.04] border border-white/10 text-center text-[12px] text-slate-300/80">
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
                        className={`group relative rounded-md px-2.5 py-2 transition-colors cursor-pointer border ${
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
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                session.status === 'running'
                                  ? 'bg-[#15cd72]'
                                  : 'bg-amber-400'
                              }`}
                              title={session.status === 'running' ? 'Running' : `Exited (${session.exitCode ?? '?'})`}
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
                                className="text-[13px] font-medium truncate"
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
                                <Columns2 className="w-3.5 h-3.5" />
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
                        <div className="mt-1.5 flex items-center gap-1.5 flex-wrap pl-4">
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                              isPrimary ? 'bg-black/20 text-blue-100' : 'bg-white/10 text-slate-300'
                            }`}
                          >
                            {basename(session.shell)}
                          </span>
                          {session.pid > 0 && (
                            <span
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                isPrimary ? 'bg-black/20 text-blue-100' : 'bg-white/10 text-slate-300'
                              }`}
                            >
                              PID {session.pid}
                            </span>
                          )}
                          {session.tmuxSession && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                              tmux:{session.tmuxSession}
                            </span>
                          )}
                          {isPrimary && splitMode && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/20 text-white">
                              Left
                            </span>
                          )}
                          {isSecondary && splitMode && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#0080ff]/40 text-blue-100">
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
          <section className="pt-3 border-t border-white/10">
            <div className="flex items-center justify-between px-1.5 mb-2">
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-slate-300/80" />
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300/75">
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
              <p className="px-2 py-2 text-[11px] text-slate-400">
                {tmux ? 'tmux not available on host.' : 'Scanning tmux...'}
              </p>
            ) : tmux.sessions.length === 0 ? (
              <p className="px-2 py-2 text-[11px] text-slate-400">
                No running tmux sessions found.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {tmux.sessions.map((ts) => (
                  <li
                    key={ts.name}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-white/[0.05] border border-white/10"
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

        {/* Bottom Utility Bar */}
        <div className="p-3 border-t border-white/10 space-y-2.5 bg-[#02153d]">
          <button
            type="button"
            onClick={onToggleSnippets}
            data-testid="sidebar-snippets-btn"
            className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-[13px] font-medium transition-colors border ${
              snippetsOpen
                ? 'bg-[#0069ff]/25 border-[#0080ff]/60 text-white'
                : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/10 text-slate-200'
            }`}
          >
            <span className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-[#3b9eff]" />
              Quick Snippets
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-slate-200">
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
            <div className="px-1 flex items-center justify-between text-[10px] text-slate-400 font-mono">
              <span className="truncate">{system.arch}</span>
              <span className="truncate ml-2" title={system.kernel}>
                {system.kernel}
              </span>
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
