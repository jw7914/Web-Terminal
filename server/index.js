import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { AuthManager, resolveDataDir, resolveRpContext } from './auth.js';
import {
  getRawPreviewStreamInfo,
  parseHttpRange,
  previewUnsavedDiff,
  tailFile,
  writeFileAtomic,
} from './fileActions.js';
import { lintFileContent } from './fileLinter.js';
import {
  getDiffSummary,
  getFileDiff,
  listDirectory,
  readFileContent,
  resolveJailedPath,
} from './filesService.js';
import { PtyManager } from './ptyManager.js';
import { SandboxManager } from './sandboxManager.js';
import {
  DEFAULT_MONGODB_DB,
  DEFAULT_MONGODB_URI,
  MongoSessionStore,
  isMongoDisabled,
} from './sessionStore.js';
import { FlameServicesClient } from './servicesDiscovery.js';
import { getSystemInfo, getTmuxInfo } from './systemInfo.js';
import {
  applyHunkPatch,
  commitChanges,
  discardFile,
  getVcsBranches,
  pullRepo,
  pushRepo,
  stageFile,
  switchBranch,
  unstageFile,
} from './vcsActions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_CLIENT_DIST = path.join(ROOT_DIR, 'client', 'dist');

function sanitizeFilename(name) {
  const cleaned = String(name || 'session')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'session';
}

