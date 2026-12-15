import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Users,
  UserPlus,
  RefreshCw,
  Copy,
  Check,
  Trash2,
  KeyRound,
  Terminal,
  Box,
  RotateCw,
  Ban,
  UserCheck,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Link2,
  Clock,
  Shield,
  ArrowRightLeft,
} from 'lucide-react';
import { copyTextToClipboard, formatTimestamp } from '../utils/format';
import { formatPasskeyError } from '../utils/passkey';

export interface AdminUserPasskeySummary {
  id: string;
  name: string;
  createdAt: string | number;
  lastUsedAt: string | number | null;
}

export interface AdminUserRecord {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  disabled: boolean;
  passkeyCount: number;
  passkeys?: AdminUserPasskeySummary[];
  sessionCount: number;
  containerStatus: 'running' | 'exited' | 'missing' | 'unavailable' | null;
  workspaceDir: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AdminInviteRecord {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  createdAt: string;
  expiresAt: string;
}

export interface DockerSandboxInfo {
  available: boolean;
  version: string | null;
  image: string;
  error: string | null;
  setupHint?: string;
}

export interface AdminUsersResponse {
  users: AdminUserRecord[];
  invites: AdminInviteRecord[];
  docker: DockerSandboxInfo;
}

export interface CreatedUserInvite {
  invite: AdminInviteRecord;
  code: string;
  inviteUrl?: string;
}

export interface UsersModalProps {
  open: boolean;
  currentUserId: string | null;
  currentPasskeyId?: string;
  isSecureOrigin?: boolean;
  onClose: () => void;
  onLoad: () => Promise<AdminUsersResponse>;
  onCreateInvite: (input: {
    username: string;
    displayName: string;
    role: 'admin' | 'member';
    expiresInHours: number;
  }) => Promise<CreatedUserInvite>;
  onRevokeInvite: (inviteId: string) => Promise<void>;
  onUpdateUser: (
    userId: string,
    patch: { disabled?: boolean; role?: 'admin' | 'member'; displayName?: string }
  ) => Promise<void>;
  onDeleteUser: (userId: string) => Promise<void>;
  onRestartSandbox: (userId: string) => Promise<void>;
  onRegisterNewUserPasskey?: (input: {
    username: string;
    displayName: string;
    role: 'admin' | 'member';
    passkeyName: string;
  }) => Promise<void>;
  onAssignPasskey?: (
    passkeyId: string,
    input: { username: string; displayName?: string; role?: 'admin' | 'member' }
  ) => Promise<void>;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const DEFAULT_SETUP_HINT =
  'sudo usermod -aG docker $USER && systemctl --user restart terminal-gui.service';

function suggestUsernameFromPasskeyName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 32);
  if (cleaned.length >= 2) return cleaned;
  return cleaned ? `${cleaned}1` : 'member';
}

