import React, { useState, useEffect, useCallback } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import {
  X,
  KeyRound,
  Plus,
  Trash2,
  Copy,
  Check,
  ShieldCheck,
  Smartphone,
  Laptop,
  Cloud,
  Ticket,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Link2,
  Box,
  Shield,
  UserPlus,
} from 'lucide-react';
import { api } from '../api';
import type { AuthStatus, InviteCodeResponse, PasskeyInfo } from '../types';
import { copyTextToClipboard, formatExpiryTime, formatTimestamp } from '../utils/format';
import { formatPasskeyError } from '../utils/passkey';

interface PasskeysModalProps {
  open: boolean;
  authStatus: AuthStatus;
  isAdmin?: boolean;
  onOpenUsersModal?: () => void;
  onClose: () => void;
  onPasskeysChanged: () => Promise<void> | void;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export const PasskeysModal: React.FC<PasskeysModalProps> = ({
  open,
  authStatus,
  isAdmin = false,
  onOpenUsersModal,
  onClose,
  onPasskeysChanged,
}) => {
  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Add passkey form
  const [registerTarget, setRegisterTarget] = useState<'sandbox' | 'self'>(
    isAdmin ? 'sandbox' : 'self'
  );
  const [sandboxUsername, setSandboxUsername] = useState('');
  const [sandboxDisplayName, setSandboxDisplayName] = useState('');
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);

