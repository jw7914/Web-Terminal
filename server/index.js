import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { AuthManager, resolveDataDir } from './auth.js';
import {
  getRawPreviewFile,
  previewUnsavedDiff,
  tailFile,
  writeFileAtomic,
} from './fileActions.js';
import {
  getDiffSummary,
  getFileDiff,
  listDirectory,
  readFileContent,
} from './filesService.js';
import { PtyManager } from './ptyManager.js';
import { searchWorkspace } from './searchService.js';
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

  const ptyManager = new PtyManager({
    sessionStore,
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

  // --- Auth gate for all remaining /api/* endpoints ---
  app.use('/api', (req, res, next) => {
    if (!authManager.isAuthenticated(req)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return next();
  });

  // --- Protected passkey management endpoints ---
  app.get('/api/auth/passkeys', (_req, res) => {
    res.json({ passkeys: authManager.listPasskeys() });
  });

  app.delete('/api/auth/passkeys/:id', (req, res, next) => {
    try {
      authManager.deletePasskey(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/invite', (_req, res) => {
    res.json(authManager.createInviteCode());
  });

  // --- Protected system & terminal endpoints ---

  // System telemetry
  app.get('/api/system', async (_req, res, next) => {
    try {
      const info = await getSystemInfo();
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  // Homelab Quick Service Switcher (Flame UI discovery)
  app.get('/api/services', async (req, res, next) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const result = await flameServicesClient.getServices({ refresh });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Sessions CRUD
  app.get('/api/sessions', (_req, res) => {
    res.json({ sessions: ptyManager.listSessions() });
  });

  app.post('/api/sessions', (req, res, next) => {
    try {
      const { name, cwd, shell, cols, rows, tmuxSession } = req.body || {};
      const session = ptyManager.createSession({ name, cwd, shell, cols, rows, tmuxSession });
      res.status(201).json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/sessions/reorder', (req, res, next) => {
    try {
      const sessions = ptyManager.reorderSessions(req.body?.ids);
      res.json({ sessions });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/sessions/:id', (req, res, next) => {
    try {
      const session = ptyManager.renameSession(req.params.id, req.body?.name);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }
      res.json({ session });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/sessions/:id', (req, res) => {
    const deleted = ptyManager.deleteSession(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Session not found' });
    }
    res.json({ ok: true });
  });

  app.get('/api/sessions/:id/transcript', (req, res) => {
    const transcript = ptyManager.getTranscript(req.params.id);
    if (!transcript) {
      return res.status(404).json({ error: 'Session not found' });
    }
    const filename = `${sanitizeFilename(transcript.name)}-${req.params.id}.txt`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(transcript.text);
  });

  // tmux discovery
  app.get('/api/tmux', async (_req, res, next) => {
    try {
      const info = await getTmuxInfo();
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  // Files & Diffs Explorer endpoints
  app.get('/api/files/list', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const showHidden = req.query.showHidden === 'true' || req.query.showHidden === '1';
      const result = await listDirectory(requestedPath, { showHidden });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/read', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const maxBytes =
        req.query.maxBytes !== undefined && req.query.maxBytes !== ''
          ? Number(req.query.maxBytes)
          : undefined;
      const result = await readFileContent(requestedPath, maxBytes !== undefined ? { maxBytes } : {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/diffs/summary', async (req, res, next) => {
    try {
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

  // File actions (atomic write, pre-save diff, raw image/SVG preview, live log tail)
  app.put('/api/files/write', async (req, res, next) => {
    try {
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const hasExpectedMtime =
        body.expectedMtimeMs !== undefined && body.expectedMtimeMs !== null;
      const result = await writeFileAtomic(
        requestedPath,
        body.content,
        hasExpectedMtime ? { expectedMtimeMs: body.expectedMtimeMs } : {}
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/files/preview-diff', async (req, res, next) => {
    try {
      const body = req.body || {};
      const requestedPath = typeof body.path === 'string' ? body.path : '';
      const result = await previewUnsavedDiff(requestedPath, body.content);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/raw', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const result = await getRawPreviewFile(requestedPath);
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (result.isSvg) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      }
      res.send(result.buffer);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/tail', async (req, res, next) => {
    try {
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
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Global workspace search (ripgrep with Node fallback)
  app.get('/api/search', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const isRegex = req.query.regex === 'true' || req.query.regex === '1';
      const caseSensitive =
        req.query.caseSensitive === 'true' || req.query.caseSensitive === '1';
      const glob = typeof req.query.glob === 'string' ? req.query.glob : '';
      const maxResults =
        req.query.maxResults !== undefined && req.query.maxResults !== ''
          ? Number(req.query.maxResults)
          : undefined;
      const result = await searchWorkspace(requestedPath, {
        query,
        isRegex,
        caseSensitive,
        glob,
        ...(maxResults !== undefined ? { maxResults } : {}),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Interactive VCS (git / jj) actions
  app.get('/api/vcs/branches', async (req, res, next) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const result = await getVcsBranches(requestedPath);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/vcs/stage', async (req, res, next) => {
    try {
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

    if (!authManager.isAuthenticated(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const sessionId = match[1];
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, sessionId);
    });
  });

  wss.on('connection', (ws, _req, sessionId) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const attached = ptyManager.attachClient(sessionId, ws);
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
            ptyManager.writeInput(sessionId, msg.data);
          }
          break;
        case 'resize':
          ptyManager.resize(sessionId, msg.cols, msg.rows);
          break;
        case 'ping':
          ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
          break;
        case 'clear':
          ptyManager.clearScrollback(sessionId);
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
