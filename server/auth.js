import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');

export const SESSION_COOKIE_NAME = 'wt_session';
export const CHALLENGE_COOKIE_NAME = 'wt_challenge';

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const INVITE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ACTIVE_CHALLENGES = 500;
// Standard widely-supported WebAuthn COSE algorithms: ES256 (-7), EdDSA (-8), RS256 (-257)
const SUPPORTED_ALGORITHM_IDS = [-7, -8, -257];

// 32-character unambiguous alphabet (no 0/O, 1/I/L) -> 5 bits per char, zero modulo bias
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function resolveDataDir(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  if (process.env.DATA_DIR && process.env.DATA_DIR.trim()) {
    return path.resolve(process.env.DATA_DIR.trim());
  }
  return DEFAULT_DATA_DIR;
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateSetupCode() {
  const bytes = crypto.randomBytes(16);
  let chars = '';
  for (let i = 0; i < 16; i += 1) {
    chars += CODE_ALPHABET[bytes[i] & 31];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

export function parseCookies(cookieHeader) {
  const result = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return result;
  for (const segment of cookieHeader.split(';')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx === -1) continue;
    const key = segment.slice(0, eqIdx).trim();
    if (!key) continue;
    const rawVal = segment.slice(eqIdx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function extractBearerOrQueryToken(req) {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const q = parsed.searchParams.get('token');
    if (q) return q;
  } catch {
    // ignore malformed URL
  }
  return '';
}

export function isHttpsRequest(req) {
  const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedProto) {
    return forwardedProto === 'https';
  }
  return Boolean(req.secure || req.socket?.encrypted);
}

function extractHostname(hostHeader) {
  const raw = String(hostHeader || 'localhost').split(',')[0].trim();
  if (!raw) return 'localhost';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end !== -1 ? raw.slice(1, end).toLowerCase() : raw.toLowerCase();
  }
  return raw.split(':')[0].toLowerCase();
}

export function isValidWebAuthnRpId(rpId) {
  if (!rpId || typeof rpId !== 'string') return false;
  // IPv4 addresses and IPv6 literals are not valid WebAuthn RP IDs
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rpId)) return false;
  if (rpId.includes(':')) return false;
  return true;
}