function sanitizeDownloadFilename(name) {
  const base = path.basename(String(name || 'download'));
  const cleaned = base
    .replace(/[\r\n"\\/;\x00-\x1f\x7f]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180);
  return cleaned || 'download';
}

function encodeRfc5987ValueChars(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildContentDispositionAttachment(filename) {
  const utf8Safe = sanitizeDownloadFilename(filename);
  if (!/[^\x20-\x7e]/.test(utf8Safe)) {
    return `attachment; filename="${utf8Safe}"`;
  }
  const asciiFallback =
    utf8Safe
      .replace(/[^\x20-\x7e]+/g, '_')
      .replace(/^\.+/, '')
      .trim() || 'download';
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987ValueChars(utf8Safe)}`;
}

export function createTerminalServer(options = {}) {
  const startedAt = Date.now();
  const dataDir = resolveDataDir(options.dataDir);
  const authRequired = options.authRequired ?? process.env.AUTH_REQUIRED !== 'false';
  const authToken = options.token ?? process.env.TERMINAL_GUI_TOKEN ?? '';
  const clientDistDir = options.clientDistDir ?? DEFAULT_CLIENT_DIST;
  // Do not auto-spawn an idle shell at boot when auth is required; authenticated client creates one on login
  const autoCreateDefault = options.autoCreateDefault ?? !authRequired;

  const authManager = new AuthManager({
    dataDir,
    authRequired,
    token: authToken,
    setupToken: options.setupToken,
    rpId: options.rpId,
    origin: options.origin,
    sessionDays: options.sessionDays,
  });

  const mongoUri = options.mongoUri !== undefined ? options.mongoUri : process.env.MONGODB_URI ?? '';
  const mongoDb = options.mongoDb ?? process.env.MONGODB_DB ?? DEFAULT_MONGODB_DB;
  const sessionStore =
    options.sessionStore !== undefined
      ? options.sessionStore
      : isMongoDisabled(mongoUri)
        ? null
        : new MongoSessionStore({
            uri: mongoUri,
            dbName: mongoDb,
            collectionName: options.mongoCollection,
          });

  const sandboxManager =
    options.sandboxManager ??
    new SandboxManager({
      workspacesDir:
        options.workspacesDir ??
        (process.env.SANDBOX_WORKSPACES_DIR && process.env.SANDBOX_WORKSPACES_DIR.trim()
          ? path.resolve(process.env.SANDBOX_WORKSPACES_DIR.trim())
          : path.join(dataDir, 'workspaces')),
    });

  const ptyManager = new PtyManager({
    sessionStore,
    sandboxManager,
    ...(options.persistDebounceMs !== undefined
      ? { persistDebounceMs: options.persistDebounceMs }
      : {}),
    ...(options.persistMaxWaitMs !== undefined
      ? { persistMaxWaitMs: options.persistMaxWaitMs }
      : {}),
  });

  const flameServicesClient =
    options.flameServicesClient ??
    new FlameServicesClient({
      apiUrl: options.flameApiUrl ?? process.env.FLAME_API_URL ?? '',
      dashboardUrl: options.flameDashboardUrl ?? process.env.FLAME_DASHBOARD_URL ?? '',
      ...(options.flameCacheTtlMs !== undefined ? { cacheTtlMs: options.flameCacheTtlMs } : {}),
      ...(options.flameTimeoutMs !== undefined ? { timeoutMs: options.flameTimeoutMs } : {}),
    });

  function ensureDefaultSession() {
    if (autoCreateDefault && ptyManager.listSessions().length === 0) {
      try {
        ptyManager.createSession();
      } catch (err) {
        console.error('[server] Failed to auto-create default session:', err.message);
      }
    }
  }

  // If no async persistence store is configured, create default session synchronously for backwards compatibility
  if (!sessionStore) {
    ensureDefaultSession();
  }

  let initPromise = null;
  async function init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      let restored = { restoredCount: 0, runningCount: 0, exitedCount: 0 };
      if (sessionStore) {
        try {
          await sessionStore.connect();
          restored = await ptyManager.restoreSessions();
        } catch (err) {
          console.error(
            `[Web-Terminal] MongoDB session persistence unavailable (${err?.message || err}); falling back to in-memory sessions.`
          );
        }
      }
      ensureDefaultSession();
      // Best-effort startup reconciliation (only when passkey auth is enabled, so AUTH_REQUIRED=false dev/test instances never stop live sandboxes)
      if (authManager.authRequired) {
        await sandboxManager
          .reconcileRunningContainers(authManager.getActiveSandboxedUsernames())
          .catch(() => {});
      }
      return {
        persistence: sessionStore
          ? sessionStore.getStatus()
          : { enabled: false, engine: 'memory', connected: false },
        restored,
      };
    })();
    return initPromise;
  }

  const app = express();
  app.set('trust proxy', true);
  app.use(cors());
  app.use(express.json({ limit: '4mb' }));

  // --- Public routes (accessible without auth) ---

  // Health endpoint (always accessible for readiness / Docker healthchecks)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      persistence: sessionStore
        ? sessionStore.getStatus()
        : { enabled: false, engine: 'memory', connected: false },
    });
  });

  // Passkey / WebAuthn public auth endpoints
  app.get('/api/auth/status', (req, res) => {
    res.json(authManager.getStatus(req));
  });

  app.get('/api/auth/invite-preview', (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    res.json(authManager.getInviteInfo(code));
  });

  app.post('/api/auth/register/options', async (req, res, next) => {
    try {
      const result = await authManager.startRegistration(req, res, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/register/verify', async (req, res, next) => {
    try {
      const result = await authManager.finishRegistration(req, res, req.body || {});
      if (result.createdNewUser && result.user?.role === 'member') {
        sandboxManager.ensureUserWorkspaceDir(result.user.username);
        let sandboxReady = false;
        try {
          const dockerStatus = await sandboxManager.getDockerStatus();
          if (dockerStatus.available) {
            await sandboxManager.ensureUserContainer(result.user.username);
            sandboxReady = true;
          }
        } catch {
          sandboxReady = false;
        }
        result.sandboxReady = sandboxReady;
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login/options', async (req, res, next) => {
    try {
      const result = await authManager.startLogin(req, res);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login/verify', async (req, res, next) => {
    try {
      const result = await authManager.finishLogin(req, res, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    authManager.clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Admin privileges required' });
    }
    return next();
  }

  function getRequestRootJail(req) {
    if (req.user?.role === 'member') {
      return sandboxManager.ensureUserWorkspaceDir(req.user.username);
    }
    return null;
  }

  function buildInviteUrl(req, code) {
    const { origin } = resolveRpContext(req, {
      rpId: authManager.rpIdOverride,
      origin: authManager.originOverride,
    });
    return `${origin}/invite/${encodeURIComponent(code)}`;
  }

  // --- Auth gate for all remaining /api/* endpoints ---
  app.use('/api', (req, res, next) => {
    const ctx = authManager.getAuthContext(req);
    if (!ctx.authenticated || !ctx.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.authContext = ctx;
    req.user = ctx.user;
    return next();
  });

  // --- Protected passkey management endpoints (scoped to current user) ---
  app.get('/api/auth/passkeys', (req, res) => {
    res.json({ passkeys: authManager.listPasskeys(req.user.id) });
  });

  app.delete('/api/auth/passkeys/:id', async (req, res, next) => {
    try {
      const { user, remainingPasskeysForUser } = authManager.deletePasskey(
        req.params.id,
        req.user.id
      );
      if (user && remainingPasskeysForUser === 0) {
        ptyManager.terminateUserSessions(user.id);
        if (user.role === 'member') {
          await sandboxManager.stopUserContainer(user.username).catch(() => {});
        }
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/invite', (req, res, next) => {
    try {
      const result = authManager.createDeviceInvite(req.user.id);
      res.json({
        ...result,
        inviteUrl: buildInviteUrl(req, result.code),
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Admin-only multi-user & sandbox management endpoints ---
  app.get('/api/admin/users', requireAdmin, async (_req, res, next) => {
    try {
      const rawUsers = authManager.listUsers();
      const invites = authManager.listPendingInvites();
      const docker = await sandboxManager.getDockerStatus();

      const users = await Promise.all(
        rawUsers.map(async (u) => {
          const isMember = u.role === 'member';
          const workspaceDir = isMember ? sandboxManager.getUserWorkspaceDir(u.username) : null;
          const containerStatus = isMember
            ? await sandboxManager.getContainerStatus(u.username)
            : null;
          return {
            ...u,
            sessionCount: ptyManager.countUserSessions(u.id),
            containerStatus,
            workspaceDir,
          };
        })
      );

      res.json({ users, invites, docker });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/invites', requireAdmin, (req, res, next) => {
    try {
      const body = req.body || {};
      const result = authManager.createUserInvite({
        createdBy: req.user.id,
        username: body.username,
        displayName: body.displayName,
        role: body.role || 'member',
        expiresInHours: body.expiresInHours ?? 24,
      });
      res.status(201).json({
        ...result,
        inviteUrl: buildInviteUrl(req, result.code),
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/admin/invites/:id', requireAdmin, (req, res, next) => {
    try {
      authManager.revokeInvite(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/users/:id', requireAdmin, async (req, res, next) => {
    try {
      const body = req.body || {};
      const before = authManager.getUserById(req.params.id);
      const updated = authManager.updateUser(req.params.id, {
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.role !== undefined ? { role: body.role } : {}),
        ...(body.disabled !== undefined ? { disabled: Boolean(body.disabled) } : {}),
      });
      const roleChanged = Boolean(before && before.role !== updated.role);
      if (updated.disabled || roleChanged) {
        ptyManager.terminateUserSessions(updated.id);
        if ((updated.disabled && updated.role === 'member') || before?.role === 'member') {
          await sandboxManager.stopUserContainer(updated.username).catch(() => {});
        }
      }
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/admin/users/:id', requireAdmin, async (req, res, next) => {
    try {
      const { deletedUser } = authManager.deleteUser(req.params.id);
      ptyManager.terminateUserSessions(deletedUser.id);
      if (deletedUser.role === 'member') {
        await sandboxManager.removeUserContainer(deletedUser.username).catch(() => {});
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/:id/sandbox/restart', requireAdmin, async (req, res, next) => {
    try {
      const target = authManager.getUserById(req.params.id);
      if (!target) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (target.role !== 'member') {
        return res.status(400).json({ error: 'Only member accounts use sandbox containers' });
      }
      const result = await sandboxManager.restartUserContainer(target.username);
      res.json({ ok: true, status: result.status });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/passkeys/:id/assign', requireAdmin, async (req, res, next) => {
    try {
      const body = req.body || {};
      const result = authManager.assignPasskeyToUser(req.params.id, {
        username: body.username,
        displayName: body.displayName,
        role: body.role || 'member',
      });
      if (result.user.role === 'member') {
        sandboxManager.ensureUserWorkspaceDir(result.user.username);
      }
      if (result.previousUser && result.previousUserRemainingPasskeys === 0) {
        ptyManager.terminateUserSessions(result.previousUser.id);
        if (result.previousUser.role === 'member') {
          await sandboxManager.stopUserContainer(result.previousUser.username).catch(() => {});
        }
      }
      res.json({
        ok: true,
        user: result.user,
        passkey: result.passkey,
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/admin/passkeys/:id', requireAdmin, async (req, res, next) => {
    try {
      const { user, remainingPasskeysForUser } = authManager.deletePasskey(req.params.id, null, {
        allowZeroForMember: true,
      });
      let sandboxStopped = false;
      if (user && remainingPasskeysForUser === 0) {
        ptyManager.terminateUserSessions(user.id);
        if (user.role === 'member') {
          const stopRes = await sandboxManager
            .stopUserContainer(user.username)
            .catch(() => null);
          sandboxStopped = Boolean(stopRes?.ok && stopRes.status === 'exited');
        }
      }
      res.json({
        ok: true,
        remainingPasskeysForUser,
        sandboxStopped,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Protected system & terminal endpoints ---

  // System telemetry (admins see host telemetry; members see sanitized sandbox info only)
  app.get('/api/system', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        const workspaceDir = sandboxManager.ensureUserWorkspaceDir(req.user.username);
        const [dockerStatus, containerStatus] = await Promise.all([
          sandboxManager.getDockerStatus(),
          sandboxManager.getContainerStatus(req.user.username),
        ]);
        return res.json({
          mode: 'sandbox',
          hostname: `${req.user.username}-sandbox`,
          user: req.user.username,
          cwd: workspaceDir,
          workspaceRoot: workspaceDir,
          containerStatus,
          dockerAvailable: dockerStatus.available,
        });
      }
      const info = await getSystemInfo();
      res.json({ mode: 'host', ...info });
    } catch (err) {
      next(err);
    }
  });

  // Homelab Quick Service Switcher (Flame UI discovery — admin only)
  app.get('/api/services', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.json({
          enabled: false,
          reachable: false,
          dashboardUrl: null,
          fetchedAt: null,
          apps: [],
        });
      }
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const result = await flameServicesClient.getServices({ refresh });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Sessions CRUD (strictly scoped to req.user.id)
  app.get('/api/sessions', (req, res) => {
    res.json({ sessions: ptyManager.listSessions(req.user.id) });
  });

  app.post('/api/sessions', async (req, res, next) => {
    try {
      const { name, cwd, shell, cols, rows, tmuxSession } = req.body || {};

      if (req.user.role === 'member') {
        if (tmuxSession !== undefined && tmuxSession !== null && String(tmuxSession).trim() !== '') {
          return res
            .status(403)
            .json({ error: 'Host tmux sessions are not permitted in sandbox mode' });
        }
        if (shell !== undefined && shell !== null && String(shell).trim() !== '') {
          return res
            .status(403)
            .json({ error: 'Custom host shells are not permitted in sandbox mode' });
        }
        // Fail closed (503) if Docker sandbox is unavailable
        await sandboxManager.ensureUserContainer(req.user.username);
        const workspaceDir = sandboxManager.ensureUserWorkspaceDir(req.user.username);
        const execSpec = sandboxManager.buildPtyExecSpec(req.user.username, {
          cwd: cwd || '/workspace',
          cols,
          rows,
        });
        const session = ptyManager.createSession({
          name,
          cwd: workspaceDir,
          cols,
          rows,
          ownerId: req.user.id,
          sandboxUser: req.user.username,
          execSpec,
        });
        return res.status(201).json({ session });
      }

      const session = ptyManager.createSession({
        name,
        cwd,
        shell,
        cols,
        rows,
        tmuxSession,
        ownerId: req.user.id,
      });
      res.status(201).json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/sessions/reorder', (req, res, next) => {
    try {
      const sessions = ptyManager.reorderSessions(req.body?.ids, req.user.id);
      res.json({ sessions });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/sessions/:id', (req, res, next) => {
    try {
      const session = ptyManager.renameSession(req.params.id, req.body?.name, req.user.id);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/sessions/:id', (req, res) => {
    const deleted = ptyManager.deleteSession(req.params.id, req.user.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Session not found' });
    }
    res.json({ ok: true });
  });

  app.get('/api/sessions/:id/transcript', (req, res) => {
    const transcript = ptyManager.getTranscript(req.params.id, req.user.id);
    if (!transcript) {
      return res.status(404).json({ error: 'Session not found' });
    }
    const filename = `${sanitizeFilename(transcript.name)}-${req.params.id}.txt`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(transcript.text);
  });

  // tmux discovery (admin only)
  app.get('/api/tmux', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.json({ available: false, sessions: [] });
      }
      const info = await getTmuxInfo();
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  // Files & Diffs Explorer endpoints (strictly jailed to user workspace for members)
  app.get('/api/files/list', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const showHidden = req.query.showHidden === 'true' || req.query.showHidden === '1';
      const result = await listDirectory(requestedPath, { showHidden, rootJail });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/read', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const maxBytes =
        req.query.maxBytes !== undefined && req.query.maxBytes !== ''
          ? Number(req.query.maxBytes)
          : undefined;
      const result = await readFileContent(requestedPath, {
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        rootJail,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  const SANDBOX_VCS_FORBIDDEN_MSG =
    'Host-side VCS operations are disabled in sandbox mode; run git inside your container terminal.';

  app.get('/api/diffs/summary', async (req, res, next) => {
    try {
      // Never execute host git/jj against an untrusted member workspace (prevents .git/config RCE)
      if (req.user.role === 'member') {
        return res.json({
          repoRoot: null,
          vcs: null,
          branch: null,
          currentRef: null,
          mode: 'working',
          files: [],
          commits: [],
        });
      }
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const ref = typeof req.query.ref === 'string' ? req.query.ref : '';
      const limit =
        req.query.limit !== undefined && req.query.limit !== ''
          ? Number(req.query.limit)
          : undefined;
      const result = await getDiffSummary(requestedPath, {
        ref,
        ...(limit !== undefined ? { limit } : {}),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/diffs/file', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const file = typeof req.query.file === 'string' ? req.query.file : '';
      const ref = typeof req.query.ref === 'string' ? req.query.ref : '';
      const context =
        req.query.context !== undefined && req.query.context !== ''
          ? Number(req.query.context)
          : 3;
      const scope =
        typeof req.query.scope === 'string' && req.query.scope.trim() !== ''
          ? req.query.scope
          : 'all';
      const result = await getFileDiff(requestedPath, { file, ref, context, scope });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // File actions (lint, atomic write, pre-save diff, raw image/SVG preview, live log tail)
  app.post('/api/files/lint', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      if (!requestedPath.trim()) {
        return res.status(400).json({ error: 'File path is required' });
      }
      const targetPath = rootJail
        ? await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false })
        : requestedPath;
      const result = await lintFileContent(targetPath, body.content);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/files/write', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const hasExpectedMtime =
        body.expectedMtimeMs !== undefined && body.expectedMtimeMs !== null;
      const result = await writeFileAtomic(requestedPath, body.content, {
        ...(hasExpectedMtime ? { expectedMtimeMs: body.expectedMtimeMs } : {}),
        skipLint: Boolean(body.skipLint),
        rootJail,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/files/preview-diff', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await previewUnsavedDiff(requestedPath, body.content, { rootJail });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/raw', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const wantDownload = req.query.download === '1' || req.query.download === 'true';
      const info = await getRawPreviewStreamInfo(requestedPath, {
        rootJail,
        allowAnyFile: wantDownload,
      });

      res.setHeader('Content-Type', info.mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (info.isSvg) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      }

      if (wantDownload) {
        res.setHeader(
          'Content-Disposition',
          buildContentDispositionAttachment(info.name || path.basename(info.path))
        );
      }

      if (info.kind === 'video' || info.kind === 'audio' || wantDownload) {
        const range = parseHttpRange(req.headers.range, info.size);
        if (range && !range.ok) {
          res.setHeader('Content-Range', `bytes */${info.size}`);
          return res.status(416).end();
        }

        const streamOpts = range ? { start: range.start, end: range.end } : undefined;
        const contentLength = range ? range.end - range.start + 1 : info.size;

        if (range) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`);
        } else {
          res.status(200);
        }
        res.setHeader('Content-Length', String(contentLength));

        if (req.method === 'HEAD' || contentLength === 0) {
          return res.end();
        }

        const stream = fs.createReadStream(info.path, streamOpts);
        res.on('close', () => {
          if (!stream.destroyed) {
            stream.destroy();
          }
        });
        stream.on('error', (streamErr) => {
          if (!res.headersSent) {
            next(streamErr);
          } else {
            res.destroy(streamErr);
          }
        });
        return stream.pipe(res);
      }

      const buffer = await fs.promises.readFile(info.path);
      res.setHeader('Content-Length', String(buffer.length));
      if (req.method === 'HEAD') {
        return res.end();
      }
      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/tail', async (req, res, next) => {
    try {
      const rootJail = getRequestRootJail(req);
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const offset =
        req.query.offset !== undefined && req.query.offset !== ''
          ? Number(req.query.offset)
          : null;
      const lines =
        req.query.lines !== undefined && req.query.lines !== ''
          ? Number(req.query.lines)
          : undefined;
      const result = await tailFile(requestedPath, {
        offset,
        ...(lines !== undefined ? { lines } : {}),
        rootJail,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Interactive VCS (git / jj) actions (disabled on host for sandboxed members to prevent .git/config RCE)
  app.get('/api/vcs/branches', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.json({
          repoRoot: null,
          vcs: null,
          hasJj: false,
          isColocated: false,
          current: null,
          branches: [],
          capabilities: {
            canStage: false,
            canDiscard: false,
            canBranch: false,
            canCommit: false,
            canPull: false,
            canPush: false,
          },
        });
      }
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const result = await getVcsBranches(requestedPath);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/stage', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const file = typeof body.file === 'string' ? body.file : '';
      const result = await stageFile(requestedPath, file);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/unstage', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const file = typeof body.file === 'string' ? body.file : '';
      const result = await unstageFile(requestedPath, file);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/hunk', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await applyHunkPatch(requestedPath, {
        file: typeof body.file === 'string' ? body.file : '',
        patch: typeof body.patch === 'string' ? body.patch : '',
        mode: typeof body.mode === 'string' ? body.mode : 'stage',
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/discard', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const file = typeof body.file === 'string' ? body.file : '';
      const result = await discardFile(requestedPath, file);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/branch', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await switchBranch(requestedPath, {
        name: typeof body.name === 'string' ? body.name : '',
        create: Boolean(body.create),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/commit', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await commitChanges(requestedPath, {
        message: typeof body.message === 'string' ? body.message : '',
        stageAll: Boolean(body.stageAll),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/pull', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await pullRepo(requestedPath);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/push', async (req, res, next) => {
    try {
      if (req.user.role === 'member') {
        return res.status(403).json({ error: SANDBOX_VCS_FORBIDDEN_MSG });
      }
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const branch = typeof body.branch === 'string' ? body.branch : undefined;
      const result = await pushRepo(requestedPath, { branch });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Unknown API routes -> JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Static production frontend build (when client/dist exists) + SPA fallback (public for AuthGate)
  let staticMiddleware = null;
  app.use((req, res, next) => {
    if (!fs.existsSync(clientDistDir)) return next();
    if (!staticMiddleware) {
      staticMiddleware = express.static(clientDistDir, { index: 'index.html' });
    }
    staticMiddleware(req, res, next);
  });

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
      return next();
    }
    const indexHtml = path.join(clientDistDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      return res.sendFile(indexHtml);
    }
    res.status(200).type('text/plain').send(
      'Web-Terminal backend is running. Build client/ (npm run build) to serve the web UI.'
    );
  });

  // Central error handler
  app.use((err, _req, res, _next) => {
    const status = err?.statusCode || 500;
    const payload = { error: err?.message || 'Internal server error' };
    if (err?.currentMtimeMs !== undefined) {
      payload.currentMtimeMs = err.currentMtimeMs;
    }
    if (err?.isBinary !== undefined) {
      payload.isBinary = err.isBinary;
    }
    if (err?.lint !== undefined) {
      payload.lint = err.lint;
    }
    res.status(status).json(payload);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  // Protocol-level keepalive ping so reverse proxies (Caddy) / Tailscale NATs keep WS open
  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }, 30_000);
  heartbeatInterval.unref();

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const match = pathname.match(/^\/ws\/terminal\/([a-zA-Z0-9_-]+)$/);
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const authCtx = authManager.getAuthContext(req);
    if (!authCtx.authenticated || !authCtx.user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const sessionId = match[1];
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, sessionId, authCtx.user);
    });
  });

  wss.on('connection', (ws, _req, sessionId, user) => {
    const ownerId = user?.id || 'admin';
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const attached = ptyManager.attachClient(sessionId, ws, ownerId);
    if (!attached) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: `Session not found: ${sessionId}` }));
      } catch {
        // ignore
      }
      ws.close(4404, 'Session not found');
      return;
    }

    ws.send(JSON.stringify({ type: 'ready', session: attached.session }));
    ws.send(JSON.stringify({ type: 'history', data: attached.history }));

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON message' }));
        return;
      }

      if (!msg || typeof msg.type !== 'string') {
        ws.send(JSON.stringify({ type: 'error', message: 'Missing message type' }));
        return;
      }

      switch (msg.type) {
        case 'input':
          if (typeof msg.data === 'string') {
            ptyManager.writeInput(sessionId, msg.data, ownerId);
          }
          break;
        case 'resize':
          ptyManager.resize(sessionId, msg.cols, msg.rows, ownerId);
          break;
        case 'ping':
          ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
          break;
        case 'clear':
          ptyManager.clearScrollback(sessionId, ownerId);
          break;
        default:
          ws.send(JSON.stringify({ type: 'error', message: `Unknown message type: ${msg.type}` }));
          break;
      }
    });

    ws.on('close', () => {
      ptyManager.detachClient(sessionId, ws);
    });

    ws.on('error', () => {
      ptyManager.detachClient(sessionId, ws);
    });
  });

  async function close() {
    clearInterval(heartbeatInterval);
    await ptyManager.shutdown();
    if (sessionStore) {
      await sessionStore.close();
    }
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    app,
    server,
    wss,
    ptyManager,
    sessionStore,
    sandboxManager,
    flameServicesClient,
    authManager,
    init,
    close,
  };
}

