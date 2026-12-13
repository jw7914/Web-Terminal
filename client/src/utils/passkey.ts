import { WebAuthnError } from '@simplewebauthn/browser';

/**
 * Converts WebAuthn / SimpleWebAuthn / API errors into concise, user-friendly messages.
 */
export function formatPasskeyError(err: unknown, fallback = 'Passkey operation failed.'): string {
  if (err instanceof WebAuthnError) {
    if (
      err.name === 'NotAllowedError' ||
      err.name === 'AbortError' ||
      err.code === 'ERROR_CEREMONY_ABORTED'
    ) {
      return 'Passkey prompt was cancelled or timed out. Please try again.';
    }
    if (
      err.name === 'InvalidStateError' ||
      err.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'
    ) {
      return 'This device already has a passkey registered for this Terminal.';
    }
    if (
      err.name === 'SecurityError' ||
      err.code === 'ERROR_INVALID_DOMAIN' ||
      err.code === 'ERROR_INVALID_RP_ID'
    ) {
      return 'Passkeys require HTTPS on a valid domain (or localhost).';
    }
    if (err.name === 'NotSupportedError') {
      return 'This browser or device does not support passkeys.';
    }
    return err.message || fallback;
  }

  if (err instanceof Error) {
    if (err.name === 'NotAllowedError' || err.name === 'AbortError') {
      return 'Passkey prompt was cancelled or timed out. Please try again.';
    }
    if (err.name === 'InvalidStateError') {
      return 'This device already has a passkey registered for this Terminal.';
    }
    if (err.name === 'SecurityError') {
      return 'Passkeys require HTTPS on a valid domain (or localhost).';
    }
    return err.message || fallback;
  }

  return fallback;
}