  // Delete state
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Invite code state
  const [invite, setInvite] = useState<InviteCodeResponse | null>(null);
  const [generatingInvite, setGeneratingInvite] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedInviteLink, setCopiedInviteLink] = useState(false);

  const loadPasskeys = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.getPasskeys();
      setPasskeys(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load passkeys');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setError(null);
      setSuccessMsg(null);
      setRegisterTarget(isAdmin ? 'sandbox' : 'self');
      setSandboxUsername('');
      setSandboxDisplayName('');
      setNewName('');
      setInvite(null);
      setCopiedInvite(false);
      setCopiedInviteLink(false);
      void loadPasskeys();
    }
  }, [open, isAdmin, loadPasskeys]);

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

  const creatingSandboxUser = isAdmin && registerTarget === 'sandbox';
  const normalizedSandboxUsername = sandboxUsername.trim().toLowerCase();
  const sandboxUsernameInvalid =
    normalizedSandboxUsername.length > 0 && !USERNAME_RE.test(normalizedSandboxUsername);

  const handleAddPasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (creatingSandboxUser) {
      if (!USERNAME_RE.test(normalizedSandboxUsername)) {
        setError(
          'Username must be 2–32 characters, start with a lowercase letter or digit, and use only a-z, 0-9, hyphens, or underscores.'
        );
        return;
      }
      const resolvedDisplay = sandboxDisplayName.trim() || normalizedSandboxUsername;
      const resolvedName = newName.trim() || `${resolvedDisplay} Passkey`;
      setAdding(true);

      try {
        const { options, challengeId } = await api.getRegisterOptions({
          name: resolvedName,
          newUser: {
            username: normalizedSandboxUsername,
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
        const createdUsername = verified.user?.username || normalizedSandboxUsername;
        setSandboxUsername('');
        setSandboxDisplayName('');
        setNewName('');
        setSuccessMsg(
          `Created sandboxed user @${createdUsername}! Sign out and sign in with that passkey to open their isolated container.`
        );
        await loadPasskeys();
        await onPasskeysChanged();
      } catch (err) {
        setError(formatPasskeyError(err, 'Failed to register passkey for sandboxed user.'));
      } finally {
        setAdding(false);
      }
      return;
    }

    const resolvedName = newName.trim() || `Device ${passkeys.length + 1}`;
    setAdding(true);

    try {
      const { options, challengeId } = await api.getRegisterOptions({ name: resolvedName });
      const response = await startRegistration({ optionsJSON: options });
      await api.verifyRegistration({ response, challengeId, name: resolvedName });
      setNewName('');
      setSuccessMsg(`Passkey "${resolvedName}" added successfully.`);
      await loadPasskeys();
      await onPasskeysChanged();
    } catch (err) {
      setError(formatPasskeyError(err, 'Failed to register new passkey.'));
    } finally {
      setAdding(false);
    }
  };

  const handleDeletePasskey = async (pk: PasskeyInfo) => {
    if (passkeys.length <= 1) return;
    setDeletingId(pk.id);
    setError(null);
    setSuccessMsg(null);

    try {
      await api.deletePasskey(pk.id);
      setSuccessMsg(`Removed passkey "${pk.name}".`);
      await loadPasskeys();
      await onPasskeysChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete passkey.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleGenerateInvite = async () => {
    setGeneratingInvite(true);
    setError(null);
    setCopiedInvite(false);
    setCopiedInviteLink(false);

    try {
      const res = await api.createInvite();
      setInvite(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate device invite code.');
    } finally {
      setGeneratingInvite(false);
    }
  };

  const resolvedInviteLink = invite
    ? invite.inviteUrl ||
      (typeof window !== 'undefined'
        ? `${window.location.origin}/invite/${encodeURIComponent(invite.code)}`
        : `/invite/${encodeURIComponent(invite.code)}`)
    : '';

  const handleCopyInvite = async () => {
    if (!invite) return;
    const ok = await copyTextToClipboard(invite.code);
    if (ok) {
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
    }
  };

  const handleCopyInviteLink = async () => {
    if (!resolvedInviteLink) return;
    const ok = await copyTextToClipboard(resolvedInviteLink);
    if (ok) {
      setCopiedInviteLink(true);
      window.setTimeout(() => setCopiedInviteLink(false), 2000);
    }
  };

  return (
    <div
      data-testid="passkeys-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#031b4e]/75 backdrop-blur-[2px] p-4"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="passkeys-modal-title"
        data-testid="passkeys-modal"
        className="w-full max-w-[540px] rounded-2xl bg-[#1b2028] border border-[#2d3540] shadow-2xl shadow-black/70 overflow-hidden flex flex-col max-h-[88vh] text-[#f1f5f9]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#031b4e]/80 border-b border-[#2d3540] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0069ff] text-white flex items-center justify-center shadow-sm shadow-[#0069ff]/40 shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="passkeys-modal-title"
                className="text-[15px] font-semibold text-[#f1f5f9] leading-tight"
              >
                Passkeys
              </h2>
              <p className="text-[11.5px] text-[#94a3b8] truncate mt-0.5">
                {passkeys.length} registered {passkeys.length === 1 ? 'passkey' : 'passkeys'} •{' '}
                <span className="font-mono text-[#cbd5e1]">{authStatus.rpId}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close passkeys modal"
            data-testid="close-passkeys-modal-btn"
            className="p-1.5 rounded-md text-[#94a3b8] hover:text-[#f1f5f9] hover:bg-white/10 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 space-y-5 overflow-y-auto sidebar-scroll">
          {/* Status alerts */}
          {error && (
            <div
              role="alert"
              data-testid="passkeys-error"
              className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              data-testid="passkeys-success"
              className="rounded-lg bg-[#15cd72]/10 border border-[#15cd72]/35 px-3.5 py-2.5 flex items-start gap-2 text-[12.5px] text-[#86efac]"
            >
              <CheckCircle2 className="w-4 h-4 text-[#15cd72] shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Section 1: Registered Passkeys */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                Registered Passkeys
              </h3>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] text-[#cbd5e1]">
                {passkeys.length}
              </span>
            </div>

            {loading ? (
              <div className="py-6 flex items-center justify-center gap-2 text-[12.5px] text-[#94a3b8]">
                <Loader2 className="w-4 h-4 animate-spin text-[#0069ff]" />
                Loading passkeys...
              </div>
            ) : passkeys.length === 0 ? (
              <div className="rounded-lg bg-[#0f172a] border border-[#2d3540] p-4 text-center text-[12.5px] text-[#94a3b8]">
                No passkeys registered.
              </div>
            ) : (
              <ul data-testid="passkeys-list" className="space-y-2">
                {passkeys.map((pk) => {
                  const isCurrent = pk.id === authStatus.currentPasskeyId;
                  const isOnlyOne = passkeys.length <= 1;
                  const isDeleting = deletingId === pk.id;
                  const isMulti = pk.deviceType === 'multiDevice';

                  return (
                    <li
                      key={pk.id}
                      data-testid={`passkey-item-${pk.id}`}
                      className="rounded-xl bg-[#0f172a] border border-[#2d3540] px-3.5 py-3 flex items-center justify-between gap-3"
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
                            <span className="text-[13.5px] font-semibold text-[#f1f5f9] truncate">
                              {pk.name}
                            </span>
                            {isCurrent && (
                              <span
                                data-testid="current-passkey-badge"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/35"
                              >
                                <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                                Current
                              </span>
                            )}
                            {pk.backedUp && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#0069ff]/15 text-[#60a5fa] border border-[#0069ff]/30">
                                <Cloud className="w-2.5 h-2.5" />
                                Synced
                              </span>
                            )}
                            {pk.deviceType && !pk.backedUp && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#1b2028] text-[#94a3b8] border border-[#2d3540]">
                                {isMulti ? 'Multi-device' : 'Device-bound'}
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

                      <button
                        type="button"
                        disabled={isOnlyOne || isDeleting}
                        onClick={() => void handleDeletePasskey(pk)}
                        data-testid={`delete-passkey-${pk.id}`}
                        aria-label={`Delete passkey ${pk.name}`}
                        title={
                          isOnlyOne
                            ? 'Cannot delete the last remaining passkey'
                            : `Remove passkey "${pk.name}"`
                        }
                        className="p-2 rounded-lg border border-transparent text-[#94a3b8] hover:text-red-300 hover:bg-red-500/15 hover:border-red-500/30 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-[#94a3b8] disabled:hover:border-transparent disabled:cursor-not-allowed transition-colors shrink-0"
                      >
                        {isDeleting ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Section 2: Add Passkey (This Device) */}
          <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#60a5fa]" />
                <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                  Add Passkey (This Device)
                </h3>
              </div>
              {isAdmin && (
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
                      creatingSandboxUser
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
                      !creatingSandboxUser
                        ? 'bg-[#0069ff] text-white shadow-sm'
                        : 'text-[#94a3b8] hover:text-[#e2e8f0]'
                    }`}
                  >
                    <Shield className="w-3 h-3" />
                    My Admin Account
                  </button>
                </div>
              )}
            </div>

            {creatingSandboxUser ? (
              <form onSubmit={handleAddPasskey} className="space-y-3">
                <p className="text-[11.5px] text-[#94a3b8] leading-relaxed">
                  Register a passkey on this device to spin up a brand-new Docker-sandboxed member
                  account and isolated <code className="font-mono text-[#cbd5e1]">/workspace</code>.
                  You stay signed in as Admin.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="sandbox-passkey-username"
                      className="block text-[11px] font-medium text-[#94a3b8]"
                    >
                      Username <span className="text-red-400">*</span>
                    </label>
                    <input
                      id="sandbox-passkey-username"
                      type="text"
                      value={sandboxUsername}
                      onChange={(e) => setSandboxUsername(e.target.value.toLowerCase())}
                      placeholder="e.g. alex"
                      maxLength={32}
                      disabled={adding}
                      data-testid="sandbox-passkey-username-input"
                      className={`w-full px-3 py-2 rounded-lg bg-[#1b2028] border text-[13px] font-mono text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none disabled:opacity-60 ${
                        sandboxUsernameInvalid
                          ? 'border-red-500/60 focus:border-red-400'
                          : 'border-[#2d3540] focus:border-[#0069ff]'
                      }`}
                    />
                    <p
                      className={`text-[10px] ${
                        sandboxUsernameInvalid ? 'text-red-300' : 'text-[#64748b]'
                      }`}
                    >
                      2–32 chars: a-z, 0-9, - or _
                    </p>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="sandbox-passkey-displayname"
                      className="block text-[11px] font-medium text-[#94a3b8]"
                    >
                      Display Name <span className="text-[#64748b]">(optional)</span>
                    </label>
                    <input
                      id="sandbox-passkey-displayname"
                      type="text"
                      value={sandboxDisplayName}
                      onChange={(e) => setSandboxDisplayName(e.target.value)}
                      placeholder="e.g. Alex Chen"
                      maxLength={64}
                      disabled={adding}
                      data-testid="sandbox-passkey-displayname-input"
                      className="w-full px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[13px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Device label (optional, e.g. Friend Laptop)"
                    maxLength={64}
                    disabled={adding}
                    data-testid="add-passkey-name-input"
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[13px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={
                      adding ||
                      !authStatus.isSecureOrigin ||
                      !USERNAME_RE.test(normalizedSandboxUsername)
                    }
                    data-testid="add-passkey-btn"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[12.5px] font-semibold shadow-sm transition-colors shrink-0"
                  >
                    {adding ? (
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
              <form onSubmit={handleAddPasskey} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Passkey name (e.g. Backup Key)"
                  maxLength={64}
                  disabled={adding}
                  data-testid="add-passkey-name-input"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1b2028] border border-[#2d3540] text-[13px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={adding || !authStatus.isSecureOrigin}
                  data-testid="add-passkey-btn"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 text-white text-[12.5px] font-semibold shadow-sm transition-colors shrink-0"
                >
                  {adding ? (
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

          {/* Section 3: Generate Device Invite Code */}
          <section className="rounded-xl bg-[#0f172a] border border-[#2d3540] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Ticket className="w-4 h-4 text-[#60a5fa]" />
                  <h3 className="text-[13px] font-semibold text-[#f1f5f9]">
                    Add another device to your account
                  </h3>
                </div>
                <p className="text-[11.5px] text-[#94a3b8] mt-1">
                  Create a single-use 15-minute invite link or code to register a passkey from
                  another browser or phone.
                </p>
                {isAdmin && (
                  <p className="text-[11px] text-[#64748b] mt-1">
                    Inviting a friend? Use{' '}
                    {onOpenUsersModal ? (
                      <button
                        type="button"
                        onClick={onOpenUsersModal}
                        data-testid="passkeys-open-users-link"
                        className="text-[#60a5fa] hover:text-[#93c5fd] underline underline-offset-2 font-medium"
                      >
                        Users
                      </button>
                    ) : (
                      <span className="text-[#94a3b8] font-medium">Users</span>
                    )}{' '}
                    in the sidebar or <span className="text-[#94a3b8]">New Sandboxed OS User</span>{' '}
                    above.
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleGenerateInvite()}
              disabled={generatingInvite}
              data-testid="generate-invite-btn"
              className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#031b4e] hover:bg-[#0a255e] border border-[#0069ff]/45 text-[#f1f5f9] text-[12.5px] font-semibold disabled:opacity-50 transition-colors"
            >
              {generatingInvite ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Generating Invite Code...
                </>
              ) : (
                <>
                  <Ticket className="w-3.5 h-3.5 text-[#60a5fa]" />
                  Generate Device Invite Code
                </>
              )}
            </button>

            {invite && (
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
                      {invite.code}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    data-testid="copy-invite-btn"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[11.5px] font-medium text-[#e2e8f0] shrink-0 transition-colors"
                  >
                    {copiedInvite ? (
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
                      title={resolvedInviteLink}
                    >
                      {resolvedInviteLink}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyInviteLink()}
                    data-testid="copy-device-invite-link-btn"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold shrink-0 transition-colors"
                  >
                    {copiedInviteLink ? (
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
                  {formatExpiryTime(invite.expiresAt)
                    ? ` (${formatExpiryTime(invite.expiresAt)})`
                    : ''}
                </p>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
