import React, { useCallback, useEffect, useRef, useState } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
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
  ShieldCheck,
  ArrowRightLeft,
  Smartphone,
  Laptop,
  Cloud,
  Plus,
  Ticket,
} from 'lucide-react';
import { api } from '../api';
import type {
  AdminInviteRecord,
  AdminUserPasskeySummary,
  AdminUserRecord,
  AdminUsersResponse,
  AuthStatus,
  CreatedUserInvite,
  InviteCodeResponse,
  PasskeyInfo,
} from '../types';
import { copyTextToClipboard, formatExpiryTime, formatTimestamp } from '../utils/format';
import { formatPasskeyError } from '../utils/passkey';

export interface AccessModalProps {
  open: boolean;
  authStatus: AuthStatus;
  isAdmin: boolean;
  onClose: () => void;
  onAuthChanged: () => Promise<void> | void;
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
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return 'Expired';
  const totalMinutes = Math.ceil(ms / 60000);
  if (totalMinutes < 60) return `in ${totalMinutes}m`;
  const totalHours = Math.round(totalMinutes / 60);
  if (totalHours < 48) return `in ${totalHours}h`;
  const days = Math.round(totalHours / 24);
  return `in ${days}d`;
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

export const AccessModal: React.FC<AccessModalProps> = ({
  open,
  authStatus,
  isAdmin,
  onClose,
  onAuthChanged,
}) => {
  const currentUser = authStatus.currentUser ?? null;
  const currentUserId = currentUser?.id ?? null;
  const currentPasskeyId = authStatus.currentPasskeyId;
  const isSecureOrigin = authStatus.isSecureOrigin;

  // Data state
  const [adminData, setAdminData] = useState<AdminUsersResponse | null>(null);
  const [ownPasskeys, setOwnPasskeys] = useState<PasskeyInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Register passkey (this device) state
  const [registerTarget, setRegisterTarget] = useState<'sandbox' | 'self'>(
    isAdmin ? 'sandbox' : 'self'
  );
  const [regUsername, setRegUsername] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regPasskeyName, setRegPasskeyName] = useState('');
  const [registering, setRegistering] = useState(false);