function getInitials(displayName: string, username: string): string {
  const source = (displayName || username || '?').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function formatExpiryCountdown(expiresAt: string): string {
  const targetMs = new Date(expiresAt).getTime();
  if (Number.isNaN(targetMs)) return '';
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return 'Expired';
  const totalMins = Math.ceil(diffMs / 60_000);
  if (totalMins < 60) return `in ${totalMins}m`;
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 48) {
    return remMins > 0 ? `in ${totalHours}h ${remMins}m` : `in ${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `in ${days}d ${remHours}h` : `in ${days}d`;
}

function getContainerStatusMeta(status: AdminUserRecord['containerStatus']): {
  label: string;
  dot: string;
  badge: string;
} {
  switch (status) {
    case 'running':
      return {
        label: 'Running',
        dot: 'bg-[#15cd72]',
        badge: 'bg-[#15cd72]/15 text-[#4ade80] border-[#15cd72]/35',
      };
    case 'exited':
      return {
        label: 'Stopped',
        dot: 'bg-amber-400',
        badge: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
      };
    case 'unavailable':
      return {
        label: 'Unavailable',
        dot: 'bg-red-400',
        badge: 'bg-red-500/15 text-red-300 border-red-500/35',
      };
    case 'missing':
    default:
      return {
        label: 'Not Created',
        dot: 'bg-[#64748b]',
        badge: 'bg-[#1b2028] text-[#94a3b8] border-[#2d3540]',
      };
  }
}

export const UsersModal: React.FC<UsersModalProps> = ({
  open,
  currentUserId,
  currentPasskeyId,
  isSecureOrigin = true,
  onClose,
  onLoad,
  onCreateInvite,
  onRevokeInvite,
  onUpdateUser,
  onDeleteUser,
  onRestartSandbox,
  onRegisterNewUserPasskey,
  onAssignPasskey,
}) => {
  const [data, setData] = useState<AdminUsersResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Invite form state
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [expiresInHours, setExpiresInHours] = useState<number>(24);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [registeringUserPasskey, setRegisteringUserPasskey] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<CreatedUserInvite | null>(null);

  // Copy feedback states
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedHint, setCopiedHint] = useState(false);

  // Per-row action states
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [restartingUserId, setRestartingUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [splittingPasskeyId, setSplittingPasskeyId] = useState<string | null>(null);
  const [splitUsername, setSplitUsername] = useState('');
  const [splitDisplayName, setSplitDisplayName] = useState('');
  const [assigningPasskeyId, setAssigningPasskeyId] = useState<string | null>(null);

  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;
  const loadReqIdRef = useRef(0);

  const loadData = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await onLoadRef.current();
      if (loadReqIdRef.current !== reqId) return;
      setData(res);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : 'Failed to load users and invites');
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (open) {
      setError(null);
      setSuccessMsg(null);
      setUsername('');
      setDisplayName('');
      setRole('member');
      setExpiresInHours(24);
      setCreatedInvite(null);
      setConfirmDeleteUserId(null);
      setCopiedCode(false);
      setCopiedLink(false);
      setCopiedHint(false);
      setSplittingPasskeyId(null);
      setSplitUsername('');
      setSplitDisplayName('');
      void loadData();
    }
  }, [open, loadData]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const normalizedUsername = username.trim().toLowerCase();
  const usernameInvalid =
    normalizedUsername.length > 0 && !USERNAME_RE.test(normalizedUsername);

  const buildInviteLink = (created: CreatedUserInvite): string => {
    if (created.inviteUrl) return created.inviteUrl;
    if (typeof window === 'undefined') return `/invite/${encodeURIComponent(created.code)}`;
    return `${window.location.origin}/invite/${encodeURIComponent(created.code)}`;
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!USERNAME_RE.test(normalizedUsername)) {
      setError(
        'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
      );
      return;
    }

    setCreatingInvite(true);
    setError(null);
    setSuccessMsg(null);
    setCopiedCode(false);
    setCopiedLink(false);

    try {
      const created = await onCreateInvite({
        username: normalizedUsername,
        displayName: displayName.trim() || normalizedUsername,
        role,
        expiresInHours,
      });
      setCreatedInvite(created);
      setUsername('');
      setDisplayName('');
      setRole('member');
      setSuccessMsg(`Invite created for @${created.invite.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRegisterNewUserPasskey = async () => {
    if (!onRegisterNewUserPasskey) return;
    if (!USERNAME_RE.test(normalizedUsername)) {
      setError(
        'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
      );
      return;
    }

    setRegisteringUserPasskey(true);
    setError(null);
    setSuccessMsg(null);
    setCreatedInvite(null);

    const resolvedDisplay = displayName.trim() || normalizedUsername;
    try {
      await onRegisterNewUserPasskey({
        username: normalizedUsername,
        displayName: resolvedDisplay,
        role,
        passkeyName: `${resolvedDisplay} Passkey`,
      });
      setUsername('');
      setDisplayName('');
      setRole('member');
      setSuccessMsg(
        role === 'member'
          ? `Registered passkey & created sandboxed user @${normalizedUsername}! Sign out and sign in with that passkey to open their isolated container.`
          : `Registered passkey & created admin user @${normalizedUsername}.`
      );
      await loadData();
    } catch (err) {
      setError(formatPasskeyError(err, 'Failed to register passkey for new user.'));
    } finally {
      setRegisteringUserPasskey(false);
    }
  };

  const startSplitPasskey = (pk: AdminUserPasskeySummary) => {
    setSplittingPasskeyId(pk.id);
    setSplitUsername(suggestUsernameFromPasskeyName(pk.name));
    setSplitDisplayName(pk.name);
    setError(null);
    setSuccessMsg(null);
  };

  const handleConfirmSplitPasskey = async (pk: AdminUserPasskeySummary) => {
    if (!onAssignPasskey) return;
    const normalized = splitUsername.trim().toLowerCase();
    if (!USERNAME_RE.test(normalized)) {
      setError(
        'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
      );
      return;
    }

    setAssigningPasskeyId(pk.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await onAssignPasskey(pk.id, {
        username: normalized,
        displayName: splitDisplayName.trim() || normalized,
        role: 'member',
      });
      setSplittingPasskeyId(null);
      setSplitUsername('');
      setSplitDisplayName('');
      setSuccessMsg(`Moved passkey "${pk.name}" to new sandboxed user @${normalized}!`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to move passkey to sandboxed user');
    } finally {
      setAssigningPasskeyId(null);
    }
  };

  const handleRevokeInvite = async (inv: AdminInviteRecord) => {
    setRevokingId(inv.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await onRevokeInvite(inv.id);
      if (createdInvite?.invite.id === inv.id) {
        setCreatedInvite(null);
      }
      setSuccessMsg(`Revoked invite for @${inv.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite');
    } finally {
      setRevokingId(null);
    }
  };

  const handleToggleDisable = async (user: AdminUserRecord) => {
    setTogglingUserId(user.id);
    setConfirmDeleteUserId(null);
    setError(null);
    setSuccessMsg(null);
    try {
      const nextDisabled = !user.disabled;
      await onUpdateUser(user.id, { disabled: nextDisabled });
      setSuccessMsg(
        nextDisabled
          ? `Disabled @${user.username} and ended their active sessions.`
          : `Re-enabled @${user.username}.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
    } finally {
      setTogglingUserId(null);
    }
  };

  const handleDeleteUser = async (user: AdminUserRecord) => {
    if (user.id === currentUserId) return;
    setDeletingUserId(user.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await onDeleteUser(user.id);
      setConfirmDeleteUserId(null);
      setSuccessMsg(`Deleted user @${user.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleRestartSandbox = async (user: AdminUserRecord) => {
    setRestartingUserId(user.id);
    setConfirmDeleteUserId(null);
    setError(null);
    setSuccessMsg(null);
    try {
      await onRestartSandbox(user.id);
      setSuccessMsg(`Restarted sandbox container for @${user.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restart sandbox');
    } finally {
      setRestartingUserId(null);
    }
  };

  const handleCopyCode = async () => {
    if (!createdInvite) return;
    const ok = await copyTextToClipboard(createdInvite.code);
    if (ok) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyLink = async () => {
    if (!createdInvite) return;
    const ok = await copyTextToClipboard(buildInviteLink(createdInvite));
    if (ok) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleCopyHint = async () => {
    const hint = data?.docker.setupHint || DEFAULT_SETUP_HINT;
    const ok = await copyTextToClipboard(hint);
    if (ok) {
      setCopiedHint(true);
      window.setTimeout(() => setCopiedHint(false), 2000);
    }
  };

  const users = data?.users ?? [];
  const invites = data?.invites ?? [];
  const docker = data?.docker ?? null;
  const setupHint = docker?.setupHint || DEFAULT_SETUP_HINT;

  return (
    <div
      data-testid="users-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#031b4e]/75 backdrop-blur-[2px] p-4"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="users-modal-title"
        data-testid="users-modal"
        className="w-full max-w-[680px] rounded-2xl bg-[#1b2028] border border-[#2d3540] shadow-2xl shadow-black/70 overflow-hidden flex flex-col max-h-[88vh] text-[#f1f5f9]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#031b4e]/80 border-b border-[#2d3540] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0069ff] text-white flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="users-modal-title"
                className="text-[15px] font-semibold text-[#f1f5f9] leading-tight"
              >
                Users &amp; Invites
              </h2>
              <p className="text-[11.5px] text-[#94a3b8] truncate mt-0.5">
                {users.length} {users.length === 1 ? 'user' : 'users'} • {invites.length} pending{' '}
                {invites.length === 1 ? 'invite' : 'invites'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              aria-label="Refresh users and invites"
              title="Refresh"
              data-testid="refresh-users-modal-btn"
              className="p-1.5 rounded-md text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-[#60a5fa]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close users modal"
              data-testid="close-users-modal-btn"
              className="p-1.5 rounded-md text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/10 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto sidebar-scroll">
          {/* Status Alerts */}
          {error && (
            <div
              role="alert"
              data-testid="users-modal-error"
              className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              data-testid="users-modal-success"
              className="rounded-lg bg-[#15cd72]/10 border border-[#15cd72]/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-[#86efac]"
            >
              <CheckCircle2 className="w-4 h-4 text-[#15cd72] shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* 1. Docker Sandbox Status Banner */}
          {docker &&
            (docker.available ? (
              <div
                data-testid="docker-sandbox-ready-banner"
                className="rounded-xl bg-[#15cd72]/10 border border-[#15cd72]/30 px-3.5 py-2.5 flex items-center justify-between gap-3 text-[12px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-[#15cd72] shrink-0" />
                  <span className="font-semibold text-[#86efac]">Docker Sandbox Ready</span>
                  {docker.version && (
                    <span className="text-[#94a3b8] font-mono text-[11.5px]">
                      • v{docker.version}
                    </span>
                  )}
                  <span className="text-[#94a3b8] font-mono text-[11.5px] truncate">
                    • {docker.image}
                  </span>
                </div>
                <Box className="w-4 h-4 text-[#15cd72] shrink-0" />
              </div>
            ) : (
              <div
                data-testid="docker-sandbox-warning-banner"
                className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 space-y-2.5 text-[12px]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-1">
                    <div className="font-semibold text-amber-200">
                      Docker Sandbox Unavailable (Fail-Closed)
                    </div>
                    <p className="text-amber-100/85 text-[11.5px] leading-relaxed">
                      Invited members&apos; containers fail closed and cannot start shell sessions
                      until this host grants Docker socket access to the service user.
                    </p>
                    {docker.error && (
                      <p className="text-[11px] font-mono text-amber-300/80 break-words">
                        {docker.error}
                      </p>
                    )}
                  </div>
                </div>
                <div className="rounded-lg bg-[#0b1220] border border-amber-500/30 px-3 py-2 flex items-center justify-between gap-2">
                  <code
                    data-testid="docker-setup-hint-cmd"
                    className="font-mono text-[11px] text-amber-200 break-all select-all"
                  >
                    {setupHint}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyHint()}
                    data-testid="copy-docker-hint-btn"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                  >
                    {copiedHint ? (
                      <>
                        <Check className="w-3 h-3 text-[#15cd72]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-[#94a3b8]" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}

          {/* 2. Invite a Friend Section */}
          <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#60a5fa]" />
                <h3 className="text-[13px] font-semibold text-[#f1f5f9]">Invite a Friend</h3>
              </div>
              <span className="text-[11px] text-[#64748b]">Single-use Passkey registration</span>
            </div>

            <form onSubmit={handleCreateInvite} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="invite-username-input"
                    className="block text-[11px] font-medium text-[#94a3b8]"
                  >
                    Username
                  </label>
                  <input
                    id="invite-username-input"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.toLowerCase())}
                    placeholder="e.g. alex"
                    maxLength={32}
                    disabled={creatingInvite}
                    data-testid="invite-username-input"
                    className={`w-full px-3 py-2 rounded-lg bg-[#1b2028] border text-[13px] font-mono text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none disabled:opacity-60 ${
                      usernameInvalid
                        ? 'border-red-500/60 focus:border-red-400'
                        : 'border-[#2d3540] focus:border-[#0069ff]'
                    }`}
                  />
                  <p
                    className={`text-[10.5px] ${
                      usernameInvalid ? 'text-red-300' : 'text-[#64748b]'
                    }`}
                  >
                    2–32 chars: lowercase letters, numbers, - or _
                  </p>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="invite-displayname-input"
                    className="block text-[11px] font-medium text-[#94a3b8]"
                  >
                    Display Name
                  </label>
                  <input
                    id="invite-displayname-input"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Alex Chen"
                    maxLength={64}
                    disabled={creatingInvite}
                    data-testid="invite-displayname-input"
                    className="w-full px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[13px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                  />
                  <p className="text-[10.5px] text-[#64748b]">Optional friendly name</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="space-y-1 sm:col-span-1">
                  <label
                    htmlFor="invite-role-select"
                    className="block text-[11px] font-medium text-[#94a3b8]"
                  >
                    Role
                  </label>
                  <select
                    id="invite-role-select"
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'admin' | 'member')}
                    disabled={creatingInvite}
                    data-testid="invite-role-select"
                    className="w-full px-2.5 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                  >
                    <option value="member">Member — Docker Sandbox</option>
                    <option value="admin">Admin — Full Host</option>
                  </select>
                </div>

                <div className="space-y-1 sm:col-span-1">
                  <label
                    htmlFor="invite-expiry-select"
                    className="block text-[11px] font-medium text-[#94a3b8]"
                  >
                    Expires In
                  </label>
                  <select
                    id="invite-expiry-select"
                    value={expiresInHours}
                    onChange={(e) => setExpiresInHours(Number(e.target.value))}
                    disabled={creatingInvite}
                    data-testid="invite-expiry-select"
                    className="w-full px-2.5 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                  >
                    <option value={24}>24 hours</option>
                    <option value={168}>7 days</option>
                    <option value={1}>1 hour</option>
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={
                    creatingInvite || registeringUserPasskey || !USERNAME_RE.test(normalizedUsername)
                  }
                  data-testid="create-user-invite-btn"
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[12.5px] font-semibold shadow-sm transition-colors"
                >
                  {creatingInvite ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Generating...
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-3.5 h-3.5" />
                      Generate Invite
                    </>
                  )}
                </button>
              </div>

              {onRegisterNewUserPasskey && (
                <div className="pt-2.5 border-t border-[#1e293b] flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-[11px] text-[#94a3b8]">
                    Setting up someone on this device right now?
                  </span>
                  <button
                    type="button"
                    disabled={
                      registeringUserPasskey ||
                      creatingInvite ||
                      !isSecureOrigin ||
                      !USERNAME_RE.test(normalizedUsername)
                    }
                    onClick={() => void handleRegisterNewUserPasskey()}
                    data-testid="register-user-passkey-btn"
                    title={
                      !isSecureOrigin
                        ? 'Passkey registration requires HTTPS or localhost'
                        : 'Register a passkey on this device and create this user immediately'
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#031b4e] hover:bg-[#0a255e] border border-[#0069ff]/50 disabled:opacity-50 disabled:cursor-not-allowed text-[#e2e8f0] hover:text-white text-[12px] font-semibold transition-colors"
                  >
                    {registeringUserPasskey ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Registering Passkey...
                      </>
                    ) : (
                      <>
                        <KeyRound className="w-3.5 h-3.5 text-[#60a5fa]" />
                        Register Passkey for New Sandboxed User (This Device)
                      </>
                    )}
                  </button>
                </div>
              )}
            </form>

            {/* Generated Invite Card */}
            {createdInvite && (
              <div
                data-testid="created-user-invite-card"
                className="rounded-xl bg-[#15cd72]/10 border border-[#15cd72]/35 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-[12px]">
                    <CheckCircle2 className="w-4 h-4 text-[#15cd72] shrink-0" />
                    <span className="font-semibold text-[#86efac]">
                      Invite ready for @{createdInvite.invite.username}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                        createdInvite.invite.role === 'admin'
                          ? 'bg-[#0069ff]/20 text-[#60a5fa] border-[#0069ff]/40'
                          : 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                      }`}
                    >
                      {createdInvite.invite.role === 'admin' ? 'Admin' : 'Member'}
                    </span>
                  </div>
                  <span className="text-[11px] text-[#94a3b8]">
                    Expires {formatTimestamp(createdInvite.invite.expiresAt)}
                  </span>
                </div>

                {/* Code Row */}
                <div className="rounded-lg bg-[#0b1220] border border-[#15cd72]/30 px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                      Invite Code
                    </div>
                    <code
                      data-testid="created-invite-code"
                      className="font-mono text-[14px] font-semibold tracking-wider text-[#4ade80] select-all break-all"
                    >
                      {createdInvite.code}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode()}
                    data-testid="copy-invite-code-btn"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#15cd72]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[#94a3b8]" />
                        Copy Code
                      </>
                    )}
                  </button>
                </div>

                {/* Shareable Link Row */}
                <div className="rounded-lg bg-[#0b1220] border border-[#15cd72]/30 px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                      Shareable Invite Link
                    </div>
                    <code
                      data-testid="created-invite-link"
                      className="block font-mono text-[11.5px] text-[#93c5fd] truncate select-all"
                      title={buildInviteLink(createdInvite)}
                    >
                      {buildInviteLink(createdInvite)}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyLink()}
                    data-testid="copy-invite-link-btn"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shrink-0 transition-colors"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        Link Copied
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5" />
                        Copy Invite Link
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 3. Pending Friend Invites List */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                Pending Friend Invites
              </h3>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] text-[#cbd5e1]">
                {invites.length}
              </span>
            </div>

            {loading && !data ? (
              <div className="py-4 flex items-center justify-center gap-2 text-[12px] text-[#94a3b8]">
                <Loader2 className="w-4 h-4 animate-spin text-[#0069ff]" />
                Loading invites...
              </div>
            ) : invites.length === 0 ? (
              <div className="rounded-xl bg-[#0f172a] border border-[#2d3540] px-4 py-3 text-[12px] text-[#64748b] text-center">
                No pending friend invites.
              </div>
            ) : (
              <ul data-testid="pending-invites-list" className="space-y-2">
                {invites.map((inv) => {
                  const isRevoking = revokingId === inv.id;
                  const countdown = formatExpiryCountdown(inv.expiresAt);
                  return (
                    <li
                      key={inv.id}
                      data-testid={`pending-invite-${inv.id}`}
                      className="rounded-xl bg-[#0f172a] border border-[#2d3540] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[13px] font-semibold text-[#f1f5f9]">
                            @{inv.username}
                          </span>
                          {inv.displayName && inv.displayName !== inv.username && (
                            <span className="text-[12px] text-[#94a3b8] truncate">
                              ({inv.displayName})
                            </span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                              inv.role === 'admin'
                                ? 'bg-[#0069ff]/15 text-[#60a5fa] border-[#0069ff]/35'
                                : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                            }`}
                          >
                            {inv.role === 'admin' ? 'Admin' : 'Member'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#94a3b8] mt-1 flex items-center gap-1.5 flex-wrap">
                          <Clock className="w-3 h-3 text-[#64748b]" />
                          <span>
                            Expires {countdown ? `${countdown} • ` : ''}
                            {formatTimestamp(inv.expiresAt)}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isRevoking}
                        onClick={() => void handleRevokeInvite(inv)}
                        data-testid={`revoke-invite-${inv.id}`}
                        title={`Revoke invite for @${inv.username}`}
                        aria-label={`Revoke invite for ${inv.username}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-transparent text-[11.5px] font-medium text-[#94a3b8] hover:text-red-300 hover:bg-red-500/15 hover:border-red-500/30 disabled:opacity-40 transition-colors shrink-0"
                      >
                        {isRevoking ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>Revoke</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* 4. Users List */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                Accounts
              </h3>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] text-[#cbd5e1]">
                {users.length}
              </span>
            </div>

            {loading && !data ? (
              <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
                <Loader2 className="w-4 h-4 animate-spin text-[#0069ff]" />
                Loading accounts...
              </div>
            ) : users.length === 0 ? (
              <div className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 text-center text-[12.5px] text-[#94a3b8]">
                No user accounts found.
              </div>
            ) : (
              <ul data-testid="admin-users-list" className="space-y-2.5">
                {users.map((user) => {
                  const isSelf = user.id === currentUserId;
                  const isToggling = togglingUserId === user.id;
                  const isRestarting = restartingUserId === user.id;
                  const isDeleting = deletingUserId === user.id;
                  const isConfirmingDelete = confirmDeleteUserId === user.id;
                  const containerMeta =
                    user.role === 'member'
                      ? getContainerStatusMeta(user.containerStatus)
                      : null;

                  return (
                    <li
                      key={user.id}
                      data-testid={`admin-user-row-${user.username}`}
                      className={`rounded-xl bg-[#0f172a] border px-3.5 py-3 space-y-2.5 transition-colors ${
                        user.disabled ? 'border-red-500/30 opacity-85' : 'border-[#2d3540]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-lg flex items-center justify-center text-[12px] font-bold shrink-0 border ${
                              user.role === 'admin'
                                ? 'bg-[#0069ff]/20 border-[#0069ff]/40 text-[#93c5fd]'
                                : 'bg-purple-500/20 border-purple-500/40 text-purple-200'
                            }`}
                          >
                            {getInitials(user.displayName, user.username)}
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[13.5px] font-semibold text-[#f1f5f9] truncate">
                                {user.displayName || user.username}
                              </span>
                              <span className="font-mono text-[11.5px] text-[#94a3b8]">
                                @{user.username}
                              </span>

                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                                  user.role === 'admin'
                                    ? 'bg-[#0069ff]/15 text-[#60a5fa] border-[#0069ff]/35'
                                    : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                                }`}
                              >
                                {user.role === 'admin' && <Shield className="w-2.5 h-2.5" />}
                                {user.role === 'admin' ? 'Admin' : 'Member'}
                              </span>

                              {isSelf && (
                                <span
                                  data-testid="admin-user-you-badge"
                                  className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/35"
                                >
                                  You
                                </span>
                              )}

                              {user.disabled && (
                                <span
                                  data-testid={`admin-user-disabled-${user.username}`}
                                  className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/15 text-red-300 border border-red-500/35"
                                >
                                  Disabled
                                </span>
                              )}
                            </div>

                            <div className="mt-1.5 flex items-center gap-3 flex-wrap text-[11px] text-[#94a3b8]">
                              <span className="inline-flex items-center gap-1">
                                <KeyRound className="w-3 h-3 text-[#64748b]" />
                                {user.passkeyCount}{' '}
                                {user.passkeyCount === 1 ? 'passkey' : 'passkeys'}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Terminal className="w-3 h-3 text-[#64748b]" />
                                {user.sessionCount}{' '}
                                {user.sessionCount === 1 ? 'session' : 'sessions'}
                              </span>
                              {containerMeta && (
                                <span
                                  data-testid={`sandbox-status-${user.username}`}
                                  className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${containerMeta.badge}`}
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${containerMeta.dot}`}
                                  />
                                  Sandbox: {containerMeta.label}
                                </span>
                              )}
                              <span className="text-[#64748b]">
                                Last login:{' '}
                                {user.lastLoginAt ? formatTimestamp(user.lastLoginAt) : 'Never'}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Extra Admin Passkeys: 1-click split to Sandboxed User */}
                      {user.role === 'admin' &&
                        onAssignPasskey &&
                        Array.isArray(user.passkeys) &&
                        user.passkeys.length > 1 && (
                          <div
                            data-testid={`admin-user-passkeys-${user.username}`}
                            className="pt-2 border-t border-[#1e293b] space-y-1.5"
                          >
                            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748b]">
                              Passkeys on @{user.username}
                            </div>
                            <ul className="space-y-1.5">
                              {user.passkeys.map((pk) => {
                                const isCurrentPk = pk.id === currentPasskeyId;
                                const isSplitting = splittingPasskeyId === pk.id;
                                const isAssigning = assigningPasskeyId === pk.id;
                                const normalizedSplit = splitUsername.trim().toLowerCase();

                                return (
                                  <li
                                    key={pk.id}
                                    data-testid={`admin-passkey-row-${pk.id}`}
                                    className="rounded-lg bg-[#0b1220] border border-[#243041] px-2.5 py-2 space-y-2"
                                  >
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <KeyRound className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
                                        <span className="text-[12px] font-medium text-[#e2e8f0] truncate">
                                          {pk.name}
                                        </span>
                                        {isCurrentPk && (
                                          <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/35">
                                            Current
                                          </span>
                                        )}
                                      </div>

                                      {!isCurrentPk && !isSplitting && (
                                        <button
                                          type="button"
                                          disabled={isAssigning}
                                          onClick={() => startSplitPasskey(pk)}
                                          data-testid={`split-passkey-${pk.id}`}
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#0069ff]/20 border border-[#2d3540] hover:border-[#0080ff]/50 text-[11px] font-medium text-[#93c5fd] hover:text-white transition-colors shrink-0"
                                        >
                                          <ArrowRightLeft className="w-3 h-3" />
                                          Move to Sandboxed User
                                        </button>
                                      )}
                                    </div>

                                    {isSplitting && (
                                      <div
                                        data-testid={`split-passkey-form-${pk.id}`}
                                        className="flex items-center gap-2 flex-wrap pt-1 border-t border-[#1e293b]"
                                      >
                                        <input
                                          type="text"
                                          value={splitUsername}
                                          onChange={(e) =>
                                            setSplitUsername(e.target.value.toLowerCase())
                                          }
                                          placeholder="username"
                                          maxLength={32}
                                          disabled={isAssigning}
                                          data-testid={`split-passkey-username-${pk.id}`}
                                          className="w-32 px-2 py-1 rounded bg-[#1b2028] border border-[#2d3540] font-mono text-[11.5px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff]"
                                        />
                                        <input
                                          type="text"
                                          value={splitDisplayName}
                                          onChange={(e) => setSplitDisplayName(e.target.value)}
                                          placeholder="Display name"
                                          maxLength={64}
                                          disabled={isAssigning}
                                          data-testid={`split-passkey-displayname-${pk.id}`}
                                          className="flex-1 min-w-[110px] px-2 py-1 rounded bg-[#1b2028] border border-[#2d3540] text-[11.5px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff]"
                                        />
                                        <button
                                          type="button"
                                          disabled={
                                            isAssigning || !USERNAME_RE.test(normalizedSplit)
                                          }
                                          onClick={() => void handleConfirmSplitPasskey(pk)}
                                          data-testid={`confirm-split-passkey-${pk.id}`}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0069ff] hover:bg-[#0080ff] disabled:opacity-50 text-white text-[11px] font-semibold transition-colors"
                                        >
                                          {isAssigning ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                          ) : (
                                            <Box className="w-3 h-3" />
                                          )}
                                          Create Sandbox
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isAssigning}
                                          onClick={() => setSplittingPasskeyId(null)}
                                          className="px-2 py-1 rounded bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] text-[#94a3b8] hover:text-white transition-colors"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        )}

                      {/* Inline Action Strip */}
                      {(user.role === 'member' || !isSelf) && (
                        <div className="pt-2 border-t border-[#1e293b] flex items-center justify-end gap-2 flex-wrap">
                          {user.role === 'member' && (
                            <button
                              type="button"
                              disabled={isRestarting || isDeleting || user.disabled}
                              onClick={() => void handleRestartSandbox(user)}
                              data-testid={`restart-sandbox-${user.username}`}
                              title="Restart user's Docker sandbox container"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#cbd5e1] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                            >
                              <RotateCw
                                className={`w-3.5 h-3.5 text-[#60a5fa] ${
                                  isRestarting ? 'animate-spin' : ''
                                }`}
                              />
                              <span>{isRestarting ? 'Restarting...' : 'Restart Sandbox'}</span>
                            </button>
                          )}

                          {!isSelf && (
                            <>
                              <button
                                type="button"
                                disabled={isToggling || isDeleting}
                                onClick={() => void handleToggleDisable(user)}
                                data-testid={`toggle-disable-${user.username}`}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11.5px] font-medium disabled:opacity-40 transition-colors ${
                                  user.disabled
                                    ? 'bg-[#15cd72]/15 hover:bg-[#15cd72]/25 border-[#15cd72]/35 text-[#86efac]'
                                    : 'bg-[#1b2028] hover:bg-amber-500/15 border-[#2d3540] hover:border-amber-500/35 text-[#cbd5e1] hover:text-amber-200'
                                }`}
                              >
                                {isToggling ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : user.disabled ? (
                                  <UserCheck className="w-3.5 h-3.5" />
                                ) : (
                                  <Ban className="w-3.5 h-3.5" />
                                )}
                                <span>{user.disabled ? 'Enable' : 'Disable'}</span>
                              </button>

                              {isConfirmingDelete ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => void handleDeleteUser(user)}
                                    data-testid={`confirm-delete-user-${user.username}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-500 text-white text-[11.5px] font-semibold disabled:opacity-50 transition-colors"
                                  >
                                    {isDeleting ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>Confirm Delete</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmDeleteUserId(null)}
                                    className="px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] text-[#94a3b8] hover:text-white transition-colors"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => setConfirmDeleteUserId(user.id)}
                                  data-testid={`delete-user-${user.username}`}
                                  title={`Delete user @${user.username}`}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1b2028] hover:bg-red-500/15 border border-[#2d3540] hover:border-red-500/35 text-[11.5px] font-medium text-[#94a3b8] hover:text-red-300 disabled:opacity-40 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Delete</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
