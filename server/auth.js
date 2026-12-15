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
export const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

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

export function validateUsername(username) {
  if (typeof username !== 'string') {
    throw Object.assign(
      new Error('Username is required (2-32 chars: lowercase letters, digits, -, _)'),
      { statusCode: 400 }
    );
  }
  const normalized = username.trim().toLowerCase();
  if (!USERNAME_RE.test(normalized)) {
    throw Object.assign(
      new Error('Invalid username (2-32 chars, must start with a-z/0-9, allowed: a-z, 0-9, -, _)'),
      { statusCode: 400 }
    );
  }
  return normalized;
}

export function validateRole(role, fallback = 'member') {
  if (role === undefined || role === null || role === '') return fallback;
  if (role !== 'admin' && role !== 'member') {
    throw Object.assign(new Error('Invalid role (must be "admin" or "member")'), {
      statusCode: 400,
    });
  }
  return role;
}

function sanitizeDisplayName(name, fallback = '') {
  if (typeof name !== 'string') return fallback;
  const cleaned = name.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 64);
  return cleaned || fallback;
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

function toPublicCurrentUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}

function toPublicInvite(inv) {
  return {
    id: inv.id,
    type: inv.type,
    username: inv.username,
    displayName: inv.displayName,
    role: inv.role,
    createdAt: inv.createdAt,
    expiresAt: inv.expiresAt,
  };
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

  _isInviteActive(inv) {
    if (!inv || typeof inv.codeHash !== 'string' || !inv.codeHash) return false;
    if (!inv.expiresAt) return true;
    const expMs = Date.parse(inv.expiresAt);
    return Number.isFinite(expMs) && expMs > Date.now();
  }

  _pruneExpiredInvites() {
    if (!Array.isArray(this.state?.invites)) {
      this.state.invites = [];
      return;
    }
    this.state.invites = this.state.invites.filter((inv) => this._isInviteActive(inv));
  }

  _normalizeState(raw) {
    const nowIso = new Date().toISOString();
    const sessionSecret =
      typeof raw?.sessionSecret === 'string' && raw.sessionSecret.length >= 32
        ? raw.sessionSecret
        : crypto.randomBytes(32).toString('hex');

    const rawPasskeys = Array.isArray(raw?.passkeys)
      ? raw.passkeys.filter((p) => p && typeof p.id === 'string' && typeof p.publicKey === 'string')
      : [];

    const rawUsers = Array.isArray(raw?.users)
      ? raw.users.filter((u) => u && typeof u.id === 'string' && typeof u.username === 'string')
      : [];

    let migrated = false;
    const users = rawUsers.map((u) => ({
      id: u.id,
      username: String(u.username).trim().toLowerCase(),
      displayName: sanitizeDisplayName(u.displayName, u.username),
      role: u.role === 'admin' ? 'admin' : 'member',
      disabled: Boolean(u.disabled),
      createdAt: typeof u.createdAt === 'string' ? u.createdAt : nowIso,
      lastLoginAt: typeof u.lastLoginAt === 'string' ? u.lastLoginAt : null,
    }));

    // Seamless v1 -> v2 auto-migration: if passkeys exist with no users, create primary 'admin' user
    if (users.length === 0 && rawPasskeys.length > 0) {
      const earliest = rawPasskeys
        .map((p) => p.createdAt)
        .filter((d) => typeof d === 'string')
        .sort()[0];
      users.push({
        id: 'admin',
        username: 'admin',
        displayName: 'Admin',
        role: 'admin',
        disabled: false,
        createdAt: earliest || nowIso,
        lastLoginAt: null,
      });
      migrated = true;
    }

    const userIds = new Set(users.map((u) => u.id));
    const defaultUserId = userIds.has('admin') ? 'admin' : users[0]?.id || 'admin';

    const passkeys = rawPasskeys.map((pk) => {
      const assignedUserId =
        typeof pk.userId === 'string' && userIds.has(pk.userId) ? pk.userId : defaultUserId;
      if (pk.userId !== assignedUserId) {
        migrated = true;
      }
      return {
        ...pk,
        userId: assignedUserId,
      };
    });

    const rawInvites = Array.isArray(raw?.invites) ? raw.invites : [];
    const invites = rawInvites
      .filter((inv) => inv && typeof inv.id === 'string' && typeof inv.codeHash === 'string')
      .map((inv) => ({
        id: inv.id,
        codeHash: inv.codeHash,
        type: inv.type === 'device' ? 'device' : 'user',
        targetUserId: typeof inv.targetUserId === 'string' ? inv.targetUserId : null,
        username: typeof inv.username === 'string' ? inv.username.trim().toLowerCase() : null,
        displayName: typeof inv.displayName === 'string' ? inv.displayName : null,
        role: inv.role === 'admin' ? 'admin' : 'member',
        createdBy: typeof inv.createdBy === 'string' ? inv.createdBy : 'admin',
        createdAt: typeof inv.createdAt === 'string' ? inv.createdAt : nowIso,
        expiresAt: typeof inv.expiresAt === 'string' ? inv.expiresAt : null,
      }));

    let setupCode = null;
    if (raw?.setupCode && typeof raw.setupCode.hash === 'string' && raw.setupCode.hash) {
      setupCode = {
        hash: raw.setupCode.hash,
        expiresAt: typeof raw.setupCode.expiresAt === 'string' ? raw.setupCode.expiresAt : null,
      };
    }

    if (raw?.version !== 2 && (users.length > 0 || passkeys.length > 0)) {
      migrated = true;
    }

    return {
      state: {
        version: 2,
        sessionSecret,
        users,
        passkeys,
        invites,
        setupCode,
      },
      migrated,
    };
  }

  _loadFromDisk() {
    try {
      if (fs.existsSync(this.authFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.authFilePath, 'utf8'));
        const { state, migrated } = this._normalizeState(raw);
        this.state = state;
        this._lastDiskSig = this._getDiskSignature();
        return { loaded: true, migrated };
      }
    } catch {
      // fall through to fresh state
    }
    return { loaded: false, migrated: false };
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

  _ensurePrimaryAdminUser(nowIso = new Date().toISOString()) {
    let admin = this.state.users.find((u) => u.id === 'admin');
    if (!admin) {
      admin = this.state.users.find((u) => u.role === 'admin');
    }
    if (!admin) {
      admin = {
        id: 'admin',
        username: 'admin',
        displayName: 'Admin',
        role: 'admin',
        disabled: false,
        createdAt: nowIso,
        lastLoginAt: null,
      };
      this.state.users.unshift(admin);
    }
    return admin;
  }

  _getSyntheticAdminUser() {
    const existingAdmin = this.state?.users?.find((u) => u.role === 'admin' && !u.disabled);
    if (existingAdmin) {
      return toPublicCurrentUser(existingAdmin);
    }
    return {
      id: 'admin',
      username: 'admin',
      displayName: 'Admin',
      role: 'admin',
    };
  }

  _initState() {
    const { loaded, migrated } = this._loadFromDisk();
    let dirty = migrated;

    if (!loaded) {
      this.state = this._normalizeState({}).state;
      dirty = true;
    }

    if (this.authRequired && this.state.passkeys.length === 0) {
      if (this.envSetupToken) {
        const envHash = sha256Hex(this.envSetupToken);
        if (
          !this.state.setupCode ||
          this.state.setupCode.hash !== envHash ||
          this.state.setupCode.expiresAt !== null
        ) {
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

  // --- CLI / Admin invite & reset operations ---

  createDeviceInvite(userId, ttlMs = INVITE_TTL_MS) {
    this._syncFromDisk();
    this._pruneExpiredInvites();

    let targetUser = userId ? this.state.users.find((u) => u.id === userId) : null;
    if (!targetUser) {
      targetUser = this.state.users.find((u) => u.role === 'admin' && !u.disabled) || null;
    }

    const code = generateSetupCode();
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    if (!targetUser) {
      // Legacy fallback when zero users exist yet
      this.state.setupCode = {
        hash: sha256Hex(code),
        expiresAt,
      };
      this._persistState();
      return { code, expiresAt };
    }

    if (targetUser.disabled) {
      throw Object.assign(new Error('Cannot create invite for a disabled user'), {
        statusCode: 403,
      });
    }

    const invite = {
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      codeHash: sha256Hex(code),
      type: 'device',
      targetUserId: targetUser.id,
      username: targetUser.username,
      displayName: targetUser.displayName,
      role: targetUser.role,
      createdBy: targetUser.id,
      createdAt: nowIso,
      expiresAt,
    };
    this.state.invites.push(invite);
    this._persistState();
    return { code, expiresAt, inviteId: invite.id };
  }

  createInviteCode(ttlMs = INVITE_TTL_MS, userId = null) {
    return this.createDeviceInvite(userId, ttlMs);
  }

  createUserInvite({
    createdBy = 'admin',
    username,
    displayName,
    role = 'member',
    expiresInHours = 24,
  } = {}) {
    this._syncFromDisk();
    this._pruneExpiredInvites();

    const cleanUsername = validateUsername(username);
    const cleanRole = validateRole(role, 'member');
    const cleanDisplayName = sanitizeDisplayName(displayName, cleanUsername);

    const hoursNum = Number(expiresInHours);
    const clampedHours = Number.isFinite(hoursNum)
      ? Math.max(1, Math.min(720, hoursNum))
      : 24;

    if (this.state.users.some((u) => u.username === cleanUsername)) {
      throw Object.assign(new Error(`Username "${cleanUsername}" already exists`), {
        statusCode: 409,
      });
    }
    if (
      this.state.invites.some(
        (inv) => inv.type === 'user' && inv.username === cleanUsername && this._isInviteActive(inv)
      )
    ) {
      throw Object.assign(
        new Error(`An active invite for username "${cleanUsername}" already exists`),
        { statusCode: 409 }
      );
    }

    const code = generateSetupCode();
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + clampedHours * 3600 * 1000).toISOString();

    const invite = {
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      codeHash: sha256Hex(code),
      type: 'user',
      targetUserId: null,
      username: cleanUsername,
      displayName: cleanDisplayName,
      role: cleanRole,
      createdBy: createdBy || 'admin',
      createdAt: nowIso,
      expiresAt,
    };

    this.state.invites.push(invite);
    this._persistState();

    return {
      invite: toPublicInvite(invite),
      code,
    };
  }

  listPendingInvites() {
    this._syncFromDisk();
    return this.state.invites
      .filter((inv) => inv.type === 'user' && this._isInviteActive(inv))
      .map(toPublicInvite);
  }

  revokeInvite(inviteId) {
    this._syncFromDisk();
    const idx = this.state.invites.findIndex((inv) => inv.id === inviteId);
    if (idx === -1) {
      throw Object.assign(new Error('Invite not found'), { statusCode: 404 });
    }
    this.state.invites.splice(idx, 1);
    this._persistState();
    return true;
  }

  getInviteInfo(code) {
    this._syncFromDisk();
    const match = this._matchRegistrationCode(code);
    if (!match) return { valid: false };
    if (match.kind === 'userInvite' || match.kind === 'deviceInvite') {
      return {
        valid: true,
        type: match.invite.type,
        username: match.invite.username,
        displayName: match.invite.displayName,
        role: match.invite.role,
        expiresAt: match.invite.expiresAt,
      };
    }
    return {
      valid: true,
      type: 'bootstrap',
      username: 'admin',
      displayName: 'Admin',
      role: 'admin',
      expiresAt: this.state.setupCode?.expiresAt ?? null,
    };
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
      version: 2,
      sessionSecret: crypto.randomBytes(32).toString('hex'),
      users: [],
      passkeys: [],
      invites: [],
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

  // --- User Management ---

  _countActiveAdmins(excludeUserId = null) {
    return this.state.users.filter(
      (u) => u.role === 'admin' && !u.disabled && u.id !== excludeUserId
    ).length;
  }

  _countUserPasskeys(userId) {
    return this.state.passkeys.filter((p) => p.userId === userId).length;
  }

  _formatAdminUser(user) {
    const userPasskeys = this.state.passkeys.filter((p) => p.userId === user.id);
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      disabled: Boolean(user.disabled),
      passkeyCount: userPasskeys.length,
      passkeys: userPasskeys.map((pk) => ({
        id: pk.id,
        name: pk.name,
        createdAt: pk.createdAt,
        lastUsedAt: pk.lastUsedAt ?? null,
      })),
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt ?? null,
    };
  }

  listUsers() {
    this._syncFromDisk();
    return this.state.users.map((u) => this._formatAdminUser(u));
  }

  getUserById(userId) {
    this._syncFromDisk();
    const user = this.state.users.find((u) => u.id === userId);
    return user ? this._formatAdminUser(user) : null;
  }

  updateUser(userId, { displayName, role, disabled } = {}) {
    this._syncFromDisk();
    const user = this.state.users.find((u) => u.id === userId);
    if (!user) {
      throw Object.assign(new Error('User not found'), { statusCode: 404 });
    }

    const nextRole = role !== undefined ? validateRole(role) : user.role;
    const nextDisabled = disabled !== undefined ? Boolean(disabled) : user.disabled;

    if (user.role === 'admin' && !user.disabled && (nextRole !== 'admin' || nextDisabled)) {
      if (this._countActiveAdmins(user.id) === 0) {
        throw Object.assign(new Error('Cannot disable or demote the last active admin'), {
          statusCode: 400,
        });
      }
    }

    if (displayName !== undefined) {
      user.displayName = sanitizeDisplayName(displayName, user.username);
    }
    user.role = nextRole;
    user.disabled = nextDisabled;

    this._persistState();
    return this._formatAdminUser(user);
  }

  deleteUser(userId) {
    this._syncFromDisk();
    const idx = this.state.users.findIndex((u) => u.id === userId);
    if (idx === -1) {
      throw Object.assign(new Error('User not found'), { statusCode: 404 });
    }
    const user = this.state.users[idx];
    if (user.role === 'admin' && !user.disabled && this._countActiveAdmins(user.id) === 0) {
      throw Object.assign(new Error('Cannot delete the last active admin'), { statusCode: 400 });
    }

    this.state.users.splice(idx, 1);
    this.state.passkeys = this.state.passkeys.filter((p) => p.userId !== userId);
    this.state.invites = this.state.invites.filter((inv) => inv.targetUserId !== userId);
    this._persistState();
    return { deletedUser: user };
  }

  assignPasskeyToUser(passkeyId, { username, displayName, role = 'member' } = {}) {
    this._syncFromDisk();
    const passkey = this.state.passkeys.find((p) => p.id === passkeyId);
    if (!passkey) {
      throw Object.assign(new Error('Passkey not found'), { statusCode: 404 });
    }

    const cleanUsername = validateUsername(username);
    const cleanRole = validateRole(role, 'member');

    let targetUser = this.state.users.find((u) => u.username === cleanUsername);
    const targetWillBeActiveAdmin = targetUser
      ? targetUser.role === 'admin' && !targetUser.disabled
      : cleanRole === 'admin';

    const currentOwner = this.state.users.find((u) => u.id === passkey.userId);
    const currentIsActiveAdmin = Boolean(
      currentOwner && currentOwner.role === 'admin' && !currentOwner.disabled
    );

    if (currentIsActiveAdmin && !targetWillBeActiveAdmin) {
      // Ensure at least one other passkey still belongs to an active admin
      const activeAdminIds = new Set(
        this.state.users.filter((u) => u.role === 'admin' && !u.disabled).map((u) => u.id)
      );
      const otherAdminPasskeyExists = this.state.passkeys.some(
        (p) => p.id !== passkey.id && activeAdminIds.has(p.userId)
      );
      if (!otherAdminPasskeyExists) {
        throw Object.assign(
          new Error('Cannot reassign the last remaining passkey of an active admin'),
          { statusCode: 400 }
        );
      }
    }

    const nowIso = new Date().toISOString();
    if (!targetUser) {
      const defaultDisplay =
        cleanUsername.charAt(0).toUpperCase() + cleanUsername.slice(1);
      targetUser = {
        id: `usr_${crypto.randomBytes(6).toString('hex')}`,
        username: cleanUsername,
        displayName: sanitizeDisplayName(displayName, defaultDisplay),
        role: cleanRole,
        disabled: false,
        createdAt: nowIso,
        lastLoginAt: passkey.lastUsedAt || null,
      };
      this.state.users.push(targetUser);
    } else if (displayName !== undefined) {
      targetUser.displayName = sanitizeDisplayName(displayName, targetUser.displayName);
    }

    passkey.userId = targetUser.id;
    this._persistState();

    const movedFromAnotherUser = Boolean(currentOwner && currentOwner.id !== targetUser.id);
    const previousUser = movedFromAnotherUser ? this._formatAdminUser(currentOwner) : null;
    const previousUserRemainingPasskeys = movedFromAnotherUser
      ? this._countUserPasskeys(currentOwner.id)
      : null;

    return {
      user: this._formatAdminUser(targetUser),
      passkey: {
        id: passkey.id,
        userId: passkey.userId,
        name: passkey.name,
        createdAt: passkey.createdAt,
        lastUsedAt: passkey.lastUsedAt,
      },
      previousUser,
      previousUserRemainingPasskeys,
    };
  }

  getActiveSandboxedUsernames() {
    this._syncFromDisk();
    const active = new Set();
    for (const user of this.state.users) {
      if (user.role === 'member' && !user.disabled && this._countUserPasskeys(user.id) > 0) {
        active.add(user.username);
      }
    }
    return active;
  }

  // --- Setup / Invite code validation ---

  _matchRegistrationCode(inputCode) {
    if (typeof inputCode !== 'string') return null;
    const trimmed = inputCode.trim();
    if (!trimmed) return null;

    const exactHash = sha256Hex(trimmed);
    const upperHash = sha256Hex(trimmed.toUpperCase());

    // 1. Check active user/device invites
    for (const inv of this.state.invites || []) {
      if (!this._isInviteActive(inv)) continue;
      if (
        timingSafeEqualStr(exactHash, inv.codeHash) ||
        timingSafeEqualStr(upperHash, inv.codeHash)
      ) {
        return {
          kind: inv.type === 'device' ? 'deviceInvite' : 'userInvite',
          invite: inv,
          hash: inv.codeHash,
        };
      }
    }

    // 2. Check active setupCode stored in auth.json
    if (this._isSetupCodeActive(this.state.setupCode)) {
      const storedHash = this.state.setupCode.hash;
      if (
        timingSafeEqualStr(exactHash, storedHash) ||
        timingSafeEqualStr(upperHash, storedHash)
      ) {
        return { kind: 'setupCode', source: 'stored', hash: storedHash };
      }
    }

    // 3. Allow AUTH_SETUP_TOKEN env var when no passkeys are registered yet
    if (this.state.passkeys.length === 0 && this.envSetupToken) {
      const envHash = sha256Hex(this.envSetupToken);
      if (timingSafeEqualStr(exactHash, envHash)) {
        return { kind: 'setupCode', source: 'env', hash: envHash };
      }
    }

    return null;
  }

  // --- Session token signing & verification ---

  createSessionToken({ passkeyId, passkeyName, userId }) {
    this._syncFromDisk();
    const nowSec = Math.floor(Date.now() / 1000);
    const ttlSec = Math.floor(this.sessionDays * 86400);
    const payload = {
      sid: crypto.randomBytes(16).toString('hex'),
      passkeyId,
      passkeyName: passkeyName || 'Passkey',
      ...(userId ? { userId } : {}),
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

    // Crucial: passkey must still exist AND its owning user must exist & not be disabled
    const passkey = this.state.passkeys.find((p) => p.id === payload.passkeyId);
    if (!passkey) return null;

    const user = this.state.users.find((u) => u.id === passkey.userId);
    if (!user || user.disabled) return null;

    return {
      sid: payload.sid,
      passkeyId: passkey.id,
      passkeyName: passkey.name,
      userId: user.id,
      user: toPublicCurrentUser(user),
      iat: payload.iat,
      exp: payload.exp,
    };
  }

  setSessionCookie(req, res, { passkeyId, passkeyName, userId }) {
    const token = this.createSessionToken({ passkeyId, passkeyName, userId });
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
        return { authenticated: true, method: 'passkey', session, user: session.user };
      }
    }

    // Check optional TERMINAL_GUI_TOKEN (Bearer header or ?token= query param)
    if (this.apiToken) {
      const provided = extractBearerOrQueryToken(req);
      if (provided && timingSafeEqualStr(provided, this.apiToken)) {
        return {
          authenticated: true,
          method: 'token',
          session: null,
          user: this._getSyntheticAdminUser(),
        };
      }
    }

    // If AUTH_REQUIRED=false and no TERMINAL_GUI_TOKEN is configured, allow access as admin
    if (!this.authRequired && !this.apiToken) {
      return {
        authenticated: true,
        method: 'disabled',
        session: null,
        user: this._getSyntheticAdminUser(),
      };
    }

    return { authenticated: false, method: null, session: null, user: null };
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
      multiUser: true,
      currentUser: ctx.authenticated ? ctx.user : null,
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

  async startRegistration(req, res, { setupCode, name, newUser } = {}) {
    this._syncFromDisk();
    this._pruneExpiredInvites();

    const hasPasskeys = this.state.passkeys.length > 0;
    const ctx = this.getAuthContext(req);
    const matchedCode = this._matchRegistrationCode(setupCode);

    let authorizedBy = null;
    let mode = null;
    let newUserSpec = null;
    let targetUserId = null;
    let targetUserName = 'admin';
    let targetDisplayName = 'Terminal Admin';
    let inviteId = null;
    let invitePreview = null;

    if (newUser !== undefined && newUser !== null) {
      if (!ctx.authenticated || !ctx.user) {
        throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      }
      if (ctx.user.role !== 'admin') {
        throw Object.assign(new Error('Admin privileges required to create a new user'), {
          statusCode: 403,
        });
      }
      if (typeof newUser !== 'object') {
        throw Object.assign(new Error('Invalid newUser payload'), { statusCode: 400 });
      }
      const cleanUsername = validateUsername(newUser.username);
      const cleanRole = validateRole(newUser.role, 'member');
      const cleanDisplayName = sanitizeDisplayName(newUser.displayName, cleanUsername);

      if (this.state.users.some((u) => u.username === cleanUsername)) {
        throw Object.assign(new Error(`Username "${cleanUsername}" already exists`), {
          statusCode: 409,
        });
      }
      if (
        this.state.invites.some(
          (inv) => inv.type === 'user' && inv.username === cleanUsername && this._isInviteActive(inv)
        )
      ) {
        throw Object.assign(
          new Error(`An active invite for username "${cleanUsername}" already exists`),
          { statusCode: 409 }
        );
      }

      authorizedBy = 'adminCreateUser';
      mode = 'admin-create-user';
      newUserSpec = {
        username: cleanUsername,
        displayName: cleanDisplayName,
        role: cleanRole,
      };
      targetUserId = ctx.user.id;
      targetUserName = cleanUsername;
      targetDisplayName = cleanDisplayName;
    } else if (matchedCode?.kind === 'userInvite') {
      authorizedBy = 'userInvite';
      inviteId = matchedCode.invite.id;
      targetUserName = matchedCode.invite.username;
      targetDisplayName = matchedCode.invite.displayName || matchedCode.invite.username;
      invitePreview = {
        type: 'user',
        username: matchedCode.invite.username,
        displayName: targetDisplayName,
        role: matchedCode.invite.role,
      };
    } else if (matchedCode?.kind === 'deviceInvite') {
      const targetUser = this.state.users.find((u) => u.id === matchedCode.invite.targetUserId);
      if (!targetUser || targetUser.disabled) {
        throw Object.assign(new Error('Target user for this invite is unavailable'), {
          statusCode: 403,
        });
      }
      authorizedBy = 'deviceInvite';
      inviteId = matchedCode.invite.id;
      targetUserId = targetUser.id;
      targetUserName = targetUser.username;
      targetDisplayName = targetUser.displayName;
      invitePreview = {
        type: 'device',
        username: targetUser.username,
        displayName: targetUser.displayName,
        role: targetUser.role,
      };
    } else if (!hasPasskeys) {
      if (!matchedCode || matchedCode.kind !== 'setupCode') {
        throw Object.assign(new Error('Invalid or expired setup code'), { statusCode: 403 });
      }
      authorizedBy = 'setupCode';
      targetUserId = 'admin';
      targetUserName = 'admin';
      targetDisplayName = 'Terminal Admin';
    } else if (ctx.authenticated && ctx.user) {
      authorizedBy = 'session';
      targetUserId = ctx.user.id;
      targetUserName = ctx.user.username;
      targetDisplayName = ctx.user.displayName;
    } else if (matchedCode?.kind === 'setupCode') {
      authorizedBy = 'setupCode';
      targetUserId = 'admin';
      targetUserName = 'admin';
      targetDisplayName = 'Terminal Admin';
    } else {
      throw Object.assign(new Error('Authentication or invite code required'), { statusCode: 401 });
    }

    const { rpId, origin } = resolveRpContext(req, {
      rpId: this.rpIdOverride,
      origin: this.originOverride,
    });

    const excludeList =
      authorizedBy === 'userInvite' || mode === 'admin-create-user'
        ? this.state.passkeys
        : this.state.passkeys.filter((pk) => !targetUserId || pk.userId === targetUserId);

    const options = await generateRegistrationOptions({
      rpName: 'Web-Terminal',
      rpID: rpId,
      userName: targetUserName,
      userDisplayName: targetDisplayName,
      attestationType: 'none',
      excludeCredentials: excludeList.map((pk) => ({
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
      mode,
      newUser: newUserSpec,
      targetUserId,
      inviteId,
      setupCodeSource: matchedCode?.source || null,
      setupCodeHash: matchedCode?.hash || null,
      name: sanitizePasskeyName(name),
    });

    this._setChallengeCookie(req, res, challengeId);
    return {
      options,
      challengeId,
      ...(invitePreview ? { invitePreview } : {}),
    };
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
    this._pruneExpiredInvites();

    let matchedInvite = null;
    if (record.mode === 'admin-create-user') {
      const ctx = this.getAuthContext(req);
      if (!ctx.authenticated || !ctx.user) {
        throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      }
      if (ctx.user.role !== 'admin') {
        throw Object.assign(new Error('Admin privileges required to create a new user'), {
          statusCode: 403,
        });
      }
      const targetUsername = record.newUser?.username;
      if (!targetUsername) {
        throw Object.assign(new Error('Invalid registration challenge'), { statusCode: 400 });
      }
      if (this.state.users.some((u) => u.username === targetUsername)) {
        throw Object.assign(new Error(`Username "${targetUsername}" is already registered`), {
          statusCode: 409,
        });
      }
      if (
        this.state.invites.some(
          (inv) => inv.type === 'user' && inv.username === targetUsername && this._isInviteActive(inv)
        )
      ) {
        throw Object.assign(
          new Error(`An active invite for username "${targetUsername}" already exists`),
          { statusCode: 409 }
        );
      }
    } else if (record.authorizedBy === 'session') {
      const ctx = this.getAuthContext(req);
      if (!ctx.authenticated || !ctx.user || ctx.user.id !== record.targetUserId) {
        throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      }
    } else if (record.authorizedBy === 'userInvite' || record.authorizedBy === 'deviceInvite') {
      matchedInvite = this.state.invites.find(
        (inv) => inv.id === record.inviteId && this._isInviteActive(inv)
      );
      if (!matchedInvite) {
        throw Object.assign(new Error('Invalid or expired invite code'), { statusCode: 403 });
      }
      if (record.authorizedBy === 'userInvite') {
        if (this.state.users.some((u) => u.username === matchedInvite.username)) {
          throw Object.assign(
            new Error(`Username "${matchedInvite.username}" is already registered`),
            { statusCode: 409 }
          );
        }
      } else {
        const target = this.state.users.find((u) => u.id === matchedInvite.targetUserId);
        if (!target || target.disabled) {
          throw Object.assign(new Error('Target user is disabled or unavailable'), {
            statusCode: 403,
          });
        }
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
    let targetUser = null;
    let createdNewUser = false;

    if (record.mode === 'admin-create-user' && record.newUser) {
      targetUser = {
        id: `usr_${crypto.randomBytes(6).toString('hex')}`,
        username: record.newUser.username,
        displayName: record.newUser.displayName || record.newUser.username,
        role: record.newUser.role,
        disabled: false,
        createdAt: nowIso,
        lastLoginAt: null,
      };
      this.state.users.push(targetUser);
      createdNewUser = true;
    } else if (record.authorizedBy === 'userInvite' && matchedInvite) {
      targetUser = {
        id: `usr_${crypto.randomBytes(6).toString('hex')}`,
        username: matchedInvite.username,
        displayName: matchedInvite.displayName || matchedInvite.username,
        role: matchedInvite.role,
        disabled: false,
        createdAt: nowIso,
        lastLoginAt: nowIso,
      };
      this.state.users.push(targetUser);
      this.state.invites = this.state.invites.filter((inv) => inv.id !== matchedInvite.id);
      createdNewUser = true;
    } else if (record.authorizedBy === 'deviceInvite' && matchedInvite) {
      targetUser = this.state.users.find((u) => u.id === matchedInvite.targetUserId);
      if (targetUser) targetUser.lastLoginAt = nowIso;
      this.state.invites = this.state.invites.filter((inv) => inv.id !== matchedInvite.id);
    } else if (record.authorizedBy === 'setupCode') {
      targetUser = this._ensurePrimaryAdminUser(nowIso);
      targetUser.lastLoginAt = nowIso;
      this.state.setupCode = null;
      this.bootstrapCode = null;
    } else {
      targetUser =
        this.state.users.find((u) => u.id === record.targetUserId) ||
        this._ensurePrimaryAdminUser(nowIso);
    }

    const userPasskeyCount = this._countUserPasskeys(targetUser.id);
    const chosenName =
      sanitizePasskeyName(name) || record.name || `Passkey ${userPasskeyCount + 1}`;
    const transports = Array.isArray(credential.transports)
      ? credential.transports
      : Array.isArray(response?.response?.transports)
        ? response.response.transports
        : [];

    const newPasskey = {
      id: credential.id,
      userId: targetUser.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter ?? 0,
      transports,
      deviceType: credentialDeviceType || 'singleDevice',
      backedUp: Boolean(credentialBackedUp),
      name: chosenName,
      createdAt: nowIso,
      lastUsedAt: record.mode === 'admin-create-user' ? null : nowIso,
    };

    this.state.passkeys.push(newPasskey);
    this._removeSetupCodeFile();
    this._persistState();

    // Set session cookie when unauthenticated OR when registering a new user via userInvite.
    // NEVER overwrite an admin's session cookie when creating a passkey for a new user via admin-create-user,
    // and never overwrite an authenticated user's session when adding a backup passkey.
    const existingCtx = this.getAuthContext(req);
    if (
      record.mode !== 'admin-create-user' &&
      (!existingCtx.session || record.authorizedBy === 'userInvite')
    ) {
      this.setSessionCookie(req, res, {
        passkeyId: newPasskey.id,
        passkeyName: newPasskey.name,
        userId: targetUser.id,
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
      user: toPublicCurrentUser(targetUser),
      ...(createdNewUser ? { createdNewUser: true } : {}),
    };
  }

  // --- WebAuthn Authentication (Login) ---

  async startLogin(req, res) {
    this._syncFromDisk();
    const activeUserIds = new Set(
      this.state.users.filter((u) => !u.disabled).map((u) => u.id)
    );
    const activePasskeys = this.state.passkeys.filter((pk) => activeUserIds.has(pk.userId));
    if (activePasskeys.length === 0) {
      throw Object.assign(new Error('No passkeys registered yet'), { statusCode: 400 });
    }

    const { rpId, origin } = resolveRpContext(req, {
      rpId: this.rpIdOverride,
      origin: this.originOverride,
    });

    const options = await generateAuthenticationOptions({
      rpID: rpId,
      allowCredentials: activePasskeys.map((pk) => ({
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

    const user = this.state.users.find((u) => u.id === passkey.userId);
    if (!user || user.disabled) {
      throw Object.assign(new Error('Account is disabled'), { statusCode: 403 });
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

    const nowIso = new Date().toISOString();
    passkey.counter = verification.authenticationInfo.newCounter;
    passkey.lastUsedAt = nowIso;
    if (verification.authenticationInfo.credentialDeviceType) {
      passkey.deviceType = verification.authenticationInfo.credentialDeviceType;
    }
    if (typeof verification.authenticationInfo.credentialBackedUp === 'boolean') {
      passkey.backedUp = verification.authenticationInfo.credentialBackedUp;
    }
    user.lastLoginAt = nowIso;
    this._persistState();

    this.setSessionCookie(req, res, {
      passkeyId: passkey.id,
      passkeyName: passkey.name,
      userId: user.id,
    });

    return {
      ok: true,
      passkey: {
        id: passkey.id,
        name: passkey.name,
      },
      user: toPublicCurrentUser(user),
    };
  }

  // --- Passkey Management ---

  listPasskeys(userId = null) {
    this._syncFromDisk();
    const userMap = new Map(this.state.users.map((u) => [u.id, u]));
    const filtered = userId
      ? this.state.passkeys.filter((pk) => pk.userId === userId)
      : this.state.passkeys;
    return filtered.map((pk) => ({
      id: pk.id,
      userId: pk.userId,
      username: userMap.get(pk.userId)?.username || 'admin',
      name: pk.name,
      createdAt: pk.createdAt,
      lastUsedAt: pk.lastUsedAt,
      deviceType: pk.deviceType || 'singleDevice',
      backedUp: Boolean(pk.backedUp),
      transports: Array.isArray(pk.transports) ? pk.transports : [],
    }));
  }

  deletePasskey(id, userId = null, { allowZeroForMember = false } = {}) {
    this._syncFromDisk();
    const idx = this.state.passkeys.findIndex(
      (p) => p.id === id && (!userId || p.userId === userId)
    );
    if (idx === -1) {
      throw Object.assign(new Error('Passkey not found'), { statusCode: 404 });
    }
    const target = this.state.passkeys[idx];
    const owner = this.state.users.find((u) => u.id === target.userId) || null;
    const ownerPasskeys = this.state.passkeys.filter((p) => p.userId === target.userId);

    const canLeaveZero = Boolean(allowZeroForMember && owner && owner.role === 'member');
    if (ownerPasskeys.length <= 1 && !canLeaveZero) {
      throw Object.assign(new Error('Cannot delete the last remaining passkey'), { statusCode: 400 });
    }

    // Extra safety: never allow deleting the last passkey across all active admins
    if (owner && owner.role === 'admin' && !owner.disabled) {
      const activeAdminIds = new Set(
        this.state.users.filter((u) => u.role === 'admin' && !u.disabled).map((u) => u.id)
      );
      const otherAdminPasskeyExists = this.state.passkeys.some(
        (p) => p.id !== target.id && activeAdminIds.has(p.userId)
      );
      if (!otherAdminPasskeyExists) {
        throw Object.assign(new Error('Cannot delete the last active admin passkey'), {
          statusCode: 400,
        });
      }
    }

    const [deletedPasskey] = this.state.passkeys.splice(idx, 1);
    this._persistState();

    const remainingPasskeysForUser = this._countUserPasskeys(target.userId);
    return {
      deletedPasskey: {
        id: deletedPasskey.id,
        userId: deletedPasskey.userId,
        name: deletedPasskey.name,
      },
      user: owner ? this._formatAdminUser(owner) : null,
      remainingPasskeysForUser,
    };
  }

  getSummary() {
    this._syncFromDisk();
    return {
      dataDir: this.dataDir,
      authFilePath: this.authFilePath,
      userCount: this.state.users.length,
      users: this.listUsers(),
      passkeyCount: this.state.passkeys.length,
      passkeys: this.listPasskeys(),
      pendingInviteCount: this.listPendingInvites().length,
      hasActiveSetupCode: this._isSetupCodeActive(this.state.setupCode),
      setupCodeExpiresAt: this.state.setupCode?.expiresAt ?? null,
    };
  }
}
