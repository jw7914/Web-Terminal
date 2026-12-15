import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  Plus,
  SlidersHorizontal,
  Columns2,
  Pencil,
  Trash2,
  ChevronDown,
  Server,
  Clock,
  Cpu,
  MemoryStick,
  HardDrive,
  Activity,
  Palette,
  Minus,
  Download,
  KeyRound,
  LogOut,
  Users,
  Box,
  Shield,
  AlertTriangle,
} from 'lucide-react';
import { TERMINAL_THEME_LIST } from '../themes';
import type {
  CurrentUserInfo,
  ServicesResponse,
  SessionInfo,
  SystemInfo,
  TerminalThemeId,
} from '../types';
import { basename, formatBytes, formatUptime } from '../utils/format';
import { ServiceSwitcher } from './ServiceSwitcher';

interface SidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  system: SystemInfo | null;
  services?: ServicesResponse | null;
  servicesLoading?: boolean;
  onRefreshServices?: (force?: boolean) => void;
  sessions: SessionInfo[];
  paneIndexBySessionId: Record<string, number>;
  focusedSessionId: string | null;
  paneCount: number;
  activeSessionId: string | null;
  fontSize: number;
  themeId: TerminalThemeId;
  onQuickCreateSession: () => void;
  onOpenNewSessionModal: () => void;
  onSelectSession: (id: string) => void;
  onOpenInSplit: (id: string) => void;
  onRenameSession: (id: string, name: string) => Promise<void>;
  onRequestDeleteSession: (session: SessionInfo) => void;
  onReorderSessions: (draggedId: string, targetId: string, position: 'before' | 'after') => void;
  onDragSessionStart?: (id: string) => void;
  onDragSessionEnd?: () => void;
  onFontSizeChange: (delta: number) => void;
  onThemeChange: (themeId: TerminalThemeId) => void;
  onDownloadTranscript: () => void;
  authRequired?: boolean;
  currentUser?: CurrentUserInfo | null;
  onOpenPasskeysModal?: () => void;
  onOpenUsersModal?: () => void;
  onSignOut?: () => void;
}

function barColor(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-400';
  return 'bg-[#0080ff]';
}