  // Invite creation state (Friend invite vs Device invite)
  const [inviteMode, setInviteMode] = useState<'friend' | 'device'>(
    isAdmin ? 'friend' : 'device'
  );
  const [inviteUsername, setInviteUsername] = useState('');
  const [inviteDisplayName, setInviteDisplayName] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const [inviteExpiresHours, setInviteExpiresHours] = useState<number>(24);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdUserInvite, setCreatedUserInvite] = useState<CreatedUserInvite | null>(null);
  const [createdDeviceInvite, setCreatedDeviceInvite] = useState<InviteCodeResponse | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Per-row action state
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [restartingUserId, setRestartingUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [splittingPasskeyId, setSplittingPasskeyId] = useState<string | null>(null);
  const [splitUsername, setSplitUsername] = useState('');
  const [splitDisplayName, setSplitDisplayName] = useState('');
  const [assigningPasskeyId, setAssigningPasskeyId] = useState<string | null>(null);
  const [confirmRevokePasskeyId, setConfirmRevokePasskeyId] = useState<string | null>(null);
  const [revokingPasskeyId, setRevokingPasskeyId] = useState<string | null>(null);

  const loadReqIdRef = useRef(0);

  const loadData = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      if (isAdmin) {
        const [usersRes, myPks] = await Promise.all([
          api.getAdminUsers(),
          api.getPasskeys().catch(() => [] as PasskeyInfo[]),
        ]);
        if (loadReqIdRef.current !== reqId) return;
        setAdminData(usersRes);
        setOwnPasskeys(myPks);
      } else {
        const myPks = await api.getPasskeys();
        if (loadReqIdRef.current !== reqId) return;
        setOwnPasskeys(myPks);
      }
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      setError(
        err instanceof Error
          ? err.message
          : isAdmin
            ? 'Failed to load users and passkeys'
            : 'Failed to load passkeys'
      );
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [isAdmin]);

  useEffect(() => {
    if (open) {
      setError(null);
      setSuccessMsg(null);
      setRegisterTarget(isAdmin ? 'sandbox' : 'self');
      setRegUsername('');
      setRegDisplayName('');
      setRegPasskeyName('');
      setInviteMode(isAdmin ? 'friend' : 'device');
      setInviteUsername('');
      setInviteDisplayName('');
      setInviteRole('member');
      setInviteExpiresHours(24);
      setCreatedUserInvite(null);
      setCreatedDeviceInvite(null);
      setCopiedKey(null);
      setConfirmDeleteUserId(null);
      setSplittingPasskeyId(null);
      setSplitUsername('');
      setSplitDisplayName('');
      setConfirmRevokePasskeyId(null);
      void loadData();
    }
  }, [open, isAdmin, loadData]);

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

  const ownPasskeyMap = new Map<string, PasskeyInfo>();
  for (const pk of ownPasskeys) {
    ownPasskeyMap.set(pk.id, pk);
  }

  const users = adminData?.users ?? [];
  const invites = adminData?.invites ?? [];
  const docker = adminData?.docker ?? null;
  const setupHint = docker?.setupHint || DEFAULT_SETUP_HINT;
  const totalPasskeys = isAdmin
    ? users.reduce((sum, u) => sum + (u.passkeys?.length ?? u.passkeyCount ?? 0), 0)
    : ownPasskeys.length;

  const normalizedRegUsername = regUsername.trim().toLowerCase();
  const regUsernameInvalid =
    normalizedRegUsername.length > 0 && !USERNAME_RE.test(normalizedRegUsername);

  const normalizedInviteUsername = inviteUsername.trim().toLowerCase();
  const inviteUsernameInvalid =
    normalizedInviteUsername.length > 0 && !USERNAME_RE.test(normalizedInviteUsername);

  const buildInviteUrl = (code: string, explicitUrl?: string): string => {
    if (explicitUrl) return explicitUrl;
    if (typeof window === 'undefined') return `/invite/${encodeURIComponent(code)}`;
    return `${window.location.origin}/invite/${encodeURIComponent(code)}`;
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  };

  // Register passkey on this device (New Sandboxed OS User OR Self)
  const handleRegisterPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const creatingSandboxUser = isAdmin && registerTarget === 'sandbox';

    if (creatingSandboxUser) {
      if (!USERNAME_RE.test(normalizedRegUsername)) {
        setError(
          'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
        );
        return;
      }
      const resolvedDisplay = regDisplayName.trim() || normalizedRegUsername;
      const resolvedName = regPasskeyName.trim() || `${resolvedDisplay} Passkey`;
      setRegistering(true);
      try {
        const { options, challengeId } = await api.getRegisterOptions({
          name: resolvedName,
          newUser: {
            username: normalizedRegUsername,
            displayName: resolvedDisplay,
            role: 'member',
          },
        });
        const response = await startRegistration({ optionsJSON: options });
        const verified = await api.verifyRegistration({
          response,
          challengeId,
          name: resolvedName,
        });
        const createdName = verified.user?.username || normalizedRegUsername;
        setRegUsername('');
        setRegDisplayName('');
        setRegPasskeyName('');
        setSuccessMsg(
          `Created sandboxed user @${createdName}! Sign out and sign in with that passkey to open their isolated container.`
        );
        await loadData();
        await onAuthChanged();
      } catch (err) {
        setError(formatPasskeyError(err, 'Failed to register passkey for sandboxed user.'));
      } finally {
        setRegistering(false);
      }
      return;
    }

    const resolvedName = regPasskeyName.trim() || `Device ${ownPasskeys.length + 1}`;
    setRegistering(true);
    try {
      const { options, challengeId } = await api.getRegisterOptions({ name: resolvedName });
      const response = await startRegistration({ optionsJSON: options });
      await api.verifyRegistration({ response, challengeId, name: resolvedName });
      setRegPasskeyName('');
      setSuccessMsg(`Passkey "${resolvedName}" added to your account.`);
      await loadData();
      await onAuthChanged();
    } catch (err) {
      setError(formatPasskeyError(err, 'Failed to register new passkey.'));
    } finally {
      setRegistering(false);
    }
  };

  // Invite creation (Friend Invite OR Device Invite)
  const handleCreateFriendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!USERNAME_RE.test(normalizedInviteUsername)) {
      setError(
        'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
      );
      return;
    }
    setCreatingInvite(true);
    setError(null);
    setSuccessMsg(null);
    setCreatedDeviceInvite(null);
    try {
      const created = await api.createUserInvite({
        username: normalizedInviteUsername,
        displayName: inviteDisplayName.trim() || normalizedInviteUsername,
        role: inviteRole,
        expiresInHours: inviteExpiresHours,
      });
      setCreatedUserInvite(created);
      setInviteUsername('');
      setInviteDisplayName('');
      setInviteRole('member');
      setSuccessMsg(`Invite created for @${created.invite.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCreateDeviceInvite = async () => {
    setCreatingInvite(true);
    setError(null);
    setSuccessMsg(null);
    setCreatedUserInvite(null);
    try {
      const res = await api.createInvite();
      setCreatedDeviceInvite(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate device invite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (inv: AdminInviteRecord) => {
    setRevokingInviteId(inv.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.revokeUserInvite(inv.id);
      if (createdUserInvite?.invite.id === inv.id) {
        setCreatedUserInvite(null);
      }
      setSuccessMsg(`Revoked invite for @${inv.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite');
    } finally {
      setRevokingInviteId(null);
    }
  };

  // User actions (Admin)
  const handleToggleDisable = async (user: AdminUserRecord) => {
    setTogglingUserId(user.id);
    setConfirmDeleteUserId(null);
    setError(null);
    setSuccessMsg(null);
    try {
      const nextDisabled = !user.disabled;
      await api.updateAdminUser(user.id, { disabled: nextDisabled });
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

  const handleRestartSandbox = async (user: AdminUserRecord) => {
    setRestartingUserId(user.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.restartUserSandbox(user.id);
      setSuccessMsg(`Restarted sandbox container for @${user.username}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restart sandbox');
    } finally {
      setRestartingUserId(null);
    }
  };

  const handleDeleteUser = async (user: AdminUserRecord) => {
    setDeletingUserId(user.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.deleteAdminUser(user.id);
      setConfirmDeleteUserId(null);
      setSuccessMsg(`Deleted user @${user.username} and shut down their sandbox.`);
      await loadData();
      await onAuthChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setDeletingUserId(null);
    }
  };

  // Passkey actions
  const startSplitPasskey = (pk: AdminUserPasskeySummary) => {
    setConfirmRevokePasskeyId(null);
    setSplittingPasskeyId(pk.id);
    setSplitUsername(suggestUsernameFromPasskeyName(pk.name));
    setSplitDisplayName(pk.name);
    setError(null);
    setSuccessMsg(null);
  };

  const handleConfirmSplitPasskey = async (pk: AdminUserPasskeySummary) => {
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
      await api.assignPasskeyToUser(pk.id, {
        username: normalized,
        displayName: splitDisplayName.trim() || normalized,
        role: 'member',
      });
      setSplittingPasskeyId(null);
      setSplitUsername('');
      setSplitDisplayName('');
      setSuccessMsg(`Moved passkey "${pk.name}" to new sandboxed user @${normalized}!`);
      await loadData();
      await onAuthChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to move passkey to sandboxed user');
    } finally {
      setAssigningPasskeyId(null);
    }
  };

  const handleConfirmAdminRevokePasskey = async (
    user: AdminUserRecord,
    pk: AdminUserPasskeySummary
  ) => {
    setRevokingPasskeyId(pk.id);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.deleteAdminPasskey(pk.id);
      setConfirmRevokePasskeyId(null);
      if (res.sandboxStopped) {
        setSuccessMsg(
          `Passkey "${pk.name}" revoked and @${user.username}'s sandbox container shut down.`
        );
      } else if (user.role === 'member' && res.remainingPasskeysForUser === 0) {
        setSuccessMsg(
          `Passkey "${pk.name}" revoked and @${user.username}'s active sessions ended.`
        );
      } else {
        setSuccessMsg(`Revoked passkey "${pk.name}" from @${user.username}.`);
      }
      await loadData();
      await onAuthChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke passkey');
    } finally {
      setRevokingPasskeyId(null);
    }
  };

  const handleConfirmMemberRevokePasskey = async (pk: PasskeyInfo) => {
    if (ownPasskeys.length <= 1) return;
    setRevokingPasskeyId(pk.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.deletePasskey(pk.id);
      setConfirmRevokePasskeyId(null);
      setSuccessMsg(`Removed passkey "${pk.name}".`);
      await loadData();
      await onAuthChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove passkey.');
    } finally {
      setRevokingPasskeyId(null);
    }
  };

  const deviceInviteUrl = createdDeviceInvite
    ? buildInviteUrl(createdDeviceInvite.code, createdDeviceInvite.inviteUrl)
    : '';
  const userInviteUrl = createdUserInvite
    ? buildInviteUrl(createdUserInvite.code, createdUserInvite.inviteUrl)
    : '';

  return (
    <div
      data-testid="access-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#031b4e]/75 backdrop-blur-[2px] p-4"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="access-modal-title"
        data-testid="access-modal"
        className="w-full max-w-[700px] rounded-2xl bg-[#1b2028] border border-[#2d3540] shadow-2xl shadow-black/70 overflow-hidden flex flex-col max-h-[90vh] text-[#f1f5f9]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#031b4e]/80 border-b border-[#2d3540] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0069ff] text-white flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
              {isAdmin ? <ShieldCheck className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h2
                id="access-modal-title"
                className="text-[15px] font-semibold text-[#f1f5f9] leading-tight"
              >
                {isAdmin ? 'Users & Passkeys' : 'My Passkeys'}
              </h2>
              <p className="text-[11.5px] text-[#94a3b8] truncate mt-0.5">
                {isAdmin ? (
                  <>
                    {users.length} {users.length === 1 ? 'account' : 'accounts'} • {totalPasskeys}{' '}
                    {totalPasskeys === 1 ? 'passkey' : 'passkeys'}
                    {invites.length > 0
                      ? ` • ${invites.length} pending ${invites.length === 1 ? 'invite' : 'invites'}`
                      : ''}{' '}
                    • <span className="font-mono text-[#cbd5e1]">{authStatus.rpId}</span>
                  </>
                ) : (
                  <>
                    {currentUser ? `@${currentUser.username} • Sandboxed Member • ` : ''}
                    {ownPasskeys.length} {ownPasskeys.length === 1 ? 'passkey' : 'passkeys'} •{' '}
                    <span className="font-mono text-[#cbd5e1]">{authStatus.rpId}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              title="Refresh"
              aria-label="Refresh users and passkeys"
              data-testid="refresh-access-btn"
              className="p-1.5 rounded-md text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/10 disabled:opacity-40 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              data-testid="close-access-modal-btn"
              className="p-1.5 rounded-md text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/10 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Single-Pane Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto sidebar-scroll">
          {/* Status Alerts */}
          {error && (
            <div
              role="alert"
              data-testid="access-modal-error"
              className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              data-testid="access-modal-success"
              className="rounded-lg bg-[#15cd72]/10 border border-[#15cd72]/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-[#86efac]"
            >
              <CheckCircle2 className="w-4 h-4 text-[#15cd72] shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {isAdmin ? (
            <>
              {/* Compact Docker Sandbox Status Banner */}
              {docker &&
                (docker.available ? (
                  <div
                    data-testid="docker-status-ready"
                    className="rounded-xl bg-[#15cd72]/10 border border-[#15cd72]/30 px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[12px]"
                  >
                    <div className="flex items-center gap-2 text-[#86efac] font-medium">
                      <span className="w-2 h-2 rounded-full bg-[#15cd72] shadow-[0_0_8px_rgba(21,205,114,0.8)] shrink-0" />
                      <Box className="w-3.5 h-3.5 text-[#15cd72] shrink-0" />
                      <span>Docker Sandbox Ready</span>
                      {docker.version && (
                        <span className="font-mono text-[11px] text-[#4ade80]/80">
                          v{docker.version}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#0b1220]/70 border border-[#15cd72]/25 text-[#cbd5e1]">
                      image: {docker.image}
                    </span>
                  </div>
                ) : (
                  <div
                    data-testid="docker-status-unavailable"
                    className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 space-y-2.5 text-[12px]"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="min-w-0 space-y-1">
                        <div className="font-semibold text-amber-200">
                          Docker Sandbox Unavailable (Fail-Closed)
                        </div>
                        <p className="text-amber-100/85 text-[11.5px] leading-relaxed">
                          Member containers fail closed until Docker socket access is enabled for
                          the service user.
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
                        onClick={() => void handleCopy('docker-hint', setupHint)}
                        data-testid="copy-docker-hint-btn"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                      >
                        {copiedKey === 'docker-hint' ? (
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

              {/* SECTION 1: Accounts, Sandboxes & Passkeys (All in One View) */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#60a5fa]" />
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                      Accounts, Sandboxes &amp; Passkeys
                    </h3>
                  </div>
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] text-[#cbd5e1]">
                    {users.length}
                  </span>
                </div>

                {loading && !adminData ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#0069ff]" />
                    Loading accounts and passkeys...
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
                      const userPasskeys: AdminUserPasskeySummary[] = Array.isArray(user.passkeys)
                        ? user.passkeys
                        : [];

                      return (
                        <li
                          key={user.id}
                          data-testid={`admin-user-row-${user.username}`}
                          className={`rounded-xl bg-[#0f172a] border px-3.5 py-3 space-y-2.5 transition-colors ${
                            user.disabled ? 'border-red-500/30 opacity-85' : 'border-[#2d3540]'
                          }`}
                        >
                          {/* User Info + Actions Row */}
                          <div className="flex items-start justify-between gap-3 flex-wrap">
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

                                <div className="mt-1 flex items-center gap-2.5 flex-wrap text-[11px] text-[#94a3b8]">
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

                            {/* User-level Action Buttons */}
                            {(user.role === 'member' || !isSelf) && (
                              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                                {user.role === 'member' && (
                                  <button
                                    type="button"
                                    disabled={isRestarting || isDeleting || user.disabled}
                                    onClick={() => void handleRestartSandbox(user)}
                                    data-testid={`restart-sandbox-${user.username}`}
                                    title="Restart user's Docker sandbox container"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] font-medium text-[#cbd5e1] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                                  >
                                    <RotateCw
                                      className={`w-3 h-3 text-[#60a5fa] ${
                                        isRestarting ? 'animate-spin' : ''
                                      }`}
                                    />
                                    <span>{isRestarting ? 'Restarting...' : 'Restart'}</span>
                                  </button>
                                )}

                                {!isSelf && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isToggling || isDeleting}
                                      onClick={() => void handleToggleDisable(user)}
                                      data-testid={`toggle-disable-${user.username}`}
                                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium disabled:opacity-40 transition-colors ${
                                        user.disabled
                                          ? 'bg-[#15cd72]/15 hover:bg-[#15cd72]/25 border-[#15cd72]/35 text-[#86efac]'
                                          : 'bg-[#1b2028] hover:bg-amber-500/15 border-[#2d3540] hover:border-amber-500/35 text-[#cbd5e1] hover:text-amber-200'
                                      }`}
                                    >
                                      {isToggling ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : user.disabled ? (
                                        <UserCheck className="w-3 h-3" />
                                      ) : (
                                        <Ban className="w-3 h-3" />
                                      )}
                                      <span>{user.disabled ? 'Enable' : 'Disable'}</span>
                                    </button>

                                    {isConfirmingDelete ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={isDeleting}
                                          onClick={() => void handleDeleteUser(user)}
                                          data-testid={`confirm-delete-user-${user.username}`}
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold disabled:opacity-50 transition-colors"
                                        >
                                          {isDeleting ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                          ) : (
                                            <Trash2 className="w-3 h-3" />
                                          )}
                                          <span>Confirm</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isDeleting}
                                          onClick={() => setConfirmDeleteUserId(null)}
                                          className="px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] text-[#94a3b8] hover:text-white transition-colors"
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
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-red-500/15 border border-[#2d3540] hover:border-red-500/35 text-[11px] font-medium text-[#94a3b8] hover:text-red-300 disabled:opacity-40 transition-colors"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        <span>Delete</span>
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Inline Passkeys Directly Under Each User */}
                          <div
                            data-testid={`admin-user-passkeys-${user.username}`}
                            className="pt-2 border-t border-[#1e293b] space-y-1.5"
                          >
                            {userPasskeys.length === 0 ? (
                              <div className="text-[11px] text-[#64748b] italic px-1">
                                No active passkeys
                                {user.role === 'member' ? ' (sandbox shut down)' : ''}
                              </div>
                            ) : (
                              <ul className="space-y-1.5">
                                {userPasskeys.map((pk) => {
                                  const richPk = ownPasskeyMap.get(pk.id);
                                  const isCurrentPk = pk.id === currentPasskeyId;
                                  const isSoleAdminPasskey =
                                    user.role === 'admin' && userPasskeys.length <= 1;
                                  const isLastMemberPasskey =
                                    user.role === 'member' && userPasskeys.length === 1;
                                  const isSplitting = splittingPasskeyId === pk.id;
                                  const isAssigning = assigningPasskeyId === pk.id;
                                  const isConfirmingRevoke = confirmRevokePasskeyId === pk.id;
                                  const isRevokingPk = revokingPasskeyId === pk.id;
                                  const canSplit =
                                    user.role === 'admin' &&
                                    userPasskeys.length > 1 &&
                                    !isCurrentPk;
                                  const canRevoke = !isCurrentPk && !isSoleAdminPasskey;
                                  const normalizedSplit = splitUsername.trim().toLowerCase();
                                  const isMulti = richPk?.deviceType === 'multiDevice';

                                  return (
                                    <li
                                      key={pk.id}
                                      data-testid={`admin-passkey-row-${pk.id}`}
                                      className="rounded-lg bg-[#0b1220] border border-[#243041] px-2.5 py-2 space-y-2"
                                    >
                                      <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <div className="flex items-center gap-2 min-w-0">
                                          {richPk ? (
                                            isMulti ? (
                                              <Smartphone className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
                                            ) : (
                                              <Laptop className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
                                            )
                                          ) : (
                                            <KeyRound className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
                                          )}
                                          <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="text-[12px] font-medium text-[#e2e8f0] truncate">
                                                {pk.name}
                                              </span>
                                              {isCurrentPk && (
                                                <span
                                                  data-testid="current-passkey-badge"
                                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/35"
                                                >
                                                  <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                                                  Active
                                                </span>
                                              )}
                                              {richPk?.backedUp && (
                                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9.5px] font-medium bg-[#0069ff]/15 text-[#60a5fa] border border-[#0069ff]/30">
                                                  <Cloud className="w-2.5 h-2.5" />
                                                  Synced
                                                </span>
                                              )}
                                            </div>
                                            <div className="text-[10.5px] text-[#64748b] flex items-center gap-1.5 flex-wrap">
                                              <span>Added {formatTimestamp(pk.createdAt)}</span>
                                              <span>•</span>
                                              <span>
                                                Used:{' '}
                                                {pk.lastUsedAt
                                                  ? formatTimestamp(pk.lastUsedAt)
                                                  : 'Never'}
                                              </span>
                                            </div>
                                          </div>
                                        </div>

                                        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                                          {canSplit && !isSplitting && !isConfirmingRevoke && (
                                            <button
                                              type="button"
                                              disabled={isAssigning || isRevokingPk}
                                              onClick={() => startSplitPasskey(pk)}
                                              data-testid={`split-passkey-${pk.id}`}
                                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#0069ff]/20 border border-[#2d3540] hover:border-[#0080ff]/50 text-[11px] font-medium text-[#93c5fd] hover:text-white disabled:opacity-40 transition-colors shrink-0"
                                            >
                                              <ArrowRightLeft className="w-3 h-3" />
                                              Move to Sandboxed User
                                            </button>
                                          )}

                                          {!isSplitting &&
                                            (isConfirmingRevoke ? (
                                              <div className="inline-flex items-center gap-1.5">
                                                <button
                                                  type="button"
                                                  disabled={isRevokingPk}
                                                  onClick={() =>
                                                    void handleConfirmAdminRevokePasskey(user, pk)
                                                  }
                                                  data-testid={`confirm-revoke-passkey-${pk.id}`}
                                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold disabled:opacity-50 transition-colors"
                                                >
                                                  {isRevokingPk ? (
                                                    <Loader2 className="w-3 h-3 animate-spin" />
                                                  ) : (
                                                    <Trash2 className="w-3 h-3" />
                                                  )}
                                                  <span>
                                                    {isLastMemberPasskey
                                                      ? 'Revoke & Shut Down Sandbox'
                                                      : 'Confirm Revoke'}
                                                  </span>
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={isRevokingPk}
                                                  onClick={() => setConfirmRevokePasskeyId(null)}
                                                  className="px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] text-[#94a3b8] hover:text-white transition-colors"
                                                >
                                                  Cancel
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={
                                                  !canRevoke || isRevokingPk || isAssigning
                                                }
                                                onClick={() => {
                                                  setSplittingPasskeyId(null);
                                                  setConfirmRevokePasskeyId(pk.id);
                                                }}
                                                data-testid={`revoke-passkey-${pk.id}`}
                                                title={
                                                  isCurrentPk
                                                    ? 'Cannot revoke the active passkey currently signed in'
                                                    : isSoleAdminPasskey
                                                      ? 'Cannot revoke the last admin passkey'
                                                      : isLastMemberPasskey
                                                        ? `Revoke passkey "${pk.name}" and shut down @${user.username}'s sandbox container`
                                                        : `Revoke passkey "${pk.name}"`
                                                }
                                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1b2028] hover:bg-red-500/15 border border-[#2d3540] hover:border-red-500/35 text-[11px] font-medium text-[#94a3b8] hover:text-red-300 disabled:opacity-35 disabled:cursor-not-allowed transition-colors shrink-0"
                                              >
                                                <Trash2 className="w-3 h-3" />
                                                <span>Revoke</span>
                                              </button>
                                            ))}
                                        </div>
                                      </div>

                                      {isSplitting && (
                                        <div
                                          data-testid={`split-passkey-form-${pk.id}`}
                                          className="flex items-center gap-2 flex-wrap pt-1.5 border-t border-[#1e293b]"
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
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* SECTION 2A: Register Passkey (This Device) */}
              <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#60a5fa]" />
                    <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                      Register Passkey (This Device)
                    </h3>
                  </div>

                  <div
                    data-testid="passkey-target-toggle"
                    className="inline-flex items-center p-0.5 rounded-lg bg-[#1b2028] border border-[#2d3540]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setRegisterTarget('sandbox');
                        setError(null);
                      }}
                      data-testid="passkey-mode-sandbox"
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        registerTarget === 'sandbox'
                          ? 'bg-[#0069ff] text-white shadow-sm'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <Box className="w-3 h-3" />
                      New Sandboxed OS User
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRegisterTarget('self');
                        setError(null);
                      }}
                      data-testid="passkey-mode-self"
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        registerTarget === 'self'
                          ? 'bg-[#0069ff] text-white shadow-sm'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <Shield className="w-3 h-3" />
                      My Admin Account
                    </button>
                  </div>
                </div>

                {registerTarget === 'sandbox' ? (
                  <form onSubmit={handleRegisterPasskey} className="space-y-2.5">
                    <p className="text-[11.5px] text-[#94a3b8]">
                      Create a new Docker-sandboxed member account using a passkey on this device.
                      You stay signed in as Admin.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <input
                          type="text"
                          value={regUsername}
                          onChange={(e) => setRegUsername(e.target.value.toLowerCase())}
                          placeholder="Username (required, e.g. alex)"
                          maxLength={32}
                          disabled={registering}
                          data-testid="sandbox-passkey-username-input"
                          className={`w-full px-3 py-2 rounded-lg bg-[#1b2028] border text-[12.5px] font-mono text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none disabled:opacity-60 ${
                            regUsernameInvalid
                              ? 'border-red-500/60 focus:border-red-400'
                              : 'border-[#2d3540] focus:border-[#0069ff]'
                          }`}
                        />
                        {regUsernameInvalid && (
                          <p className="text-[10px] text-red-300 mt-0.5">
                            2–32 chars: a-z, 0-9, - or _
                          </p>
                        )}
                      </div>
                      <input
                        type="text"
                        value={regDisplayName}
                        onChange={(e) => setRegDisplayName(e.target.value)}
                        placeholder="Display name (optional)"
                        maxLength={64}
                        disabled={registering}
                        data-testid="sandbox-passkey-displayname-input"
                        className="w-full px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={regPasskeyName}
                        onChange={(e) => setRegPasskeyName(e.target.value)}
                        placeholder="Device label (optional, e.g. MacBook Touch ID)"
                        maxLength={64}
                        disabled={registering}
                        data-testid="add-passkey-name-input"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      />
                      <button
                        type="submit"
                        disabled={
                          registering ||
                          !isSecureOrigin ||
                          !USERNAME_RE.test(normalizedRegUsername)
                        }
                        data-testid="add-passkey-btn"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[12px] font-semibold shadow-sm transition-colors shrink-0"
                      >
                        {registering ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Creating...
                          </>
                        ) : (
                          <>
                            <UserPlus className="w-3.5 h-3.5" />
                            Create Sandboxed User
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleRegisterPasskey} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={regPasskeyName}
                      onChange={(e) => setRegPasskeyName(e.target.value)}
                      placeholder="Passkey name (e.g. Backup Key)"
                      maxLength={64}
                      disabled={registering}
                      data-testid="add-passkey-name-input"
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                    />
                    <button
                      type="submit"
                      disabled={registering || !isSecureOrigin}
                      data-testid="add-passkey-btn"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 text-white text-[12px] font-semibold shadow-sm transition-colors shrink-0"
                    >
                      {registering ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Adding...
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          Add Passkey
                        </>
                      )}
                    </button>
                  </form>
                )}
              </section>

              {/* SECTION 2B: Create Invite Link & Code (Friend Invite vs Own Device) */}
              <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Ticket className="w-4 h-4 text-[#60a5fa]" />
                    <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                      Create Invite Link &amp; Code
                    </h3>
                  </div>

                  <div
                    data-testid="invite-mode-toggle"
                    className="inline-flex items-center p-0.5 rounded-lg bg-[#1b2028] border border-[#2d3540]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setInviteMode('friend');
                        setError(null);
                      }}
                      data-testid="invite-mode-friend"
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        inviteMode === 'friend'
                          ? 'bg-[#0069ff] text-white shadow-sm'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <UserPlus className="w-3 h-3" />
                      Invite a Friend (New User)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInviteMode('device');
                        setError(null);
                      }}
                      data-testid="invite-mode-device"
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        inviteMode === 'device'
                          ? 'bg-[#0069ff] text-white shadow-sm'
                          : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                      }`}
                    >
                      <Smartphone className="w-3 h-3" />
                      Add My Own Device
                    </button>
                  </div>
                </div>

                {inviteMode === 'friend' ? (
                  <form onSubmit={handleCreateFriendInvite} className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <input
                          type="text"
                          value={inviteUsername}
                          onChange={(e) => setInviteUsername(e.target.value.toLowerCase())}
                          placeholder="Username (e.g. alex)"
                          maxLength={32}
                          disabled={creatingInvite}
                          data-testid="invite-username-input"
                          className={`w-full px-3 py-2 rounded-lg bg-[#1b2028] border text-[12.5px] font-mono text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none disabled:opacity-60 ${
                            inviteUsernameInvalid
                              ? 'border-red-500/60 focus:border-red-400'
                              : 'border-[#2d3540] focus:border-[#0069ff]'
                          }`}
                        />
                        {inviteUsernameInvalid && (
                          <p className="text-[10px] text-red-300 mt-0.5">
                            2–32 chars: a-z, 0-9, - or _
                          </p>
                        )}
                      </div>
                      <input
                        type="text"
                        value={inviteDisplayName}
                        onChange={(e) => setInviteDisplayName(e.target.value)}
                        placeholder="Display name (optional)"
                        maxLength={64}
                        disabled={creatingInvite}
                        data-testid="invite-displayname-input"
                        className="w-full px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12.5px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member')}
                        disabled={creatingInvite}
                        data-testid="invite-role-select"
                        aria-label="Invited user role"
                        className="px-2.5 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      >
                        <option value="member">Member — Docker Sandbox</option>
                        <option value="admin">Admin — Full Host</option>
                      </select>

                      <select
                        value={inviteExpiresHours}
                        onChange={(e) => setInviteExpiresHours(Number(e.target.value))}
                        disabled={creatingInvite}
                        data-testid="invite-expiry-select"
                        aria-label="Invite expiry duration"
                        className="px-2.5 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[12px] text-[#f1f5f9] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      >
                        <option value={24}>Expires in 24 hours</option>
                        <option value={168}>Expires in 7 days</option>
                        <option value={1}>Expires in 1 hour</option>
                      </select>

                      <button
                        type="submit"
                        disabled={creatingInvite || !USERNAME_RE.test(normalizedInviteUsername)}
                        data-testid="create-user-invite-btn"
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[12px] font-semibold shadow-sm transition-colors"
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
                  </form>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-[11.5px] text-[#94a3b8]">
                      Generate a single-use 15-minute link or code to enroll another phone or
                      browser onto your Admin account.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCreateDeviceInvite()}
                      disabled={creatingInvite}
                      data-testid="generate-invite-btn"
                      className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#031b4e] hover:bg-[#0a255e] border border-[#0069ff]/45 text-[#f1f5f9] text-[12.5px] font-semibold disabled:opacity-50 transition-colors"
                    >
                      {creatingInvite ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Generating Device Invite...
                        </>
                      ) : (
                        <>
                          <Ticket className="w-3.5 h-3.5 text-[#60a5fa]" />
                          Generate Device Invite Link &amp; Code
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Generated Friend Invite Output */}
                {createdUserInvite && (
                  <div
                    data-testid="created-user-invite-card"
                    className="rounded-xl bg-[#15cd72]/10 border border-[#15cd72]/35 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap text-[12px]">
                      <span className="font-semibold text-[#86efac]">
                        Invite ready for @{createdUserInvite.invite.username} (
                        {createdUserInvite.invite.role === 'admin' ? 'Admin' : 'Member'})
                      </span>
                      <span className="text-[11px] text-[#94a3b8]">
                        Expires {formatTimestamp(createdUserInvite.invite.expiresAt)}
                      </span>
                    </div>

                    <div className="rounded-lg bg-[#0b1220] border border-[#15cd72]/30 px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Invite Code
                        </div>
                        <code
                          data-testid="created-invite-code"
                          className="font-mono text-[13.5px] font-semibold tracking-wider text-[#4ade80] select-all break-all"
                        >
                          {createdUserInvite.code}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('user-code', createdUserInvite.code)}
                        data-testid="copy-invite-code-btn"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                      >
                        {copiedKey === 'user-code' ? (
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

                    <div className="rounded-lg bg-[#0b1220] border border-[#15cd72]/30 px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Shareable Invite Link
                        </div>
                        <code
                          data-testid="created-invite-link"
                          className="block font-mono text-[11.5px] text-[#93c5fd] truncate select-all"
                          title={userInviteUrl}
                        >
                          {userInviteUrl}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('user-link', userInviteUrl)}
                        data-testid="copy-invite-link-btn"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shrink-0 transition-colors"
                      >
                        {copiedKey === 'user-link' ? (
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

                {/* Generated Device Invite Output */}
                {createdDeviceInvite && (
                  <div
                    data-testid="invite-code-box"
                    className="rounded-xl bg-[#0b1220] border border-[#0069ff]/40 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Device Invite Code
                        </div>
                        <code
                          data-testid="invite-code-value"
                          className="font-mono text-[13.5px] font-semibold tracking-wider text-[#60a5fa] select-all break-all"
                        >
                          {createdDeviceInvite.code}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('dev-code', createdDeviceInvite.code)}
                        data-testid="copy-invite-btn"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                      >
                        {copiedKey === 'dev-code' ? (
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

                    <div className="pt-2 border-t border-[#2d3540]/80 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Invite Link
                        </div>
                        <code
                          data-testid="invite-link-value"
                          className="block font-mono text-[11.5px] text-[#93c5fd] truncate select-all"
                          title={deviceInviteUrl}
                        >
                          {deviceInviteUrl}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('dev-link', deviceInviteUrl)}
                        data-testid="copy-device-invite-link-btn"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shrink-0 transition-colors"
                      >
                        {copiedKey === 'dev-link' ? (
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

                    <p className="text-[11px] text-[#94a3b8]">
                      Single-use device invite • Expires in 15 minutes
                      {formatExpiryTime(createdDeviceInvite.expiresAt)
                        ? ` (${formatExpiryTime(createdDeviceInvite.expiresAt)})`
                        : ''}
                    </p>
                  </div>
                )}

                {/* Pending Friend Invites */}
                {invites.length > 0 && (
                  <div className="pt-2 border-t border-[#1e293b] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                        Pending Friend Invites
                      </span>
                      <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[#1b2028] border border-[#2d3540] text-[#cbd5e1]">
                        {invites.length}
                      </span>
                    </div>
                    <ul data-testid="pending-invites-list" className="space-y-1.5">
                      {invites.map((inv) => {
                        const isRevoking = revokingInviteId === inv.id;
                        const countdown = formatExpiryCountdown(inv.expiresAt);
                        return (
                          <li
                            key={inv.id}
                            data-testid={`pending-invite-${inv.id}`}
                            className="rounded-lg bg-[#0b1220] border border-[#243041] px-3 py-2 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono text-[12px] font-semibold text-[#f1f5f9]">
                                  @{inv.username}
                                </span>
                                {inv.displayName && inv.displayName !== inv.username && (
                                  <span className="text-[11.5px] text-[#94a3b8] truncate">
                                    ({inv.displayName})
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold border ${
                                    inv.role === 'admin'
                                      ? 'bg-[#0069ff]/15 text-[#60a5fa] border-[#0069ff]/35'
                                      : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                                  }`}
                                >
                                  {inv.role === 'admin' ? 'Admin' : 'Member'}
                                </span>
                              </div>
                              <div className="text-[10.5px] text-[#64748b] flex items-center gap-1 mt-0.5">
                                <Clock className="w-3 h-3" />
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
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-transparent text-[11px] font-medium text-[#94a3b8] hover:text-red-300 hover:bg-red-500/15 hover:border-red-500/30 disabled:opacity-40 transition-colors shrink-0"
                            >
                              {isRevoking ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Trash2 className="w-3 h-3" />
                              )}
                              <span>Revoke</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </section>
            </>
          ) : (
            /* MEMBER VIEW: Scoped cleanly to own passkeys & device invites (Zero admin calls) */
            <>
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                    My Registered Passkeys
                  </h3>
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] text-[#cbd5e1]">
                    {ownPasskeys.length}
                  </span>
                </div>

                {loading && ownPasskeys.length === 0 ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#0069ff]" />
                    Loading passkeys...
                  </div>
                ) : ownPasskeys.length === 0 ? (
                  <div className="rounded-lg bg-[#0f172a] border border-[#2d3540] p-4 text-center text-[12.5px] text-[#94a3b8]">
                    No passkeys registered.
                  </div>
                ) : (
                  <ul data-testid="member-passkeys-list" className="space-y-2">
                    {ownPasskeys.map((pk) => {
                      const isCurrent = pk.id === currentPasskeyId;
                      const isOnlyOne = ownPasskeys.length <= 1;
                      const isConfirming = confirmRevokePasskeyId === pk.id;
                      const isDeleting = revokingPasskeyId === pk.id;
                      const isMulti = pk.deviceType === 'multiDevice';

                      return (
                        <li
                          key={pk.id}
                          data-testid={`passkey-item-${pk.id}`}
                          className="rounded-xl bg-[#0f172a] border border-[#2d3540] px-3.5 py-3 flex items-center justify-between gap-3 flex-wrap"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 border ${
                                isCurrent
                                  ? 'bg-[#15cd72]/15 border-[#15cd72]/30 text-[#15cd72]'
                                  : 'bg-[#031b4e]/70 border-[#2d3540] text-[#60a5fa]'
                              }`}
                            >
                              {isMulti ? (
                                <Smartphone className="w-4 h-4" />
                              ) : (
                                <Laptop className="w-4 h-4" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[13px] font-semibold text-[#f1f5f9] truncate">
                                  {pk.name}
                                </span>
                                {isCurrent && (
                                  <span
                                    data-testid="current-passkey-badge"
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/35"
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                                    Active
                                  </span>
                                )}
                                {pk.backedUp && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#0069ff]/15 text-[#60a5fa] border border-[#0069ff]/30">
                                    <Cloud className="w-2.5 h-2.5" />
                                    Synced
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#94a3b8] mt-1 flex items-center gap-2 flex-wrap">
                                <span>Added {formatTimestamp(pk.createdAt)}</span>
                                <span className="text-[#475569]">•</span>
                                <span>
                                  Last used:{' '}
                                  {pk.lastUsedAt ? formatTimestamp(pk.lastUsedAt) : 'Never'}
                                </span>
                              </div>
                            </div>
                          </div>

                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleConfirmMemberRevokePasskey(pk)}
                                data-testid={`confirm-revoke-passkey-${pk.id}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold disabled:opacity-50 transition-colors"
                              >
                                {isDeleting ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                                Confirm Revoke
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmRevokePasskeyId(null)}
                                className="px-2 py-1 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11px] text-[#94a3b8] hover:text-white transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isOnlyOne || isCurrent || isDeleting}
                              onClick={() => setConfirmRevokePasskeyId(pk.id)}
                              data-testid={`revoke-passkey-${pk.id}`}
                              title={
                                isOnlyOne
                                  ? 'Cannot remove your last passkey'
                                  : isCurrent
                                    ? 'Cannot revoke the active passkey'
                                    : `Revoke passkey "${pk.name}"`
                              }
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-[#2d3540] bg-[#1b2028] text-[11px] font-medium text-[#94a3b8] hover:text-red-300 hover:bg-red-500/15 hover:border-red-500/35 disabled:opacity-35 disabled:cursor-not-allowed transition-colors shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Revoke</span>
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Member: Add Passkey (This Device) */}
              <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#60a5fa]" />
                  <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                    Add Passkey (This Device)
                  </h3>
                </div>
                <form onSubmit={handleRegisterPasskey} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={regPasskeyName}
                    onChange={(e) => setRegPasskeyName(e.target.value)}
                    placeholder="Passkey name (e.g. Backup Key)"
                    maxLength={64}
                    disabled={registering}
                    data-testid="add-passkey-name-input"
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[13px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={registering || !isSecureOrigin}
                    data-testid="add-passkey-btn"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 text-white text-[12.5px] font-semibold shadow-sm transition-colors shrink-0"
                  >
                    {registering ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Adding...
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        Add Passkey
                      </>
                    )}
                  </button>
                </form>
              </section>

              {/* Member: Generate Device Invite */}
              <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Ticket className="w-4 h-4 text-[#60a5fa]" />
                    <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                      Enroll Another Device
                    </h3>
                  </div>
                  <p className="text-[11.5px] text-[#94a3b8] mt-1">
                    Create a single-use 15-minute invite link or code to register a passkey from
                    your phone or another browser.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCreateDeviceInvite()}
                  disabled={creatingInvite}
                  data-testid="generate-invite-btn"
                  className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#031b4e] hover:bg-[#0a255e] border border-[#0069ff]/45 text-[#f1f5f9] text-[12.5px] font-semibold disabled:opacity-50 transition-colors"
                >
                  {creatingInvite ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Generating Invite...
                    </>
                  ) : (
                    <>
                      <Ticket className="w-3.5 h-3.5 text-[#60a5fa]" />
                      Generate Device Invite Link &amp; Code
                    </>
                  )}
                </button>

                {createdDeviceInvite && (
                  <div
                    data-testid="invite-code-box"
                    className="rounded-lg bg-[#0b1220] border border-[#0069ff]/40 p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Invite Code
                        </div>
                        <code
                          data-testid="invite-code-value"
                          className="font-mono text-[14px] font-semibold tracking-wider text-[#60a5fa] select-all break-all"
                        >
                          {createdDeviceInvite.code}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('member-dev-code', createdDeviceInvite.code)}
                        data-testid="copy-invite-btn"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                      >
                        {copiedKey === 'member-dev-code' ? (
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

                    <div className="pt-2 border-t border-[#2d3540]/80 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] uppercase tracking-wider text-[#64748b] font-semibold">
                          Invite Link
                        </div>
                        <code
                          data-testid="invite-link-value"
                          className="block font-mono text-[11.5px] text-[#93c5fd] truncate select-all"
                          title={deviceInviteUrl}
                        >
                          {deviceInviteUrl}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('member-dev-link', deviceInviteUrl)}
                        data-testid="copy-device-invite-link-btn"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shrink-0 transition-colors"
                      >
                        {copiedKey === 'member-dev-link' ? (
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

                    <p className="text-[11px] text-[#94a3b8]">
                      Single-use invite • Expires in 15 minutes
                      {formatExpiryTime(createdDeviceInvite.expiresAt)
                        ? ` (${formatExpiryTime(createdDeviceInvite.expiresAt)})`
                        : ''}
                    </p>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