export function resolveRpContext(req, overrides = {}) {
  const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = forwardedProto || (isHttpsRequest(req) ? 'https' : 'http');

  const forwardedHost = String(req.headers?.['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const host = forwardedHost || String(req.headers?.host || 'localhost').trim();

  const envRpId = (overrides.rpId ?? process.env.AUTH_RP_ID ?? '').trim();
  const envOrigin = (overrides.origin ?? process.env.AUTH_ORIGIN ?? '').trim().replace(/\/+$/, '');

  const rpId = envRpId || extractHostname(host);
  const origin = envOrigin || `${proto}://${host}`;
  const isValidRpId = isValidWebAuthnRpId(rpId);
  const isSecureOrigin = (origin.startsWith('https://') || rpId === 'localhost') && isValidRpId;

  return { rpId, origin, isValidRpId, isSecureOrigin };
}

function sanitizePasskeyName(name) {
  if (typeof name !== 'string') return '';
  return name.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 64);
}

function buildCookieString(name, value, { maxAge, secure, expires } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'HttpOnly', 'Path=/', 'SameSite=Lax'];
  if (typeof maxAge === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  }
  if (expires) {
    parts.push(`Expires=${expires}`);
  }
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function appendSetCookie(res, cookieStr) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

function parseSessionDays(value) {
  const num = Number(value);
  if (Number.isFinite(num) && num > 0 && num <= 365) {
    return num;
  }
  return 7;
}

export class AuthManager {
  constructor(options = {}) {
    this.dataDir = resolveDataDir(options.dataDir);
    this.authFilePath = path.join(this.dataDir, 'auth.json');
    this.setupCodeFilePath = path.join(this.dataDir, '.setup-code');

    this.authRequired = options.authRequired ?? process.env.AUTH_REQUIRED !== 'false';
    this.apiToken = options.token ?? process.env.TERMINAL_GUI_TOKEN ?? '';
    this.envSetupToken = (options.setupToken ?? process.env.AUTH_SETUP_TOKEN ?? '').trim();
    this.rpIdOverride = options.rpId ?? undefined;
    this.originOverride = options.origin ?? undefined;
    this.sessionDays = parseSessionDays(options.sessionDays ?? process.env.AUTH_SESSION_DAYS ?? 7);

    this.challenges = new Map();
    this._lastDiskSig = null;
    this.bootstrapCode = null;
    this.state = null;

    this._initState();
  }

  _ensureDataDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  _getDiskSignature() {
    try {
      const stat = fs.statSync(this.authFilePath);
      return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    } catch {
      return null;
    }
  }

  _persistState() {
    this._ensureDataDir();
    const tmpPath = `${this.authFilePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const serialized = JSON.stringify(this.state, null, 2) + '\n';
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.authFilePath);
    try {
      fs.chmodSync(this.authFilePath, 0o600);
    } catch {
      // ignore if filesystem does not support chmod
    }
    this._lastDiskSig = this._getDiskSignature();
  }

  _writeSetupCodeFile(code) {
    this._ensureDataDir();
    const tmpPath = `${this.setupCodeFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${code}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.setupCodeFilePath);
    try {
      fs.chmodSync(this.setupCodeFilePath, 0o600);
    } catch {
      // ignore
    }
  }

  _removeSetupCodeFile() {
    try {
      fs.rmSync(this.setupCodeFilePath, { force: true });
    } catch {
      // ignore
    }
  }

  _readSetupCodeFile() {
    try {
      if (fs.existsSync(this.setupCodeFilePath)) {
        const text = fs.readFileSync(this.setupCodeFilePath, 'utf8').trim();
        return text || null;
      }
    } catch {
      // ignore
    }
    return null;
  }

  _normalizeState(raw) {
    const sessionSecret =
      typeof raw?.sessionSecret === 'string' && raw.sessionSecret.length >= 32
        ? raw.sessionSecret
        : crypto.randomBytes(32).toString('hex');

    const passkeys = Array.isArray(raw?.passkeys)
      ? raw.passkeys.filter((p) => p && typeof p.id === 'string' && typeof p.publicKey === 'string')
      : [];

    let setupCode = null;
    if (raw?.setupCode && typeof raw.setupCode.hash === 'string' && raw.setupCode.hash) {
      setupCode = {
        hash: raw.setupCode.hash,
        expiresAt: typeof raw.setupCode.expiresAt === 'string' ? raw.setupCode.expiresAt : null,
      };
    }

    return { sessionSecret, passkeys, setupCode };
  }

  _loadFromDisk() {
    try {
      if (fs.existsSync(this.authFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.authFilePath, 'utf8'));
        this.state = this._normalizeState(raw);
        this._lastDiskSig = this._getDiskSignature();
        return true;
      }
    } catch {
      // fall through to fresh state
    }
    return false;
  }

  _syncFromDisk() {
    const sig = this._getDiskSignature();
    if (sig && sig !== this._lastDiskSig) {
      this._loadFromDisk();
    }
  }

  _isSetupCodeActive(setupCode = this.state?.setupCode) {
    if (!setupCode || typeof setupCode.hash !== 'string' || !setupCode.hash) return false;
    if (!setupCode.expiresAt) return true;
    const expMs = Date.parse(setupCode.expiresAt);
    return Number.isFinite(expMs) && expMs > Date.now();
  }

  _initState() {
    const loaded = this._loadFromDisk();
    let dirty = false;

    if (!loaded) {
      this.state = this._normalizeState({});
      dirty = true;
    }

    if (this.authRequired && this.state.passkeys.length === 0) {
      if (this.envSetupToken) {
        const envHash = sha256Hex(this.envSetupToken);
        if (!this.state.setupCode || this.state.setupCode.hash !== envHash || this.state.setupCode.expiresAt !== null) {
          this.state.setupCode = { hash: envHash, expiresAt: null };
          dirty = true;
        }
        this._writeSetupCodeFile(this.envSetupToken);
        this.bootstrapCode = this.envSetupToken;
      } else if (!this._isSetupCodeActive(this.state.setupCode)) {
        const code = generateSetupCode();
        this.state.setupCode = { hash: sha256Hex(code), expiresAt: null };
        this._writeSetupCodeFile(code);
        this.bootstrapCode = code;
        dirty = true;
      } else {
        // Active setup code already exists on disk from a prior boot before registration
        this.bootstrapCode = this._readSetupCodeFile();
      }
    } else if (this.state.passkeys.length > 0) {
      // Ensure stale bootstrap code file is never left behind once passkeys exist
      this._removeSetupCodeFile();
      this.bootstrapCode = null;
    }

    if (dirty) {
      this._persistState();
    }
  }

  // --- CLI / Admin operations ---

  createInviteCode(ttlMs = INVITE_TTL_MS) {
    this._syncFromDisk();
    const code = generateSetupCode();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    this.state.setupCode = {
      hash: sha256Hex(code),
      expiresAt,
    };
    this._persistState();
    return { code, expiresAt };
  }

  ensureBootstrapCode() {
    this._syncFromDisk();
    if (this.state.passkeys.length > 0) {
      return this.createInviteCode();
    }
    const existingPlain = this._readSetupCodeFile();
    if (existingPlain && this._isSetupCodeActive(this.state.setupCode)) {
      const h = sha256Hex(existingPlain);
      if (timingSafeEqualStr(h, this.state.setupCode.hash)) {
        this.bootstrapCode = existingPlain;
        return { code: existingPlain, expiresAt: this.state.setupCode.expiresAt };
      }
    }
    const code = generateSetupCode();
    this.state.setupCode = { hash: sha256Hex(code), expiresAt: null };
    this._writeSetupCodeFile(code);
    this.bootstrapCode = code;
    this._persistState();
    return { code, expiresAt: null };
  }

  resetAllPasskeys() {
    this._syncFromDisk();
    const code = generateSetupCode();
    this.state = {
      sessionSecret: crypto.randomBytes(32).toString('hex'),
      passkeys: [],
      setupCode: {
        hash: sha256Hex(code),
        expiresAt: null,
      },
    };
    this.challenges.clear();
    this._writeSetupCodeFile(code);
    this.bootstrapCode = code;
    this._persistState();
    return { code, expiresAt: null };
  }

  // --- Setup / Invite code validation ---

  _matchSetupCode(inputCode) {
    if (typeof inputCode !== 'string') return null;
    const trimmed = inputCode.trim();
    if (!trimmed) return null;

    const exactHash = sha256Hex(trimmed);
    const upperHash = sha256Hex(trimmed.toUpperCase());

    // Check active setupCode stored in auth.json
    if (this._isSetupCodeActive(this.state.setupCode)) {
      const storedHash = this.state.setupCode.hash;
      if (timingSafeEqualStr(exactHash, storedHash) || timingSafeEqualStr(upperHash, storedHash)) {
        return { source: 'stored', hash: storedHash };
      }
    }

    // Also allow AUTH_SETUP_TOKEN env var when no passkeys are registered yet
    if (this.state.passkeys.length === 0 && this.envSetupToken) {
      const envHash = sha256Hex(this.envSetupToken);
      if (timingSafeEqualStr(exactHash, envHash)) {
        return { source: 'env', hash: envHash };
      }
    }

    return null;
  }

  // --- Session token signing & verification ---

  createSessionToken({ passkeyId, passkeyName }) {
    this._syncFromDisk();
    const nowSec = Math.floor(Date.now() / 1000);
    const ttlSec = Math.floor(this.sessionDays * 86400);
    const payload = {
      sid: crypto.randomBytes(16).toString('hex'),
      passkeyId,
      passkeyName: passkeyName || 'Passkey',
      iat: nowSec,
      exp: nowSec + ttlSec,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.state.sessionSecret)
      .update(payloadB64)
      .digest('hex');
    return `${payloadB64}.${sig}`;
  }

  verifySessionToken(token) {
    if (typeof token !== 'string' || !token) return null;
    this._syncFromDisk();
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, providedSig] = parts;
    if (!payloadB64 || !providedSig) return null;

    const expectedSig = crypto
      .createHmac('sha256', this.state.sessionSecret)
      .update(payloadB64)
      .digest('hex');
    if (!timingSafeEqualStr(providedSig, expectedSig)) return null;

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return null;
    }

    if (!payload || typeof payload.passkeyId !== 'string' || typeof payload.exp !== 'number') {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp <= nowSec) return null;

    // Crucial: passkey must still exist in auth.json so revoking immediately invalidates sessions
    const passkey = this.state.passkeys.find((p) => p.id === payload.passkeyId);
    if (!passkey) return null;

    return {
      sid: payload.sid,
      passkeyId: passkey.id,
      passkeyName: passkey.name,
      iat: payload.iat,
      exp: payload.exp,
    };
  }

  setSessionCookie(req, res, { passkeyId, passkeyName }) {
    const token = this.createSessionToken({ passkeyId, passkeyName });
    const maxAge = Math.floor(this.sessionDays * 86400);
    const cookie = buildCookieString(SESSION_COOKIE_NAME, token, {
      maxAge,
      secure: isHttpsRequest(req),
    });
    appendSetCookie(res, cookie);
    return token;
  }

  clearSessionCookie(req, res) {
    const secure = isHttpsRequest(req);
    appendSetCookie(
      res,
      buildCookieString(SESSION_COOKIE_NAME, '', {
        maxAge: 0,
        expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
        secure,
      })
    );
    appendSetCookie(
      res,
      buildCookieString(CHALLENGE_COOKIE_NAME, '', {
        maxAge: 0,
        expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
        secure,
      })
    );
  }

  _setChallengeCookie(req, res, challengeId) {
    const cookie = buildCookieString(CHALLENGE_COOKIE_NAME, challengeId, {
      maxAge: Math.floor(CHALLENGE_TTL_MS / 1000),
      secure: isHttpsRequest(req),
    });
    appendSetCookie(res, cookie);
  }

  _clearChallengeCookie(req, res) {
    appendSetCookie(
      res,
      buildCookieString(CHALLENGE_COOKIE_NAME, '', {
        maxAge: 0,
        expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
        secure: isHttpsRequest(req),
      })
    );
  }

  // --- Request authentication helpers ---

  getAuthContext(req) {
    this._syncFromDisk();

    // Check valid wt_session cookie
    const cookies = parseCookies(req.headers?.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      const session = this.verifySessionToken(cookies[SESSION_COOKIE_NAME]);
      if (session) {
        return { authenticated: true, method: 'passkey', session };
      }
    }

    // Check optional TERMINAL_GUI_TOKEN (Bearer header or ?token= query param)
    if (this.apiToken) {
      const provided = extractBearerOrQueryToken(req);
      if (provided && timingSafeEqualStr(provided, this.apiToken)) {
        return { authenticated: true, method: 'token', session: null };
      }
    }

    // If AUTH_REQUIRED=false and no TERMINAL_GUI_TOKEN is configured, allow access
    if (!this.authRequired && !this.apiToken) {
      return { authenticated: true, method: 'disabled', session: null };
    }

    return { authenticated: false, method: null, session: null };
  }

  isAuthenticated(req) {
    return this.getAuthContext(req).authenticated;
  }

  getStatus(req) {
    this._syncFromDisk();
    const ctx = this.getAuthContext(req);
    const { rpId, origin, isSecureOrigin } = resolveRpContext(req, {
      rpId: this.rpIdOverride,
      origin: this.originOverride,
    });

    const status = {
      authRequired: this.authRequired,
      authenticated: ctx.authenticated,
      hasPasskeys: this.state.passkeys.length > 0,
      rpId,
      origin,
      isSecureOrigin,
      passkeyCount: this.state.passkeys.length,
    };

    if (ctx.session) {
      status.currentPasskeyId = ctx.session.passkeyId;
      status.currentPasskeyName = ctx.session.passkeyName;
    }

    return status;
  }

  // --- Challenge store ---

  _pruneChallenges() {
    const now = Date.now();
    for (const [id, entry] of this.challenges.entries()) {
      if (entry.expiresAt <= now) {
        this.challenges.delete(id);
      }
    }
    if (this.challenges.size >= MAX_ACTIVE_CHALLENGES) {
      // Evict oldest entry
      const oldestKey = this.challenges.keys().next().value;
      if (oldestKey) this.challenges.delete(oldestKey);
    }
  }

  _storeChallenge(record) {
    this._pruneChallenges();
    const challengeId = crypto.randomBytes(24).toString('base64url');
    this.challenges.set(challengeId, {
      ...record,
      createdAt: Date.now(),
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });
    return challengeId;
  }

  _consumeChallenge(req, bodyChallengeId, expectedType) {
    const cookies = parseCookies(req.headers?.cookie);
    const challengeId =
      (typeof bodyChallengeId === 'string' && bodyChallengeId.trim()) ||
      cookies[CHALLENGE_COOKIE_NAME] ||
      '';
    if (!challengeId) return null;

    const record = this.challenges.get(challengeId);
    if (!record) return null;
    this.challenges.delete(challengeId);

    if (record.expiresAt <= Date.now()) return null;
    if (expectedType && record.type !== expectedType) return null;
    return record;
  }

  // --- WebAuthn Registration ---

  async startRegistration(req, res, { setupCode, name } = {}) {
    this._syncFromDisk();
    const hasPasskeys = this.state.passkeys.length > 0;
    let authorizedBy = null;
    let matchedSetup = null;

    if (!hasPasskeys) {
      matchedSetup = this._matchSetupCode(setupCode);
      if (!matchedSetup) {
        throw Object.assign(new Error('Invalid or expired setup code'), { statusCode: 403 });
      }
      authorizedBy = 'setupCode';
    } else {
      const ctx = this.getAuthContext(req);
      if (ctx.authenticated) {
        authorizedBy = 'session';
      } else {
        matchedSetup = this._matchSetupCode(setupCode);
        if (matchedSetup) {
          authorizedBy = 'setupCode';
        } else {
          throw Object.assign(new Error('Authentication or invite code required'), { statusCode: 401 });
        }
      }
    }

    const { rpId, origin } = resolveRpContext(req, {
      rpId: this.rpIdOverride,
      origin: this.originOverride,
    });

    const options = await generateRegistrationOptions({
      rpName: 'Web-Terminal',
      rpID: rpId,
      userName: 'admin',
      userDisplayName: 'Terminal Admin',
      attestationType: 'none',
      excludeCredentials: this.state.passkeys.map((pk) => ({
        id: pk.id,
        ...(Array.isArray(pk.transports) && pk.transports.length > 0
          ? { transports: pk.transports }
          : {}),
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
      supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
    });

    const challengeId = this._storeChallenge({
      type: 'register',
      challenge: options.challenge,
      rpId,
      origin,
      authorizedBy,
      setupCodeSource: matchedSetup?.source || null,
      setupCodeHash: matchedSetup?.hash || null,
      name: sanitizePasskeyName(name),
    });

    this._setChallengeCookie(req, res, challengeId);
    return { options, challengeId };
  }

  async finishRegistration(req, res, { response, challengeId, name } = {}) {
    if (!response || typeof response !== 'object') {
      throw Object.assign(new Error('Missing WebAuthn registration response'), { statusCode: 400 });
    }

    const record = this._consumeChallenge(req, challengeId, 'register');
    this._clearChallengeCookie(req, res);
    if (!record) {
      throw Object.assign(new Error('Invalid or expired registration challenge'), { statusCode: 400 });
    }

    this._syncFromDisk();

    // Re-verify authorization at completion time to prevent race conditions
    if (record.authorizedBy === 'session') {
      if (!this.isAuthenticated(req)) {
        throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      }
    } else if (record.authorizedBy === 'setupCode') {
      const stillValidStored =
        this._isSetupCodeActive(this.state.setupCode) &&
        timingSafeEqualStr(record.setupCodeHash || '', this.state.setupCode.hash);
      const stillValidEnv =
        record.setupCodeSource === 'env' &&
        this.state.passkeys.length === 0 &&
        this.envSetupToken &&
        timingSafeEqualStr(record.setupCodeHash || '', sha256Hex(this.envSetupToken));
      if (!stillValidStored && !stillValidEnv) {
        throw Object.assign(new Error('Invalid or expired setup code'), { statusCode: 403 });
      }
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: record.challenge,
        expectedOrigin: record.origin,
        expectedRPID: record.rpId,
        requireUserVerification: false,
        supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
      });
    } catch (err) {
      throw Object.assign(new Error(err?.message || 'Passkey registration verification failed'), {
        statusCode: 400,
      });
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw Object.assign(new Error('Passkey registration verification failed'), { statusCode: 400 });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    if (this.state.passkeys.some((p) => p.id === credential.id)) {
      throw Object.assign(new Error('This passkey is already registered'), { statusCode: 409 });
    }

    const nowIso = new Date().toISOString();
    const chosenName =
      sanitizePasskeyName(name) || record.name || `Passkey ${this.state.passkeys.length + 1}`;
    const transports = Array.isArray(credential.transports)
      ? credential.transports
      : Array.isArray(response?.response?.transports)
        ? response.response.transports
        : [];

    const newPasskey = {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter ?? 0,
      transports,
      deviceType: credentialDeviceType || 'singleDevice',
      backedUp: Boolean(credentialBackedUp),
      name: chosenName,
      createdAt: nowIso,
      lastUsedAt: nowIso,
    };

    this.state.passkeys.push(newPasskey);

    // Consume one-time setup/invite code and clean up plaintext bootstrap file
    if (record.authorizedBy === 'setupCode') {
      this.state.setupCode = null;
      this.bootstrapCode = null;
    }
    this._removeSetupCodeFile();
    this._persistState();

    // Set session cookie when registering from unauthenticated flow (first setup or invite code).
    // When an already-authenticated user adds a backup passkey, keep their current passkey session intact
    // so revoking the backup passkey won't accidentally log them out!
    const existingCtx = this.getAuthContext(req);
    if (!existingCtx.session) {
      this.setSessionCookie(req, res, {
        passkeyId: newPasskey.id,
        passkeyName: newPasskey.name,
      });
    }

    return {
      ok: true,
      passkey: {
        id: newPasskey.id,
        name: newPasskey.name,
        createdAt: newPasskey.createdAt,
        lastUsedAt: newPasskey.lastUsedAt,
        deviceType: newPasskey.deviceType,
        backedUp: newPasskey.backedUp,
      },
    };
  }

  // --- WebAuthn Authentication (Login) ---

  async startLogin(req, res) {
    this._syncFromDisk();
    if (this.state.passkeys.length === 0) {
      throw Object.assign(new Error('No passkeys registered yet'), { statusCode: 400 });
    }

    const { rpId, origin } = resolveRpContext(req, {
      rpId: this.rpIdOverride,
      origin: this.originOverride,
    });

    const options = await generateAuthenticationOptions({
      rpID: rpId,
      allowCredentials: this.state.passkeys.map((pk) => ({
        id: pk.id,
        ...(Array.isArray(pk.transports) && pk.transports.length > 0
          ? { transports: pk.transports }
          : {}),
      })),
      userVerification: 'preferred',
    });

    const challengeId = this._storeChallenge({
      type: 'login',
      challenge: options.challenge,
      rpId,
      origin,
    });

    this._setChallengeCookie(req, res, challengeId);
    return { options, challengeId };
  }

  async finishLogin(req, res, { response, challengeId } = {}) {
    if (!response || typeof response !== 'object') {
      throw Object.assign(new Error('Missing WebAuthn authentication response'), { statusCode: 400 });
    }

    const record = this._consumeChallenge(req, challengeId, 'login');
    this._clearChallengeCookie(req, res);
    if (!record) {
      throw Object.assign(new Error('Invalid or expired authentication challenge'), { statusCode: 400 });
    }

    this._syncFromDisk();
    const credentialId = response.id || response.rawId;
    const passkey = this.state.passkeys.find((p) => p.id === credentialId);
    if (!passkey) {
      throw Object.assign(new Error('Unknown passkey credential'), { statusCode: 401 });
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: record.challenge,
        expectedOrigin: record.origin,
        expectedRPID: record.rpId,
        credential: {
          id: passkey.id,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter ?? 0,
          transports: passkey.transports,
        },
        requireUserVerification: false,
      });
    } catch (err) {
      throw Object.assign(new Error(err?.message || 'Passkey verification failed'), { statusCode: 401 });
    }

    if (!verification.verified) {
      throw Object.assign(new Error('Passkey verification failed'), { statusCode: 401 });
    }

    passkey.counter = verification.authenticationInfo.newCounter;
    passkey.lastUsedAt = new Date().toISOString();
    if (verification.authenticationInfo.credentialDeviceType) {
      passkey.deviceType = verification.authenticationInfo.credentialDeviceType;
    }
    if (typeof verification.authenticationInfo.credentialBackedUp === 'boolean') {
      passkey.backedUp = verification.authenticationInfo.credentialBackedUp;
    }
    this._persistState();

    this.setSessionCookie(req, res, {
      passkeyId: passkey.id,
      passkeyName: passkey.name,
    });

    return {
      ok: true,
      passkey: {
        id: passkey.id,
        name: passkey.name,
      },
    };
  }

  // --- Passkey Management ---

  listPasskeys() {
    this._syncFromDisk();
    return this.state.passkeys.map((pk) => ({
      id: pk.id,
      name: pk.name,
      createdAt: pk.createdAt,
      lastUsedAt: pk.lastUsedAt,
      deviceType: pk.deviceType || 'singleDevice',
      backedUp: Boolean(pk.backedUp),
      transports: Array.isArray(pk.transports) ? pk.transports : [],
    }));
  }

  deletePasskey(id) {
    this._syncFromDisk();
    if (this.state.passkeys.length <= 1) {
      throw Object.assign(new Error('Cannot delete the last remaining passkey'), { statusCode: 400 });
    }
    const idx = this.state.passkeys.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw Object.assign(new Error('Passkey not found'), { statusCode: 404 });
    }
    this.state.passkeys.splice(idx, 1);
    this._persistState();
    return true;
  }

  getSummary() {
    this._syncFromDisk();
    return {
      dataDir: this.dataDir,
      authFilePath: this.authFilePath,
      passkeyCount: this.state.passkeys.length,
      passkeys: this.listPasskeys(),
      hasActiveSetupCode: this._isSetupCodeActive(this.state.setupCode),
      setupCodeExpiresAt: this.state.setupCode?.expiresAt ?? null,
    };
  }
}
