import React, { useEffect, useState } from 'react';
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import {
  Terminal,
  ShieldCheck,
  KeyRound,
  Fingerprint,
  AlertTriangle,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Lock,
  Sparkles,
} from 'lucide-react';
import { api } from '../api';
import type { AuthStatus, InvitePreviewResponse } from '../types';
import { formatPasskeyError } from '../utils/passkey';

interface AuthGateProps {
  status: AuthStatus;
  onAuthenticated: () => Promise<void> | void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ status, onAuthenticated }) => {
  const [setupCode, setSetupCode] = useState('');
  const [passkeyName, setPasskeyName] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitedFromLink, setInvitedFromLink] = useState(false);
  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [busyMode, setBusyMode] = useState<'none' | 'signin' | 'register'>('none');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const pathMatch = url.pathname.match(/^\/invite\/([^/?#]+)\/?$/i);
      const pathCode = pathMatch ? decodeURIComponent(pathMatch[1]).trim() : '';
      const queryCode = url.searchParams.get('invite')?.trim() || '';
      const extractedCode = pathCode || queryCode;

      if (extractedCode) {
        setSetupCode(extractedCode);
        setInviteOpen(true);
        setInvitedFromLink(true);
        if (pathCode) {
          window.history.replaceState({}, '', '/');
        } else {
          url.searchParams.delete('invite');
          const cleaned = `${url.pathname}${url.search}${url.hash}` || '/';
          window.history.replaceState({}, '', cleaned);
        }
      }
    } catch {
      // Ignore malformed location URLs
    }
  }, []);

  useEffect(() => {
    const trimmed = setupCode.trim();
    if ((!inviteOpen && status.hasPasskeys) || trimmed.length < 4) {
      setInvitePreview(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .previewInvite(trimmed)
        .then((res) => {
          if (!cancelled) {
            setInvitePreview(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setInvitePreview(null);
          }
        });
    }, invitedFromLink ? 0 : 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [setupCode, inviteOpen, invitedFromLink, status.hasPasskeys]);

  const webAuthnSupported =
    typeof window !== 'undefined' ? browserSupportsWebAuthn() : true;
  const isBusy = busyMode !== 'none';
  const passkeysBlocked = !status.isSecureOrigin || !webAuthnSupported;

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = setupCode.trim();
    if (!trimmedCode) {
      setError('Please enter your one-time setup or invite code.');
      return;
    }
    const resolvedName = passkeyName.trim() || (status.hasPasskeys ? 'New Device' : 'Primary Device');

    setBusyMode('register');
    setError(null);

    try {
      const { options, challengeId } = await api.getRegisterOptions(
        { setupCode: trimmedCode, name: resolvedName },
        { suppressUnauthorized: true }
      );
      const response = await startRegistration({ optionsJSON: options });
      await api.verifyRegistration(
        { response, challengeId, name: resolvedName },
        { suppressUnauthorized: true }
      );
      await onAuthenticated();
    } catch (err) {
      setError(formatPasskeyError(err, 'Passkey registration failed.'));
    } finally {
      setBusyMode('none');
    }
  };

  const handleSignIn = async () => {
    setBusyMode('signin');
    setError(null);

    try {
      const { options, challengeId } = await api.getLoginOptions();
      const response = await startAuthentication({ optionsJSON: options });
      await api.verifyLogin({ response, challengeId });
      await onAuthenticated();
    } catch (err) {
      setError(formatPasskeyError(err, 'Passkey sign-in failed.'));
    } finally {
      setBusyMode('none');
    }
  };

  return (
    <div
      data-testid="auth-gate"
      data-mode={status.hasPasskeys ? 'signin' : 'setup'}
      className="min-h-screen w-screen flex flex-col items-center justify-center bg-[#0b1220] text-[#f1f5f9] p-4 sm:p-6 relative overflow-y-auto"
      style={{
        backgroundImage:
          'radial-gradient(ellipse 80% 55% at 50% -10%, rgba(3, 27, 78, 0.85), rgba(11, 18, 32, 0) 70%), radial-gradient(ellipse 50% 40% at 50% 105%, rgba(0, 105, 255, 0.12), rgba(11, 18, 32, 0) 70%)',
      }}
    >
      {/* Main Auth Card */}
      <div className="w-full max-w-[440px] rounded-2xl bg-[#1b2028] border border-[#2d3540] shadow-2xl shadow-black/60 overflow-hidden">
        {/* Brand Header */}
        <div className="px-6 py-4 bg-[#031b4e]/75 border-b border-[#2d3540] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0069ff] flex items-center justify-center shadow-md shadow-[#0069ff]/40 shrink-0">
              <Terminal className="w-4 h-4 text-white" strokeWidth={2.4} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-[16px] tracking-tight text-[#f1f5f9] leading-none">
                  Terminal
                </span>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    status.isSecureOrigin
                      ? 'bg-[#15cd72] shadow-[0_0_8px_rgba(21,205,114,0.85)]'
                      : 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]'
                  }`}
                  title={status.isSecureOrigin ? 'Secure origin' : 'Insecure origin'}
                />
              </div>
              <p className="text-[11px] font-mono text-[#94a3b8] truncate mt-0.5">
                {status.rpId}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0f172a]/85 border border-[#0069ff]/35 text-[11px] font-semibold text-[#60a5fa] shrink-0">
            <ShieldCheck className="w-3.5 h-3.5 text-[#15cd72]" />
            Passkey Gate
          </span>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Insecure origin callout */}
          {!status.isSecureOrigin && (
            <div
              data-testid="insecure-origin-warning"
              className="rounded-lg bg-amber-500/10 border border-amber-400/35 p-3.5 flex items-start gap-2.5 text-amber-200 text-[12.5px] leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <p className="font-semibold text-amber-100">HTTPS Origin Required for Passkeys</p>
                <p className="text-amber-200/90">
                  Passkeys require HTTPS on a domain name (or <code className="font-mono text-amber-100">localhost</code>), not a raw HTTP IP address.
                </p>
                {status.origin && (
                  <p className="text-[11px] font-mono text-amber-300/80 truncate">
                    Current origin: {status.origin}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Browser lacks WebAuthn support */}
          {status.isSecureOrigin && !webAuthnSupported && (
            <div className="rounded-lg bg-amber-500/10 border border-amber-400/35 p-3.5 flex items-start gap-2.5 text-amber-200 text-[12.5px]">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p>
                This browser does not appear to support WebAuthn Passkeys. Use a modern browser
                (Chrome, Safari, Firefox, or Edge) to sign in.
              </p>
            </div>
          )}

          {/* Mode A: First-Time Passkey Setup */}
          {!status.hasPasskeys ? (
            <div className="space-y-4">
              <div>
                <h1 className="text-[19px] font-semibold tracking-tight text-[#f1f5f9]">
                  Set Up Passkey Access
                </h1>
                <p className="text-[13px] text-[#94a3b8] mt-1.5 leading-relaxed">
                  Enter the one-time setup code from your server logs (
                  <code className="px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] font-mono text-[11.5px] text-[#cbd5e1]">
                    npm run auth:invite
                  </code>{' '}
                  or{' '}
                  <code className="px-1.5 py-0.5 rounded bg-[#0f172a] border border-[#2d3540] font-mono text-[11.5px] text-[#cbd5e1]">
                    data/.setup-code
                  </code>
                  ) to register your first passkey.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="auth-error"
                  className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-red-200"
                >
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={handleRegister} className="space-y-4">
                <div>
                  <label
                    htmlFor="setup-code"
                    className="block text-[12px] font-semibold text-[#e2e8f0] mb-1.5"
                  >
                    One-Time Setup Code
                  </label>
                  <input
                    id="setup-code"
                    type="text"
                    value={setupCode}
                    onChange={(e) => {
                      setSetupCode(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter one-time setup code"
                    autoComplete="one-time-code"
                    spellCheck={false}
                    autoFocus
                    disabled={isBusy}
                    data-testid="setup-code-input"
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#0f172a] border border-[#2d3540] text-[#f1f5f9] placeholder:text-[#64748b] font-mono text-[13.5px] tracking-wider focus:outline-none focus:border-[#0069ff] focus:ring-2 focus:ring-[#0069ff]/25 disabled:opacity-60 transition-colors"
                  />
                </div>

                <div>
                  <label
                    htmlFor="passkey-name"
                    className="block text-[12px] font-semibold text-[#e2e8f0] mb-1.5"
                  >
                    Passkey Name{' '}
                    <span className="font-normal text-[#94a3b8]">(optional)</span>
                  </label>
                  <input
                    id="passkey-name"
                    type="text"
                    value={passkeyName}
                    onChange={(e) => setPasskeyName(e.target.value)}
                    placeholder="Primary Device"
                    maxLength={64}
                    disabled={isBusy}
                    data-testid="passkey-name-input"
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#0f172a] border border-[#2d3540] text-[#f1f5f9] placeholder:text-[#64748b] text-[13.5px] focus:outline-none focus:border-[#0069ff] focus:ring-2 focus:ring-[#0069ff]/25 disabled:opacity-60 transition-colors"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isBusy || passkeysBlocked}
                  data-testid="register-passkey-btn"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[14px] font-semibold shadow-lg shadow-[#0069ff]/25 transition-colors"
                >
                  {busyMode === 'register' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Waiting for Passkey...
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-4 h-4" />
                      Register Passkey
                    </>
                  )}
                </button>
              </form>
            </div>
          ) : (
            /* Mode B: Passkey Sign-In */
            <div className="space-y-4">
              {invitePreview?.valid ? (
                <div
                  data-testid="invite-welcome-banner"
                  className="rounded-lg bg-[#0069ff]/15 border border-[#0080ff]/45 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-[#dbeafe]"
                >
                  <Sparkles className="w-4 h-4 text-[#60a5fa] shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    {invitePreview.username ? (
                      <>
                        <p className="font-semibold text-[#f1f5f9]">
                          Invited as{' '}
                          <span className="font-mono text-[#93c5fd]">
                            @{invitePreview.username}
                          </span>{' '}
                          <span className="text-[#93c5fd] font-medium">
                            ({invitePreview.role === 'admin' ? 'Admin' : 'Sandboxed Member'})
                          </span>
                        </p>
                        <p className="text-[12px] text-[#cbd5e1]">
                          {invitePreview.displayName &&
                          invitePreview.displayName !== invitePreview.username
                            ? `Welcome, ${invitePreview.displayName}! `
                            : ''}
                          Register a passkey below to access your workspace.
                        </p>
                      </>
                    ) : invitePreview.type === 'device' ? (
                      <p>
                        Device invite verified! Register a passkey below to enroll this device.
                      </p>
                    ) : (
                      <p>You&apos;ve been invited! Register a passkey to access your workspace.</p>
                    )}
                  </div>
                </div>
              ) : invitedFromLink && invitePreview && !invitePreview.valid ? (
                <div
                  data-testid="invite-invalid-banner"
                  className="rounded-lg bg-amber-500/10 border border-amber-400/35 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-amber-200"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    This invite link is expired or already used. Ask the admin for a fresh invite
                    or paste a valid code below.
                  </span>
                </div>
              ) : invitedFromLink ? (
                <div
                  data-testid="invite-welcome-banner"
                  className="rounded-lg bg-[#0069ff]/15 border border-[#0080ff]/45 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-[#dbeafe]"
                >
                  <Sparkles className="w-4 h-4 text-[#60a5fa] shrink-0 mt-0.5" />
                  <span>
                    You&apos;ve been invited! Register a passkey to access your workspace.
                  </span>
                </div>
              ) : null}

              <div>
                <h1 className="text-[19px] font-semibold tracking-tight text-[#f1f5f9]">
                  {invitedFromLink ? 'Accept Workspace Invite' : 'Sign in to Terminal'}
                </h1>
                <p className="text-[13px] text-[#94a3b8] mt-1.5 leading-relaxed">
                  {invitedFromLink
                    ? 'Your invite code has been pre-filled below. Create a passkey on this device to sign in.'
                    : 'Verify your identity with a registered passkey to access this host console.'}
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="auth-error"
                  className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-red-200"
                >
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleSignIn()}
                disabled={isBusy || passkeysBlocked}
                data-testid="signin-passkey-btn"
                className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-lg bg-[#0069ff] hover:bg-[#0080ff] active:bg-[#0059d6] disabled:opacity-50 disabled:cursor-not-allowed text-white text-[14.5px] font-semibold shadow-lg shadow-[#0069ff]/30 transition-colors"
              >
                {busyMode === 'signin' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Verifying Passkey...
                  </>
                ) : (
                  <>
                    <Fingerprint className="w-5 h-5" />
                    Sign in with Passkey
                  </>
                )}
              </button>

              {/* Expandable Invite Code Registration */}
              <div className="pt-3 border-t border-[#2d3540]">
                <button
                  type="button"
                  onClick={() => {
                    setInviteOpen((v) => !v);
                    setError(null);
                  }}
                  data-testid="toggle-invite-register"
                  className="w-full flex items-center justify-between text-[12.5px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors py-1"
                >
                  <span>Have an invite code? Register a passkey</span>
                  {inviteOpen ? (
                    <ChevronUp className="w-4 h-4 text-[#64748b]" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#64748b]" />
                  )}
                </button>

                {inviteOpen && (
                  <form
                    onSubmit={handleRegister}
                    data-testid="invite-register-form"
                    className="mt-3 p-4 rounded-xl bg-[#0f172a] border border-[#2d3540] space-y-3"
                  >
                    <div>
                      <label
                        htmlFor="invite-code"
                        className="block text-[11.5px] font-semibold text-[#e2e8f0] mb-1"
                      >
                        Invite Code
                      </label>
                      <input
                        id="invite-code"
                        type="text"
                        value={setupCode}
                        onChange={(e) => {
                          setSetupCode(e.target.value);
                          if (error) setError(null);
                        }}
                        placeholder="Paste single-use invite code"
                        autoComplete="one-time-code"
                        spellCheck={false}
                        disabled={isBusy}
                        data-testid="invite-code-input"
                        className="w-full px-3 py-2 rounded-md bg-[#1b2028] border border-[#2d3540] text-[#f1f5f9] placeholder:text-[#64748b] font-mono text-[13px] tracking-wider focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="invite-passkey-name"
                        className="block text-[11.5px] font-semibold text-[#e2e8f0] mb-1"
                      >
                        Passkey Name{' '}
                        <span className="font-normal text-[#94a3b8]">(optional)</span>
                      </label>
                      <input
                        id="invite-passkey-name"
                        type="text"
                        value={passkeyName}
                        onChange={(e) => setPasskeyName(e.target.value)}
                        placeholder="e.g. Work Laptop, Phone"
                        maxLength={64}
                        disabled={isBusy}
                        data-testid="invite-passkey-name-input"
                        className="w-full px-3 py-2 rounded-md bg-[#1b2028] border border-[#2d3540] text-[#f1f5f9] placeholder:text-[#64748b] text-[13px] focus:outline-none focus:border-[#0069ff] disabled:opacity-60"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isBusy || passkeysBlocked}
                      data-testid="invite-register-btn"
                      className={`w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md text-[13px] font-semibold disabled:opacity-50 transition-colors ${
                        invitedFromLink
                          ? 'bg-[#0069ff] hover:bg-[#0080ff] border border-[#3b9eff]/50 text-white shadow-md shadow-[#0069ff]/25'
                          : 'bg-[#031b4e] hover:bg-[#0a255e] border border-[#0069ff]/50 text-[#f1f5f9]'
                      }`}
                    >
                      {busyMode === 'register' ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Registering Passkey...
                        </>
                      ) : (
                        <>
                          <KeyRound
                            className={`w-3.5 h-3.5 ${
                              invitedFromLink ? 'text-white' : 'text-[#60a5fa]'
                            }`}
                          />
                          {invitedFromLink ? 'Register Passkey' : 'Register This Device'}
                        </>
                      )}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Subtle Footer */}
        <div className="px-6 py-3 bg-[#0f172a]/70 border-t border-[#2d3540] flex items-center justify-between text-[11px] text-[#94a3b8]">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3 h-3 text-[#60a5fa]" />
            WebAuthn / FIDO2
          </span>
          <span className="font-mono text-[#64748b]">
            {status.passkeyCount > 0
              ? `${status.passkeyCount} ${status.passkeyCount === 1 ? 'passkey' : 'passkeys'} enrolled`
              : 'Initial setup'}
          </span>
        </div>
      </div>
    </div>
  );
};