export const Sidebar: React.FC<SidebarProps> = ({
  open,
  onCloseMobile,
  system,
  services = null,
  servicesLoading = false,
  onRefreshServices,
  sessions,
  paneIndexBySessionId,
  focusedSessionId,
  paneCount,
  activeSessionId,
  fontSize,
  themeId,
  onQuickCreateSession,
  onOpenNewSessionModal,
  onSelectSession,
  onOpenInSplit,
  onRenameSession,
  onRequestDeleteSession,
  onReorderSessions,
  onDragSessionStart,
  onDragSessionEnd,
  onFontSizeChange,
  onThemeChange,
  onDownloadTranscript,
  authRequired = false,
  currentUser = null,
  onOpenPasskeysModal,
  onOpenUsersModal,
  onSignOut,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    targetId: string;
    position: 'before' | 'after';
  } | null>(null);
  const draggedIdRef = useRef<string | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);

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

  const isMemberSandbox = currentUser?.role === 'member' || system?.mode === 'sandbox';
  const isAdmin = currentUser?.role === 'admin';

  const cpuPct = Math.min(100, Math.max(0, Math.round(system?.cpuPercent ?? 0)));
  const memTotal = system?.memTotalBytes ?? 0;
  const memUsed = system?.memUsedBytes ?? 0;
  const memPct = memTotal > 0 ? Math.min(100, Math.round((memUsed / memTotal) * 100)) : 0;
  const diskTotal = system?.diskTotalBytes ?? 0;
  const diskUsed = system?.diskUsedBytes ?? 0;
  const diskPct = diskTotal > 0 ? Math.min(100, Math.round((diskUsed / diskTotal) * 100)) : 0;
  const loadStr =
    system && Array.isArray(system.loadAvg) && system.loadAvg.length > 0
      ? system.loadAvg.map((v) => Number(v).toFixed(2)).join(' / ')
      : '—';

  const sandboxStatus = system?.containerStatus ?? (system?.dockerAvailable === false ? 'unavailable' : 'missing');
  const sandboxStatusMeta =
    sandboxStatus === 'running'
      ? {
          label: 'Running',
          dotClass: 'bg-[#15cd72]',
          pillClass: 'bg-[#15cd72]/15 border-[#15cd72]/30 text-[#4ade80]',
        }
      : sandboxStatus === 'exited'
        ? {
            label: 'Stopped',
            dotClass: 'bg-amber-400',
            pillClass: 'bg-amber-500/15 border-amber-400/35 text-amber-200',
          }
        : sandboxStatus === 'unavailable'
          ? {
              label: 'Unavailable',
              dotClass: 'bg-red-400',
              pillClass: 'bg-red-500/15 border-red-400/35 text-red-200',
            }
          : {
              label: 'Ready',
              dotClass: 'bg-slate-400',
              pillClass: 'bg-white/10 border-white/15 text-slate-300',
            };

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
          <div className="h-10 px-3 flex items-center gap-2 border-b border-white/10 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 rounded-md bg-[#0069ff] flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
                <Terminal className="w-3.5 h-3.5 text-white" strokeWidth={2.4} />
              </div>
              <span className="font-bold text-[14px] tracking-tight text-white truncate">
                Terminal
              </span>
              <span
                className="w-2 h-2 rounded-full bg-[#15cd72] shadow-[0_0_8px_rgba(21,205,114,0.85)] shrink-0"
                title={isMemberSandbox ? 'Sandbox workspace online' : 'Host online'}
              />
            </div>
          </div>

          {/* Scrollable Middle Sections */}
          <div className="flex-1 overflow-y-auto sidebar-scroll px-3 py-2.5 space-y-3.5">
            {isMemberSandbox ? (
              /* Sandboxed Member Workspace Card (Zero host telemetry exposed) */
              <section
                data-testid="sidebar-sandbox-card"
                className="rounded-lg bg-[#02143a] border border-white/10 p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Box className="w-3.5 h-3.5 text-[#3b9eff] shrink-0" />
                    <h1
                      className="text-[13px] font-semibold text-white truncate"
                      title={currentUser?.displayName || system?.user || 'Workspace'}
                    >
                      {currentUser?.displayName || system?.user || 'Workspace'}
                    </h1>
                  </div>

                  <span
                    data-testid="sandbox-status-badge"
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-medium shrink-0 ${sandboxStatusMeta.pillClass}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${sandboxStatusMeta.dotClass}`} />
                    {sandboxStatusMeta.label}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="font-mono text-blue-200/90 truncate">
                    @{currentUser?.username || system?.user || 'member'}
                  </span>
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0069ff]/20 border border-[#0080ff]/35 text-[9.5px] font-medium text-[#93c5fd] shrink-0">
                    <Shield className="w-2.5 h-2.5 text-[#60a5fa]" />
                    Sandboxed Container
                  </span>
                </div>

                <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[10.5px]">
                  <span className="text-slate-300/80">Workspace</span>
                  <span
                    className="font-mono text-slate-200 truncate max-w-[155px]"
                    title={system?.cwd || '/workspace'}
                  >
                    /workspace
                  </span>
                </div>

                {(system?.dockerAvailable === false || sandboxStatus === 'unavailable') && (
                  <div
                    data-testid="sandbox-unavailable-notice"
                    className="rounded-md bg-amber-500/10 border border-amber-400/35 px-2 py-1.5 flex items-start gap-1.5 text-[10.5px] text-amber-200 leading-snug"
                  >
                    <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
                    <span>Docker sandbox is unavailable. Ask your server admin to start Docker.</span>
                  </div>
                )}
              </section>
            ) : (
              /* Compact Host & Live Telemetry Card (Admin only) */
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
                          Up {formatUptime(system.uptimeSeconds ?? 0)}
                        </span>
                      </div>
                      <div
                        className="text-[10px] text-slate-400 truncate"
                        title={`${system.distro || system.platform || ''} • ${system.kernel || ''} (${system.arch || ''})`}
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
                          ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}`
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
                          ? `${formatBytes(diskUsed)} / ${formatBytes(diskTotal)}`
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
            )}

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
                    const paneNumber = paneIndexBySessionId[session.id];
                    const isFocusedPane = session.id === focusedSessionId;
                    const isVisibleInSplit = paneNumber !== undefined;
                    const isActive = isFocusedPane || isVisibleInSplit;
                    const isEditing = editingId === session.id;
                    const isDragging = draggedSessionId === session.id;
                    const showDropBefore =
                      dropIndicator?.targetId === session.id && dropIndicator.position === 'before';
                    const showDropAfter =
                      dropIndicator?.targetId === session.id && dropIndicator.position === 'after';

                    return (
                      <li key={session.id}>
                        <div
                          role="button"
                          tabIndex={0}
                          draggable={!isEditing}
                          onClick={() => !isEditing && onSelectSession(session.id)}
                          onDoubleClick={(e) => startRename(session, e)}
                          onKeyDown={(e) => {
                            if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onSelectSession(session.id);
                            }
                          }}
                          onDragStart={(e) => {
                            if (isEditing) {
                              e.preventDefault();
                              return;
                            }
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
                              e.clientY > 0 && e.clientY > rect.top + rect.height / 2
                                ? 'after'
                                : 'before';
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
                              setDropIndicator((prev) =>
                                prev?.targetId === session.id ? null : prev
                              );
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
                                  : e.clientY > 0 && e.clientY > rect.top + rect.height / 2
                                    ? 'after'
                                    : 'before';
                              onReorderSessions(sourceId, session.id, position);
                            }
                            clearDragState();
                          }}
                          onDragEnd={clearDragState}
                          data-testid={`sidebar-session-${session.id}`}
                          data-session-id={session.id}
                          className={`group relative rounded-md px-2.5 py-1.5 transition-colors cursor-pointer border ${
                            isDragging ? 'opacity-45' : ''
                          } ${
                            isFocusedPane
                              ? 'bg-[#0069ff] border-[#3b9eff]/50 text-white shadow-sm'
                              : isVisibleInSplit
                                ? 'bg-[#0069ff]/25 border-[#0080ff]/50 text-white'
                                : 'bg-transparent border-transparent text-slate-200 hover:bg-white/[0.08]'
                          }`}
                        >
                          {showDropBefore && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute -top-[3px] left-1 right-1 h-[2px] rounded-full bg-[#0069ff] shadow-[0_0_6px_rgba(0,105,255,0.85)]"
                            />
                          )}
                          {showDropAfter && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute -bottom-[3px] left-1 right-1 h-[2px] rounded-full bg-[#0069ff] shadow-[0_0_6px_rgba(0,105,255,0.85)]"
                            />
                          )}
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
                                  draggable={false}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onDragStart={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                  }}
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
                                  draggable={false}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onDragStart={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                  }}
                                  onClick={(e) => startRename(session, e)}
                                  title="Rename session"
                                  className="p-1 rounded hover:bg-white/20 text-white/80 hover:text-white"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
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
                                isFocusedPane
                                  ? 'bg-black/20 text-blue-100'
                                  : 'bg-white/10 text-slate-300'
                              }`}
                            >
                              {basename(session.shell)}
                            </span>
                            {session.pid !== null && session.pid > 0 && (
                              <span
                                className={`text-[9.5px] font-mono px-1.5 py-0.2 rounded ${
                                  isFocusedPane
                                    ? 'bg-black/20 text-blue-100'
                                    : 'bg-white/10 text-slate-300'
                                }`}
                              >
                                PID {session.pid}
                              </span>
                            )}
                            {paneCount > 1 && paneNumber !== undefined && (
                              <span
                                className={`text-[9.5px] font-mono font-semibold px-1.5 py-0.2 rounded ${
                                  isFocusedPane
                                    ? 'bg-white/25 text-white'
                                    : 'bg-[#0080ff]/40 text-blue-100'
                                }`}
                              >
                                Pane {paneNumber}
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

            {/* Flame Homelab Services Card (Admin only; hidden for sandboxed members) */}
            {!isMemberSandbox && (
              <ServiceSwitcher
                services={services}
                loading={servicesLoading}
                onRefresh={(force) => onRefreshServices?.(force)}
              />
            )}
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

            {authRequired && (
              <div className="space-y-1.5 pt-1.5 border-t border-white/10">
                <div className="flex items-center gap-1.5">
                  {isAdmin && onOpenUsersModal && (
                    <button
                      type="button"
                      onClick={onOpenUsersModal}
                      data-testid="sidebar-users-btn"
                      title="Manage users, invites, and sandboxes"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff]/20 hover:bg-[#0069ff]/30 border border-[#0080ff]/40 text-[11.5px] font-medium text-[#bfdbfe] hover:text-white transition-colors"
                    >
                      <Users className="w-3.5 h-3.5 text-[#60a5fa]" />
                      <span>Users</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onOpenPasskeysModal}
                    data-testid="sidebar-passkeys-btn"
                    title="Manage registered passkeys & device invites"
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 text-[11.5px] font-medium text-slate-200 hover:text-white transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-[#3b9eff]" />
                    <span>Passkeys</span>
                  </button>
                  {!(isAdmin && onOpenUsersModal) && (
                    <button
                      type="button"
                      onClick={onSignOut}
                      data-testid="sidebar-signout-btn"
                      title="Sign out of Terminal"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-red-500/20 border border-white/10 hover:border-red-400/35 text-[11.5px] font-medium text-slate-200 hover:text-red-200 transition-colors"
                    >
                      <LogOut className="w-3.5 h-3.5 text-slate-400" />
                      <span>Sign Out</span>
                    </button>
                  )}
                </div>
                {isAdmin && onOpenUsersModal && (
                  <button
                    type="button"
                    onClick={onSignOut}
                    data-testid="sidebar-signout-btn"
                    title="Sign out of Terminal"
                    className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/[0.07] hover:bg-red-500/20 border border-white/10 hover:border-red-400/35 text-[11.5px] font-medium text-slate-200 hover:text-red-200 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5 text-slate-400" />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            )}

            {system && !isMemberSandbox && (system.arch || system.kernel) && (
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