// Run standalone when executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT) || 3080;
  const mongoUri =
    process.env.MONGODB_URI !== undefined ? process.env.MONGODB_URI : DEFAULT_MONGODB_URI;
  const mongoDb = process.env.MONGODB_DB || DEFAULT_MONGODB_DB;

  const instance = createTerminalServer({ mongoUri, mongoDb });
  const initResult = await instance.init();

  instance.server.listen(port, host, async () => {
    const sys = await getSystemInfo().catch(() => null);
    console.log(`[Web-Terminal] Listening on http://${host}:${port} (engine: ${instance.ptyManager.engine})`);
    console.log(`[Web-Terminal] Local:     http://127.0.0.1:${port}`);
    if (sys?.tailscaleIp) {
      console.log(`[Web-Terminal] Tailscale: http://${sys.tailscaleIp}:${port}`);
    }

    if (initResult.persistence.connected) {
      const { restoredCount, runningCount, exitedCount } = initResult.restored;
      console.log(
        `[Web-Terminal] Sessions:  MongoDB persistence active (db: ${initResult.persistence.db}, restored: ${restoredCount} [${runningCount} running, ${exitedCount} exited])`
      );
    } else if (initResult.persistence.enabled) {
      console.log(
        `[Web-Terminal] Sessions:  In-memory fallback (MongoDB unreachable: ${initResult.persistence.error || 'unknown error'})`
      );
    } else {
      console.log('[Web-Terminal] Sessions:  In-memory only (MONGODB_URI disabled)');
    }

    const authSummary = instance.authManager.getSummary();
    if (instance.authManager.authRequired) {
      console.log(`[Web-Terminal] Auth:      Passkey (WebAuthn) required (${authSummary.passkeyCount} passkey(s) registered)`);
      if (authSummary.passkeyCount === 0) {
        if (instance.authManager.bootstrapCode) {
          console.log('[Web-Terminal] ========================================================');
          console.log('[Web-Terminal] FIRST-TIME PASSKEY SETUP CODE (one-time use):');
          console.log(`[Web-Terminal]   ${instance.authManager.bootstrapCode}`);
          console.log(`[Web-Terminal] Also saved to: ${instance.authManager.setupCodeFilePath}`);
          console.log('[Web-Terminal] ========================================================');
        } else {
          console.log('[Web-Terminal] No passkeys registered. Run `npm run auth:setup-code` to get a setup code.');
        }
      }
    } else {
      console.log('[Web-Terminal] Auth:      Passkey auth disabled (AUTH_REQUIRED=false)');
    }

    if (process.env.TERMINAL_GUI_TOKEN) {
      console.log('[Web-Terminal] Auth:      TERMINAL_GUI_TOKEN enabled');
    }
  });

  let shuttingDown = false;
  const shutdown = async (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Web-Terminal] Received ${sig}, shutting down cleanly...`);
    try {
      await instance.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
