import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { WebSocket } from 'ws';

import { parseHttpRange } from './fileActions.js';
import { buildContentDispositionAttachment, createTerminalServer } from './index.js';
import { stripAnsi } from './ptyManager.js';
import { SandboxManager } from './sandboxManager.js';
import { DEFAULT_MONGODB_URI } from './sessionStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_CLI_PATH = path.join(__dirname, 'authCli.js');

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString('utf8'));
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.predicate(parsed, messages)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });

    ws.waitFor = (predicate, timeoutMs = 5000, label = 'message') => {
      for (const m of messages) {
        if (predicate(m, messages)) return Promise.resolve(m);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error(`Timed out waiting for ${label}. Received: ${JSON.stringify(messages).slice(0, 400)}`));
        }, timeoutMs);
        waiters.push({ predicate, resolve: res, timer });
      });
    };

    ws.getOutputText = () =>
      messages
        .filter((m) => m.type === 'output')
        .map((m) => m.data)
        .join('');

    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', (err) => reject(err));
  });
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-test-'));
  const testTmuxName = `termocean_test_${process.pid}`;

  const instance = createTerminalServer({
    dataDir: tmpDir,
    authRequired: false,
    autoCreateDefault: true,
    token: '',
    mongoUri: '',
    flameApiUrl: '',
    flameDashboardUrl: '',
  });

  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  let passed = 0;
  async function test(name, fn) {
    process.stdout.write(`  - ${name} ... `);
    await fn();
    passed += 1;
    console.log('OK');
  }

  console.log(`Running Web-Terminal backend tests on ${baseUrl} (engine: ${instance.ptyManager.engine})`);

  try {
    await test('stripAnsi removes ANSI CSI/OSC sequences cleanly', async () => {
      const sample = '\x1b]0;title\x07\x1b[32mhello\x1b[0m \x1b[1;34mworld\x1b[0m\r\n';
      assert.equal(stripAnsi(sample), 'hello world\n');
    });

    await test('GET /api/health returns ok and uptimeSeconds', async () => {
      const res = await fetch(`${baseUrl}/api/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(typeof body.uptimeSeconds, 'number');
    });

    await test('GET /api/system returns complete host telemetry', async () => {
      // Wait briefly so CPU tick delta can be sampled cleanly
      await wait(400);
      const res = await fetch(`${baseUrl}/api/system`);
      assert.equal(res.status, 200);
      const sys = await res.json();
      for (const field of [
        'hostname',
        'platform',
        'distro',
        'kernel',
        'arch',
        'localIps',
        'uptimeSeconds',
        'cpuPercent',
        'cpuCores',
        'loadAvg',
        'memTotalBytes',
        'memUsedBytes',
        'diskTotalBytes',
        'diskUsedBytes',
        'diskMount',
        'shell',
        'user',
        'cwd',
      ]) {
        assert.ok(field in sys, `Missing system field: ${field}`);
      }
      assert.equal(sys.platform, 'linux');
      assert.ok(Array.isArray(sys.localIps));
      assert.ok(Array.isArray(sys.loadAvg) && sys.loadAvg.length === 3);
      assert.ok(sys.memTotalBytes > 0);
      assert.ok(sys.diskTotalBytes > 0);
      assert.ok(sys.cpuCores >= 1);
      assert.ok(sys.cpuPercent >= 0 && sys.cpuPercent <= 100);
    });

    await test('Auto-created default session is listed by GET /api/sessions', async () => {
      const res = await fetch(`${baseUrl}/api/sessions`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok(Array.isArray(body.sessions));
      assert.equal(body.sessions.length, 1);
      assert.equal(body.sessions[0].status, 'running');
      assert.ok(body.sessions[0].pid > 0);
    });

    let sessionId;
    await test('POST /api/sessions creates a session and PATCH renames it', async () => {
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test Shell', cols: 80, rows: 24 }),
      });
      assert.equal(createRes.status, 201);
      const { session } = await createRes.json();
      assert.ok(session.id);
      assert.equal(session.name, 'Test Shell');
      assert.equal(session.cols, 80);
      assert.equal(session.rows, 24);
      assert.equal(session.status, 'running');
      sessionId = session.id;

      const patchRes = await fetch(`${baseUrl}/api/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed Shell' }),
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.session.name, 'Renamed Shell');
    });

    await test('POST /api/sessions rejects unsafe tmuxSession names with 400', async () => {
      const res = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmuxSession: 'bad;rm -rf /' }),
      });
      assert.equal(res.status, 400);
    });

    await test('WS /ws/terminal/:id supports ready, history, ping/pong, commands, resize, and Ctrl+C', async () => {
      const { ws } = await connectWs(`${wsBase}/ws/terminal/${sessionId}`);

      const ready = await ws.waitFor((m) => m.type === 'ready', 3000, 'ready');
      assert.equal(ready.session.id, sessionId);
      assert.equal(ready.session.attachedClients, 1);

      const history = await ws.waitFor((m) => m.type === 'history', 3000, 'history');
      assert.equal(typeof history.data, 'string');

      // Ping/pong latency check
      const ts = Date.now();
      ws.send(JSON.stringify({ type: 'ping', ts }));
      const pong = await ws.waitFor((m) => m.type === 'pong' && m.ts === ts, 3000, 'pong');
      assert.equal(pong.ts, ts);

      // Run echo command
      ws.send(JSON.stringify({ type: 'input', data: 'echo "BACKEND_TEST_OK_42"\r' }));
      await ws.waitFor(
        () => ws.getOutputText().includes('BACKEND_TEST_OK_42'),
        5000,
        'echo output'
      );

      // Live resize check (TIOCSWINSZ) + resized broadcast + ultrawide clamp (up to 1000x300)
      ws.send(JSON.stringify({ type: 'resize', cols: 640, rows: 240 }));
      const wideResized = await ws.waitFor(
        (m) => m.type === 'resized' && m.cols === 640 && m.rows === 240,
        3000,
        'ultrawide resized broadcast'
      );
      assert.equal(wideResized.cols, 640);
      assert.equal(wideResized.rows, 240);

      ws.send(JSON.stringify({ type: 'resize', cols: 1500, rows: 400 }));
      const clampedResized = await ws.waitFor(
        (m) => m.type === 'resized' && m.cols === 1000 && m.rows === 300,
        3000,
        'clamped max resized broadcast'
      );
      assert.equal(clampedResized.cols, 1000);
      assert.equal(clampedResized.rows, 300);

      ws.send(JSON.stringify({ type: 'resize', cols: 132, rows: 42 }));
      await ws.waitFor(
        (m) => m.type === 'resized' && m.cols === 132 && m.rows === 42,
        3000,
        'resized broadcast'
      );
      await wait(150);
      ws.send(JSON.stringify({ type: 'input', data: 'echo "SZ=$(tput cols)x$(tput lines)"\r' }));
      await ws.waitFor(
        () => ws.getOutputText().includes('SZ=132x42'),
        5000,
        'resized tput output'
      );

      // Ctrl+C interrupts a sleeping foreground process
      ws.send(JSON.stringify({ type: 'input', data: 'sleep 30\r' }));
      await wait(250);
      ws.send(JSON.stringify({ type: 'input', data: '\x03' }));
      await wait(200);
      ws.send(JSON.stringify({ type: 'input', data: 'echo "AFTER_SIGINT_OK"\r' }));
      await ws.waitFor(
        () => ws.getOutputText().includes('AFTER_SIGINT_OK'),
        5000,
        'output after Ctrl+C'
      );

      ws.close();
      await wait(150);
    });

    await test('Scrollback persists across WebSocket reconnect and GET /transcript strips ANSI', async () => {
      // Check attachedClients dropped back to 0
      const listRes = await fetch(`${baseUrl}/api/sessions`);
      const listBody = await listRes.json();
      const target = listBody.sessions.find((s) => s.id === sessionId);
      assert.equal(target.attachedClients, 0);
      assert.equal(target.cols, 132);
      assert.equal(target.rows, 42);

      // Reconnect and check history
      const { ws } = await connectWs(`${wsBase}/ws/terminal/${sessionId}`);
      const history = await ws.waitFor((m) => m.type === 'history', 3000, 'reconnect history');
      assert.ok(history.data.includes('BACKEND_TEST_OK_42'), 'Expected scrollback to persist across reconnect');
      assert.ok(history.data.includes('SZ=132x42'), 'Expected resize output in scrollback');

      // Check transcript download endpoint
      const trRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/transcript`);
      assert.equal(trRes.status, 200);
      assert.ok(trRes.headers.get('content-type')?.includes('text/plain'));
      assert.ok(trRes.headers.get('content-disposition')?.includes('attachment'));
      const trText = await trRes.text();
      assert.ok(trText.includes('BACKEND_TEST_OK_42'));
      assert.ok(!trText.includes('\x1b['), 'Transcript should strip ANSI CSI escapes');

      // Test clear message
      ws.send(JSON.stringify({ type: 'clear' }));
      await wait(100);
      ws.close();
      await wait(100);

      const { ws: ws2 } = await connectWs(`${wsBase}/ws/terminal/${sessionId}`);
      const clearedHistory = await ws2.waitFor((m) => m.type === 'history', 3000, 'cleared history');
      assert.equal(clearedHistory.data, '');
      ws2.close();
      await wait(100);
    });

    await test('WS /ws/terminal/unknown sends error and closes cleanly', async () => {
      const { ws } = await connectWs(`${wsBase}/ws/terminal/doesnotexist`);
      const errMsg = await ws.waitFor((m) => m.type === 'error', 3000, 'error');
      assert.ok(errMsg.message.toLowerCase().includes('not found'));
      await new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once('close', resolve);
      });
    });

    await test('GET /api/tmux and tmuxSession attach work cleanly', async () => {
      const res = await fetch(`${baseUrl}/api/tmux`);
      assert.equal(res.status, 200);
      const tmuxInfo = await res.json();
      assert.equal(tmuxInfo.available, true);
      assert.ok(Array.isArray(tmuxInfo.sessions));

      // Create a tmux-backed session
      const createRes = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmuxSession: testTmuxName, cols: 90, rows: 25 }),
      });
      assert.equal(createRes.status, 201);
      const { session } = await createRes.json();
      assert.equal(session.tmuxSession, testTmuxName);

      await wait(400);
      const listRes = await fetch(`${baseUrl}/api/tmux`);
      const afterTmux = await listRes.json();
      assert.ok(
        afterTmux.sessions.some((s) => s.name === testTmuxName),
        'Expected newly created tmux session in GET /api/tmux'
      );

      // Cleanup session & tmux session
      await fetch(`${baseUrl}/api/sessions/${session.id}`, { method: 'DELETE' });
      try {
        execFileSync('tmux', ['kill-session', '-t', testTmuxName], { stdio: 'ignore' });
      } catch {
        // already closed
      }
    });

    await test('DELETE /api/sessions/:id removes session and returns 404 thereafter', async () => {
      const delRes = await fetch(`${baseUrl}/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { ok: true });

      const delAgain = await fetch(`${baseUrl}/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.equal(delAgain.status, 404);
    });

    await test('Auto-generated Console names pick lowest unused integer and never duplicate after delete or rename', async () => {
      const namingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-naming-test-'));
      const namingServer = createTerminalServer({
        dataDir: namingDir,
        authRequired: false,
        autoCreateDefault: false,
        token: '',
        mongoUri: '',
      });
      await new Promise((resolve) => namingServer.server.listen(0, '127.0.0.1', resolve));
      const namingPort = namingServer.server.address().port;
      const namingBase = `http://127.0.0.1:${namingPort}`;

      const create = async (body = {}) => {
        const res = await fetch(`${namingBase}/api/sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 201);
        return (await res.json()).session;
      };

      try {
        // Exact repro: create Console 1, create Console 2, delete Console 1, create again -> Console 1 (not duplicate Console 2)
        const s1 = await create();
        assert.equal(s1.name, 'Console 1');

        const s2 = await create();
        assert.equal(s2.name, 'Console 2');

        const delRes = await fetch(`${namingBase}/api/sessions/${s1.id}`, { method: 'DELETE' });
        assert.equal(delRes.status, 200);

        const s3 = await create();
        assert.equal(s3.name, 'Console 1');

        // Rename another session to "Console 3" and verify next auto-generated name skips Console 3 cleanly
        const s4 = await create({ name: 'Scratch' });
        assert.equal(s4.name, 'Scratch');

        const patchRes = await fetch(`${namingBase}/api/sessions/${s4.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Console 3' }),
        });
        assert.equal(patchRes.status, 200);

        const s5 = await create();
        assert.equal(s5.name, 'Console 4');

        // Case-insensitive match check: rename s5 to lowercase "console 5" -> next auto-generated skips 5 (takes 4 since 4 was freed)
        const patchLowerRes = await fetch(`${namingBase}/api/sessions/${s5.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'console 5' }),
        });
        assert.equal(patchLowerRes.status, 200);

        const s6 = await create();
        assert.equal(s6.name, 'Console 4');

        const s7 = await create();
        assert.equal(s7.name, 'Console 6');

        // Verify all active session names are unique
        const listRes = await fetch(`${namingBase}/api/sessions`);
        const { sessions } = await listRes.json();
        const normalized = sessions.map((s) => s.name.trim().toLowerCase());
        assert.equal(new Set(normalized).size, normalized.length);
      } finally {
        await namingServer.close();
        fs.rmSync(namingDir, { recursive: true, force: true });
      }
    });

    await test('Optional TERMINAL_GUI_TOKEN protects /api/* and /ws/*', async () => {
      const tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-token-test-'));
      const authed = createTerminalServer({
        dataDir: tokenDir,
        authRequired: false,
        autoCreateDefault: true,
        token: 'super-secret-token',
        mongoUri: '',
      });
      await new Promise((resolve) => authed.server.listen(0, '127.0.0.1', resolve));
      const authPort = authed.server.address().port;
      try {
        // Health stays open
        const healthRes = await fetch(`http://127.0.0.1:${authPort}/api/health`);
        assert.equal(healthRes.status, 200);

        // Protected API fails without token
        const unauthRes = await fetch(`http://127.0.0.1:${authPort}/api/sessions`);
        assert.equal(unauthRes.status, 401);

        // Files, Diffs, VCS & Services endpoints must also reject unauthenticated requests with 401
        for (const ep of [
          { method: 'GET', path: '/api/services' },
          { method: 'GET', path: '/api/files/list' },
          { method: 'GET', path: '/api/files/read?path=/etc/hostname' },
          { method: 'POST', path: '/api/files/lint' },
          { method: 'PUT', path: '/api/files/write' },
          { method: 'POST', path: '/api/files/preview-diff' },
          { method: 'GET', path: '/api/files/raw?path=/tmp/a.png' },
          { method: 'GET', path: '/api/files/tail?path=/etc/hostname' },
          { method: 'GET', path: '/api/diffs/summary' },
          { method: 'GET', path: '/api/diffs/file?file=README.md' },
          { method: 'GET', path: '/api/vcs/branches' },
          { method: 'POST', path: '/api/vcs/commit' },
        ]) {
          const r = await fetch(`http://127.0.0.1:${authPort}${ep.path}`, {
            method: ep.method,
            ...(ep.method !== 'GET'
              ? { headers: { 'Content-Type': 'application/json' }, body: '{}' }
              : {}),
          });
          assert.equal(r.status, 401, `Expected 401 on unauthenticated ${ep.method} ${ep.path}`);
        }

        // Protected API succeeds with Bearer header
        const bearerRes = await fetch(`http://127.0.0.1:${authPort}/api/sessions`, {
          headers: { Authorization: 'Bearer super-secret-token' },
        });
        assert.equal(bearerRes.status, 200);
        const { sessions } = await bearerRes.json();
        const sid = sessions[0].id;

        const authedFilesRes = await fetch(
          `http://127.0.0.1:${authPort}/api/files/list?path=${encodeURIComponent(tokenDir)}`,
          { headers: { Authorization: 'Bearer super-secret-token' } }
        );
        assert.equal(authedFilesRes.status, 200);

        // Protected API succeeds with ?token= query param
        const queryRes = await fetch(
          `http://127.0.0.1:${authPort}/api/sessions?token=super-secret-token`
        );
        assert.equal(queryRes.status, 200);

        // WS rejected without token
        await assert.rejects(
          () => connectWs(`ws://127.0.0.1:${authPort}/ws/terminal/${sid}`),
          /401/
        );

        // WS accepted with ?token=
        const { ws } = await connectWs(
          `ws://127.0.0.1:${authPort}/ws/terminal/${sid}?token=super-secret-token`
        );
        await ws.waitFor((m) => m.type === 'ready', 3000, 'authed ready');
        ws.close();
      } finally {
        await authed.close();
        fs.rmSync(tokenDir, { recursive: true, force: true });
      }
    });

    // =========================================================================
    // Passkey Authentication Suite (AUTH_REQUIRED=true in isolated DATA_DIR)
    // =========================================================================
    console.log('\nRunning Passkey Auth security & CLI tests (AUTH_REQUIRED=true)');

    const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-passkey-test-'));
    const passkeyServer = createTerminalServer({
      dataDir: authDir,
      authRequired: true,
      token: '',
      mongoUri: '',
    });
    await new Promise((resolve) => passkeyServer.server.listen(0, '127.0.0.1', resolve));
    const pkPort = passkeyServer.server.address().port;
    const pkBase = `http://127.0.0.1:${pkPort}`;
    const pkWsBase = `ws://127.0.0.1:${pkPort}`;

    try {
      await test('Bootstraps auth.json & .setup-code (chmod 0600) and skips auto-spawning idle PTY', async () => {
        assert.equal(passkeyServer.ptyManager.listSessions().length, 0);

        const authJsonPath = path.join(authDir, 'auth.json');
        const setupCodePath = path.join(authDir, '.setup-code');
        assert.ok(fs.existsSync(authJsonPath), 'auth.json should exist');
        assert.ok(fs.existsSync(setupCodePath), '.setup-code should exist');

        const authMode = fs.statSync(authJsonPath).mode & 0o777;
        const codeMode = fs.statSync(setupCodePath).mode & 0o777;
        assert.equal(authMode, 0o600, `Expected auth.json mode 0600, got ${authMode.toString(8)}`);
        assert.equal(codeMode, 0o600, `Expected .setup-code mode 0600, got ${codeMode.toString(8)}`);

        const setupCode = fs.readFileSync(setupCodePath, 'utf8').trim();
        assert.match(setupCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      });

      await test('Unauthenticated /api/system, /api/sessions, /api/tmux, /api/auth/passkeys, and WS all return 401', async () => {
        for (const ep of [
          '/api/system',
          '/api/services',
          '/api/sessions',
          '/api/tmux',
          '/api/auth/passkeys',
          '/api/files/list',
          '/api/files/read?path=/etc/hostname',
          '/api/files/raw?path=/tmp/a.png',
          '/api/files/tail?path=/etc/hostname',
          '/api/diffs/summary',
          '/api/diffs/file?file=README.md',
          '/api/vcs/branches',
        ]) {
          const res = await fetch(`${pkBase}${ep}`);
          assert.equal(res.status, 401, `Expected 401 on GET ${ep}, got ${res.status}`);
          const body = await res.json();
          assert.equal(body.error, 'Authentication required');
        }

        for (const mut of [
          { method: 'POST', path: '/api/files/lint' },
          { method: 'PUT', path: '/api/files/write' },
          { method: 'POST', path: '/api/vcs/commit' },
        ]) {
          const res = await fetch(`${pkBase}${mut.path}`, {
            method: mut.method,
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          });
          assert.equal(res.status, 401, `Expected 401 on ${mut.method} ${mut.path}, got ${res.status}`);
        }

        const postSession = await fetch(`${pkBase}/api/sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Blocked' }),
        });
        assert.equal(postSession.status, 401);

        const postInvite = await fetch(`${pkBase}/api/auth/invite`, { method: 'POST' });
        assert.equal(postInvite.status, 401);

        await assert.rejects(
          () => connectWs(`${pkWsBase}/ws/terminal/fake`),
          /401/
        );
      });

      await test('GET /api/health and GET /api/auth/status are public and resolve RP ID / origin dynamically', async () => {
        const healthRes = await fetch(`${pkBase}/api/health`);
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.equal(health.ok, true);

        // Direct 127.0.0.1 request -> IPv4 is not a valid WebAuthn RP ID
        const ipRes = await fetch(`${pkBase}/api/auth/status`);
        assert.equal(ipRes.status, 200);
        const ipStatus = await ipRes.json();
        assert.equal(ipStatus.authRequired, true);
        assert.equal(ipStatus.authenticated, false);
        assert.equal(ipStatus.hasPasskeys, false);
        assert.equal(ipStatus.passkeyCount, 0);
        assert.equal(ipStatus.rpId, '127.0.0.1');
        assert.equal(ipStatus.isSecureOrigin, false);

        // Reverse-proxied HTTPS domain -> valid secure WebAuthn origin
        const proxyRes = await fetch(`${pkBase}/api/auth/status`, {
          headers: {
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'terminal.example.com',
          },
        });
        assert.equal(proxyRes.status, 200);
        const proxyStatus = await proxyRes.json();
        assert.equal(proxyStatus.rpId, 'terminal.example.com');
        assert.equal(proxyStatus.origin, 'https://terminal.example.com');
        assert.equal(proxyStatus.isSecureOrigin, true);

        // Localhost HTTP -> valid secure WebAuthn origin
        const localRes = await fetch(`${pkBase}/api/auth/status`, {
          headers: {
            'X-Forwarded-Host': `localhost:${pkPort}`,
          },
        });
        const localStatus = await localRes.json();
        assert.equal(localStatus.rpId, 'localhost');
        assert.equal(localStatus.isSecureOrigin, true);
      });

      await test('POST /api/auth/login/options returns 400 when no passkeys are registered', async () => {
        const res = await fetch(`${pkBase}/api/auth/login/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 400);
      });

      await test('POST /api/auth/register/options rejects bad setup code with 403 and accepts valid code', async () => {
        const badRes = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ setupCode: 'WRONG-CODE-1234-5678', name: 'Bad' }),
        });
        assert.equal(badRes.status, 403);

        const missingRes = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(missingRes.status, 403);

        const validCode = fs.readFileSync(path.join(authDir, '.setup-code'), 'utf8').trim();
        const okRes = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'terminal.example.com',
          },
          body: JSON.stringify({ setupCode: validCode, name: 'Primary Laptop' }),
        });
        assert.equal(okRes.status, 200);
        const body = await okRes.json();
        assert.ok(body.challengeId && typeof body.challengeId === 'string');
        assert.ok(body.options && typeof body.options.challenge === 'string');
        assert.equal(body.options.rp.id, 'terminal.example.com');
        assert.equal(body.options.rp.name, 'Web-Terminal');
        assert.equal(body.options.user.name, 'admin');
      });

      await test('Signed wt_session cookie grants REST + WS access, invite works, and passkey revocation invalidates sessions immediately', async () => {
        // Seed two synthetic passkeys directly into auth.json to test session signing, WS cookie auth, and revocation
        const authJsonPath = path.join(authDir, 'auth.json');
        const state = JSON.parse(fs.readFileSync(authJsonPath, 'utf8'));
        const now = new Date().toISOString();
        state.passkeys = [
          {
            id: 'cred-primary-test-1',
            publicKey: Buffer.from('fake-pubkey-1').toString('base64url'),
            counter: 0,
            transports: ['internal'],
            deviceType: 'multiDevice',
            backedUp: true,
            name: 'Primary Laptop',
            createdAt: now,
            lastUsedAt: now,
          },
          {
            id: 'cred-backup-test-2',
            publicKey: Buffer.from('fake-pubkey-2').toString('base64url'),
            counter: 0,
            transports: ['usb'],
            deviceType: 'singleDevice',
            backedUp: false,
            name: 'Backup Key',
            createdAt: now,
            lastUsedAt: now,
          },
        ];
        state.setupCode = null;
        fs.writeFileSync(authJsonPath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });

        const primaryToken = passkeyServer.authManager.createSessionToken({
          passkeyId: 'cred-primary-test-1',
          passkeyName: 'Primary Laptop',
        });
        const backupToken = passkeyServer.authManager.createSessionToken({
          passkeyId: 'cred-backup-test-2',
          passkeyName: 'Backup Key',
        });
        const primaryCookie = `wt_session=${primaryToken}`;
        const backupCookie = `wt_session=${backupToken}`;

        // Verify authenticated status reflects current passkey
        const statusRes = await fetch(`${pkBase}/api/auth/status`, {
          headers: { Cookie: primaryCookie },
        });
        assert.equal(statusRes.status, 200);
        const status = await statusRes.json();
        assert.equal(status.authenticated, true);
        assert.equal(status.hasPasskeys, true);
        assert.equal(status.passkeyCount, 2);
        assert.equal(status.currentPasskeyId, 'cred-primary-test-1');
        assert.equal(status.currentPasskeyName, 'Primary Laptop');

        // REST endpoints succeed with wt_session cookie
        const sysRes = await fetch(`${pkBase}/api/system`, {
          headers: { Cookie: primaryCookie },
        });
        assert.equal(sysRes.status, 200);

        const createSessRes = await fetch(`${pkBase}/api/sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: primaryCookie },
          body: JSON.stringify({ name: 'Authed Console' }),
        });
        assert.equal(createSessRes.status, 201);
        const { session: authedSession } = await createSessRes.json();

        // WS succeeds with wt_session cookie
        const { ws } = await connectWs(`${pkWsBase}/ws/terminal/${authedSession.id}`, {
          Cookie: primaryCookie,
        });
        await ws.waitFor((m) => m.type === 'ready', 3000, 'cookie-authed ws ready');
        ws.close();

        // Tampered session cookie is rejected
        const tamperedRes = await fetch(`${pkBase}/api/sessions`, {
          headers: { Cookie: `wt_session=${primaryToken}tampered` },
        });
        assert.equal(tamperedRes.status, 401);

        // Unauthenticated register/options rejected with 401 when passkeys exist
        const unauthReg = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(unauthReg.status, 401);

        // POST /api/auth/invite creates 15-min code that lets an unauthenticated device request register/options
        const inviteRes = await fetch(`${pkBase}/api/auth/invite`, {
          method: 'POST',
          headers: { Cookie: primaryCookie },
        });
        assert.equal(inviteRes.status, 200);
        const { code: inviteCode, expiresAt } = await inviteRes.json();
        assert.match(inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
        assert.ok(Date.parse(expiresAt) > Date.now());

        const inviteRegRes = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'terminal.example.com',
          },
          body: JSON.stringify({ setupCode: inviteCode, name: 'Phone' }),
        });
        assert.equal(inviteRegRes.status, 200);
        const inviteRegBody = await inviteRegRes.json();
        assert.equal(inviteRegBody.options.excludeCredentials.length, 2);

        // Backup passkey cookie works before revocation
        const beforeRevoke = await fetch(`${pkBase}/api/sessions`, {
          headers: { Cookie: backupCookie },
        });
        assert.equal(beforeRevoke.status, 200);

        // Revoke Backup Key via DELETE /api/auth/passkeys/:id
        const delRes = await fetch(`${pkBase}/api/auth/passkeys/cred-backup-test-2`, {
          method: 'DELETE',
          headers: { Cookie: primaryCookie },
        });
        assert.equal(delRes.status, 200);

        // Backup Key session cookie is IMMEDIATELY invalidated on REST and WS!
        const afterRevokeRest = await fetch(`${pkBase}/api/sessions`, {
          headers: { Cookie: backupCookie },
        });
        assert.equal(afterRevokeRest.status, 401);

        await assert.rejects(
          () => connectWs(`${pkWsBase}/ws/terminal/${authedSession.id}`, { Cookie: backupCookie }),
          /401/
        );

        // Refuses to delete the last remaining passkey
        const delLast = await fetch(`${pkBase}/api/auth/passkeys/cred-primary-test-1`, {
          method: 'DELETE',
          headers: { Cookie: primaryCookie },
        });
        assert.equal(delLast.status, 400);
        const delLastBody = await delLast.json();
        assert.equal(delLastBody.error, 'Cannot delete the last remaining passkey');

        // POST /api/auth/logout clears wt_session cookie
        const logoutRes = await fetch(`${pkBase}/api/auth/logout`, {
          method: 'POST',
          headers: { Cookie: primaryCookie },
        });
        assert.equal(logoutRes.status, 200);
        const setCookie = logoutRes.headers.get('set-cookie') || '';
        assert.ok(setCookie.includes('wt_session=;') && setCookie.includes('Max-Age=0'));

        // authCli.js status, invite, and reset work via DATA_DIR and sync immediately to running server
        // Isolate DOCKER_BIN so running unit tests never stops live host sandbox containers
        const cliEnv = { ...process.env, DATA_DIR: authDir, DOCKER_BIN: '/nonexistent-docker' };
        const statusOut = execFileSync(process.execPath, [AUTH_CLI_PATH, 'status'], {
          env: cliEnv,
          encoding: 'utf8',
        });
        assert.ok(statusOut.includes('Primary Laptop'));

        const inviteOut = execFileSync(process.execPath, [AUTH_CLI_PATH, 'invite'], {
          env: cliEnv,
          encoding: 'utf8',
        });
        const cliInviteMatch = inviteOut.match(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);
        assert.ok(cliInviteMatch, 'Expected CLI invite output to contain a setup code');
        const cliInviteReg = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ setupCode: cliInviteMatch[0] }),
        });
        assert.equal(cliInviteReg.status, 200);

        const resetOut = execFileSync(process.execPath, [AUTH_CLI_PATH, 'reset'], {
          env: cliEnv,
          encoding: 'utf8',
        });
        const resetCodeMatch = resetOut.match(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);
        assert.ok(resetCodeMatch, 'Expected CLI reset output to contain a fresh bootstrap code');

        // After reset, primaryCookie is immediately invalidated and hasPasskeys is false!
        const postResetSess = await fetch(`${pkBase}/api/sessions`, {
          headers: { Cookie: primaryCookie },
        });
        assert.equal(postResetSess.status, 401);

        const postResetStatus = await (await fetch(`${pkBase}/api/auth/status`)).json();
        assert.equal(postResetStatus.hasPasskeys, false);
        assert.equal(postResetStatus.passkeyCount, 0);

        const postResetReg = await fetch(`${pkBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ setupCode: resetCodeMatch[0] }),
        });
        assert.equal(postResetReg.status, 200);
      });
    } finally {
      await passkeyServer.close();
      fs.rmSync(authDir, { recursive: true, force: true });
    }

    // --- MongoDB session persistence tests ---
    const mongoUri = process.env.MONGODB_URI || DEFAULT_MONGODB_URI;
    const mongoTestDb = `web_terminal_test_${process.pid}`;
    let mongoAvailable = false;
    {
      const probe = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 });
      try {
        await probe.connect();
        await probe.db('admin').command({ ping: 1 });
        mongoAvailable = true;
      } catch {
        mongoAvailable = false;
      } finally {
        await probe.close().catch(() => {});
      }
    }

    if (mongoAvailable) {
      await test('MongoDB persists sessions, live cwd, scrollback, order, exit status, and deletions across restarts', async () => {
        const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-mongo-test-'));
        let s1 = null;
        let s2 = null;
        let s3 = null;
        try {
          // --- Boot Server 1 ---
          const noopSandbox = new SandboxManager({
            workspacesDir: path.join(persistDir, 'workspaces'),
            dockerBin: '/nonexistent-docker',
          });
          s1 = createTerminalServer({
            dataDir: persistDir,
            authRequired: false,
            autoCreateDefault: false,
            token: '',
            mongoUri,
            mongoDb: mongoTestDb,
            sandboxManager: noopSandbox,
            persistDebounceMs: 100,
            persistMaxWaitMs: 300,
          });
          const init1 = await s1.init();
          assert.equal(init1.persistence.connected, true);
          assert.equal(init1.persistence.engine, 'mongodb');
          assert.equal(init1.persistence.db, mongoTestDb);

          await new Promise((resolve) => s1.server.listen(0, '127.0.0.1', resolve));
          const p1 = s1.server.address().port;
          const url1 = `http://127.0.0.1:${p1}`;
          const wsUrl1 = `ws://127.0.0.1:${p1}`;

          const health1 = await (await fetch(`${url1}/api/health`)).json();
          assert.equal(health1.persistence.connected, true);
          assert.equal(health1.persistence.db, mongoTestDb);

          const resA = await fetch(`${url1}/api/sessions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Alpha' }),
          });
          assert.equal(resA.status, 201);
          const sessA = (await resA.json()).session;

          const resB = await fetch(`${url1}/api/sessions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Beta' }),
          });
          assert.equal(resB.status, 201);
          const sessB = (await resB.json()).session;

          // Rename Beta
          const renameRes = await fetch(`${url1}/api/sessions/${sessB.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Beta Renamed' }),
          });
          assert.equal(renameRes.status, 200);

          // Reorder to [Beta, Alpha]
          const reorderRes = await fetch(`${url1}/api/sessions/reorder`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [sessB.id, sessA.id] }),
          });
          assert.equal(reorderRes.status, 200);
          const reordered = (await reorderRes.json()).sessions;
          assert.deepEqual(
            reordered.map((s) => s.id),
            [sessB.id, sessA.id]
          );

          // Run cd /tmp + marker in Beta (use printf split so PTY input echo doesn't match prematurely)
          const { ws: wsB } = await connectWs(`${wsUrl1}/ws/terminal/${sessB.id}`);
          await wsB.waitFor((m) => m.type === 'history');
          wsB.send(
            JSON.stringify({
              type: 'input',
              data: "cd /tmp && printf 'MONGO_PERSIST_%s\\n' 'MARKER_12345'\r",
            })
          );
          await wsB.waitFor(() => wsB.getOutputText().includes('MONGO_PERSIST_MARKER_12345'), 5000, 'Beta marker');
          wsB.close();

          // Exit Alpha with exit code 7
          const { ws: wsA } = await connectWs(`${wsUrl1}/ws/terminal/${sessA.id}`);
          await wsA.waitFor((m) => m.type === 'history');
          wsA.send(JSON.stringify({ type: 'input', data: 'echo ALPHA_BYE_777 && exit 7\r' }));
          const exitMsg = await wsA.waitFor((m) => m.type === 'exit', 5000, 'Alpha exit');
          assert.equal(exitMsg.exitCode, 7);
          wsA.close();

          // Graceful shutdown flushes state to MongoDB without deleting records
          await s1.close();
          s1 = null;

          // --- Boot Server 2 (should restore both sessions from MongoDB) ---
          s2 = createTerminalServer({
            dataDir: persistDir,
            authRequired: false,
            autoCreateDefault: false,
            token: '',
            mongoUri,
            mongoDb: mongoTestDb,
            sandboxManager: noopSandbox,
            persistDebounceMs: 100,
            persistMaxWaitMs: 300,
          });
          const init2 = await s2.init();
          assert.equal(init2.restored.restoredCount, 2);
          assert.equal(init2.restored.runningCount, 1);
          assert.equal(init2.restored.exitedCount, 1);

          await new Promise((resolve) => s2.server.listen(0, '127.0.0.1', resolve));
          const p2 = s2.server.address().port;
          const url2 = `http://127.0.0.1:${p2}`;
          const wsUrl2 = `ws://127.0.0.1:${p2}`;

          const list2 = (await (await fetch(`${url2}/api/sessions`)).json()).sessions;
          assert.equal(list2.length, 2);
          assert.deepEqual(
            list2.map((s) => s.id),
            [sessB.id, sessA.id]
          );
          assert.equal(list2[0].name, 'Beta Renamed');
          assert.equal(list2[0].status, 'running');
          assert.equal(list2[0].cwd, '/tmp');
          assert.equal(list2[1].name, 'Alpha');
          assert.equal(list2[1].status, 'exited');
          assert.equal(list2[1].exitCode, 7);

          // Verify Beta replays old scrollback AND is live in /tmp
          const { ws: wsB2 } = await connectWs(`${wsUrl2}/ws/terminal/${sessB.id}`);
          const histB2 = await wsB2.waitFor((m) => m.type === 'history', 5000, 'Beta restored history');
          assert.ok(
            histB2.data.includes('MONGO_PERSIST_MARKER_12345'),
            'Expected restored history to contain prior scrollback marker'
          );
          wsB2.send(
            JSON.stringify({
              type: 'input',
              data: "pwd && printf 'RESTORED_%s\\n' 'LIVE_OK'\r",
            })
          );
          await wsB2.waitFor(
            () => wsB2.getOutputText().includes('/tmp') && wsB2.getOutputText().includes('RESTORED_LIVE_OK'),
            5000,
            'Beta live pwd after restore'
          );
          wsB2.close();

          // Verify Alpha transcript is still downloadable after restart
          const trRes = await fetch(`${url2}/api/sessions/${sessA.id}/transcript`);
          assert.equal(trRes.status, 200);
          const trText = await trRes.text();
          assert.ok(trText.includes('ALPHA_BYE_777'));

          // Delete Alpha explicitly -> must be removed from MongoDB
          const delA = await fetch(`${url2}/api/sessions/${sessA.id}`, { method: 'DELETE' });
          assert.equal(delA.status, 200);
          await s2.ptyManager.flush();

          await s2.close();
          s2 = null;

          // --- Boot Server 3 (only Beta should remain) ---
          s3 = createTerminalServer({
            dataDir: persistDir,
            authRequired: false,
            autoCreateDefault: false,
            token: '',
            mongoUri,
            mongoDb: mongoTestDb,
            sandboxManager: noopSandbox,
          });
          const init3 = await s3.init();
          assert.equal(init3.restored.restoredCount, 1);
          assert.equal(init3.restored.runningCount, 1);
          assert.equal(init3.restored.exitedCount, 0);

          const remaining = s3.ptyManager.listSessions();
          assert.equal(remaining.length, 1);
          assert.equal(remaining[0].id, sessB.id);
          assert.equal(remaining[0].name, 'Beta Renamed');

          await s3.close();
          s3 = null;
        } finally {
          if (s1) await s1.close().catch(() => {});
          if (s2) await s2.close().catch(() => {});
          if (s3) await s3.close().catch(() => {});
          fs.rmSync(persistDir, { recursive: true, force: true });
          const cleanup = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 });
          try {
            await cleanup.connect();
            await cleanup.db(mongoTestDb).dropDatabase();
          } finally {
            await cleanup.close().catch(() => {});
          }
        }
      });
    } else {
      console.log('  - (skipped MongoDB persistence test: MongoDB not reachable)');
    }

    // =========================================================================
    // Files & Diffs Explorer API Suite
    // =========================================================================
    console.log('\nRunning Files & Diffs Explorer tests');

    await test('GET /api/files/list lists directories sorted dirs-first, respects showHidden, parentPath, ~, and errors', async () => {
      const fxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-files-test-'));
      try {
        fs.mkdirSync(path.join(fxDir, 'zebra-dir'));
        fs.mkdirSync(path.join(fxDir, 'Alpha-Dir'));
        fs.mkdirSync(path.join(fxDir, '.hidden-dir'));
        fs.writeFileSync(path.join(fxDir, 'beta.txt'), 'hello\n');
        fs.writeFileSync(path.join(fxDir, 'apple.ts'), 'export const x = 1;\n');
        fs.writeFileSync(path.join(fxDir, '.secret'), 'top-secret\n');
        fs.symlinkSync(path.join(fxDir, 'beta.txt'), path.join(fxDir, 'link-to-beta'));

        // Default: hidden files excluded
        const res = await fetch(`${baseUrl}/api/files/list?path=${encodeURIComponent(fxDir)}`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.path, fxDir);
        assert.equal(body.parentPath, path.dirname(fxDir));
        assert.equal(body.isRepo, false);
        assert.equal(body.repoRoot, null);
        assert.equal(body.vcs, null);

        const names = body.entries.map((e) => e.name);
        assert.deepEqual(names, ['Alpha-Dir', 'zebra-dir', 'apple.ts', 'beta.txt', 'link-to-beta']);
        assert.equal(body.entries[0].type, 'dir');
        assert.equal(body.entries[0].ext, '');
        assert.equal(body.entries[2].type, 'file');
        assert.equal(body.entries[2].ext, '.ts');
        assert.equal(body.entries[4].type, 'symlink');
        assert.ok(body.entries.every((e) => e.isHidden === false));

        // showHidden=true includes hidden dir & file
        const hiddenRes = await fetch(
          `${baseUrl}/api/files/list?path=${encodeURIComponent(fxDir)}&showHidden=true`
        );
        assert.equal(hiddenRes.status, 200);
        const hiddenBody = await hiddenRes.json();
        const hiddenNames = hiddenBody.entries.map((e) => e.name);
        assert.ok(hiddenNames.includes('.hidden-dir'));
        assert.ok(hiddenNames.includes('.secret'));
        assert.equal(hiddenBody.entries.find((e) => e.name === '.secret').isHidden, true);

        // Missing directory -> 404
        const missingRes = await fetch(
          `${baseUrl}/api/files/list?path=${encodeURIComponent(path.join(fxDir, 'does-not-exist'))}`
        );
        assert.equal(missingRes.status, 404);

        // File instead of directory -> 400
        const notDirRes = await fetch(
          `${baseUrl}/api/files/list?path=${encodeURIComponent(path.join(fxDir, 'beta.txt'))}`
        );
        assert.equal(notDirRes.status, 400);

        // Default path and '~' expand to os.homedir()
        const homeRes = await fetch(`${baseUrl}/api/files/list`);
        assert.equal(homeRes.status, 200);
        assert.equal((await homeRes.json()).path, os.homedir());

        const tildeRes = await fetch(`${baseUrl}/api/files/list?path=~`);
        assert.equal(tildeRes.status, 200);
        assert.equal((await tildeRes.json()).path, os.homedir());
      } finally {
        fs.rmSync(fxDir, { recursive: true, force: true });
      }
    });

    await test('GET /api/files/read handles text, language detection, binary files, truncation, and errors', async () => {
      const rdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-read-test-'));
      try {
        const tsFile = path.join(rdDir, 'sample.tsx');
        fs.writeFileSync(tsFile, 'export function App() {\n  return <div />;\n}\n');

        const dockerFile = path.join(rdDir, 'Dockerfile');
        fs.writeFileSync(dockerFile, 'FROM node:22\nWORKDIR /app\n');

        const binFile = path.join(rdDir, 'image.bin');
        fs.writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));

        const bigFile = path.join(rdDir, 'large.txt');
        fs.writeFileSync(bigFile, '0123456789\n'.repeat(100)); // 1100 bytes

        // Text file
        const tsRes = await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(tsFile)}`);
        assert.equal(tsRes.status, 200);
        const tsBody = await tsRes.json();
        assert.equal(tsBody.name, 'sample.tsx');
        assert.equal(tsBody.ext, '.tsx');
        assert.equal(tsBody.language, 'tsx');
        assert.equal(tsBody.isBinary, false);
        assert.equal(tsBody.truncated, false);
        assert.equal(tsBody.lineCount, 3);
        assert.ok(tsBody.content.includes('export function App'));

        // Dockerfile language detection
        const dockRes = await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(dockerFile)}`);
        assert.equal(dockRes.status, 200);
        assert.equal((await dockRes.json()).language, 'dockerfile');

        // Binary detection
        const binRes = await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(binFile)}`);
        assert.equal(binRes.status, 200);
        const binBody = await binRes.json();
        assert.equal(binBody.isBinary, true);
        assert.equal(binBody.content, '');
        assert.equal(binBody.lineCount, 0);

        // Truncation
        const truncRes = await fetch(
          `${baseUrl}/api/files/read?path=${encodeURIComponent(bigFile)}&maxBytes=22`
        );
        assert.equal(truncRes.status, 200);
        const truncBody = await truncRes.json();
        assert.equal(truncBody.truncated, true);
        assert.equal(truncBody.size, 1100);
        assert.equal(Buffer.byteLength(truncBody.content, 'utf8'), 22);
        assert.equal(truncBody.lineCount, 2);

        // Directory -> 400, Missing -> 404
        assert.equal(
          (await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(rdDir)}`)).status,
          400
        );
        assert.equal(
          (await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(path.join(rdDir, 'nope.txt'))}`)).status,
          404
        );
      } finally {
        fs.rmSync(rdDir, { recursive: true, force: true });
      }
    });

    await test('GET /api/diffs/summary and /api/diffs/file handle git working tree, commits, hunks, untracked files, and security checks', async () => {
      const nonRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-nonrepo-'));
      const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-gitdiff-'));
      const outsideFile = path.join(nonRepoDir, 'outside-secret.txt');
      fs.writeFileSync(outsideFile, 'SECRET_OUTSIDE_REPO\n');

      const git = (args) =>
        execFileSync('git', args, {
          cwd: repoDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test User',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test User',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
        }).trim();

      try {
        // Non-repo directory returns clean empty summary
        const nonRepoRes = await fetch(
          `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(nonRepoDir)}`
        );
        assert.equal(nonRepoRes.status, 200);
        assert.deepEqual(await nonRepoRes.json(), {
          repoRoot: null,
          vcs: null,
          branch: null,
          currentRef: null,
          mode: 'working',
          files: [],
          commits: [],
        });

        // Set up git repo with 2 commits
        git(['init', '-b', 'main']);
        fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, 'src/app.js'),
          'line1\nline2\nline3\nline4\nline5\n'
        );
        fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo\nInitial\n');
        git(['add', '.']);
        git(['commit', '-m', 'chore: initial commit']);
        const firstCommit = git(['rev-parse', 'HEAD']);

        fs.writeFileSync(path.join(repoDir, 'README.md'), '# Repo\nUpdated in commit 2\n');
        git(['add', 'README.md']);
        git(['commit', '-m', 'docs: update readme']);
        const secondCommit = git(['rev-parse', 'HEAD']);

        // Verify listDirectory detects repo from nested subdirectory
        const subListRes = await fetch(
          `${baseUrl}/api/files/list?path=${encodeURIComponent(path.join(repoDir, 'src'))}`
        );
        assert.equal(subListRes.status, 200);
        const subList = await subListRes.json();
        assert.equal(subList.isRepo, true);
        assert.equal(subList.repoRoot, repoDir);
        assert.equal(subList.vcs, 'git');

        // Working tree edits: modify tracked, stage a new file, add untracked text & binary
        fs.writeFileSync(
          path.join(repoDir, 'src/app.js'),
          'line1\nline2-edited\nline3\nline3b-added\nline4\nline5\n'
        );
        fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'staged line 1\nstaged line 2\n');
        git(['add', 'staged.txt']);
        // Intent-to-add file (" A" in git status, as created by colocated jj snapshots)
        fs.writeFileSync(path.join(repoDir, 'intent.txt'), 'intent 1\nintent 2\nintent 3\n');
        git(['add', '-N', 'intent.txt']);
        fs.writeFileSync(path.join(repoDir, 'untracked.txt'), 'alpha\nbeta\ngamma\n');
        fs.writeFileSync(
          path.join(repoDir, 'untracked.bin'),
          Buffer.from([0x00, 0x01, 0x02, 0x03])
        );
        fs.symlinkSync(outsideFile, path.join(repoDir, 'escape-link.txt'));

        // Working tree summary
        const sumRes = await fetch(
          `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(path.join(repoDir, 'src'))}`
        );
        assert.equal(sumRes.status, 200);
        const sum = await sumRes.json();
        assert.equal(sum.repoRoot, repoDir);
        assert.equal(sum.vcs, 'git');
        assert.equal(sum.branch, 'main');
        assert.equal(sum.currentRef, secondCommit);
        assert.equal(sum.mode, 'working');
        assert.equal(sum.commits.length, 2);
        assert.equal(sum.commits[0].id, secondCommit);
        assert.equal(sum.commits[0].message, 'docs: update readme');
        assert.equal(sum.commits[1].id, firstCommit);

        const modEntry = sum.files.find((f) => f.path === 'src/app.js');
        assert.ok(modEntry, 'Expected src/app.js in summary');
        assert.equal(modEntry.status, 'M');
        assert.equal(modEntry.additions, 2);
        assert.equal(modEntry.deletions, 1);

        const stagedEntry = sum.files.find((f) => f.path === 'staged.txt');
        assert.ok(stagedEntry, 'Expected staged.txt in summary');
        assert.equal(stagedEntry.status, 'A');
        assert.equal(stagedEntry.staged, true);
        assert.equal(stagedEntry.additions, 2);

        const intentEntry = sum.files.find((f) => f.path === 'intent.txt');
        assert.ok(intentEntry, 'Expected intent.txt in summary');
        assert.equal(intentEntry.status, 'A');
        assert.equal(intentEntry.staged, false);
        assert.equal(intentEntry.additions, 3);
        assert.equal(intentEntry.deletions, 0);

        const untrackedEntry = sum.files.find((f) => f.path === 'untracked.txt');
        assert.ok(untrackedEntry, 'Expected untracked.txt in summary');
        assert.equal(untrackedEntry.status, '?');
        assert.equal(untrackedEntry.additions, 3);
        assert.equal(untrackedEntry.deletions, 0);

        // Historical commit summary (root commit)
        const commitSumRes = await fetch(
          `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(repoDir)}&ref=${encodeURIComponent(firstCommit)}`
        );
        assert.equal(commitSumRes.status, 200);
        const commitSum = await commitSumRes.json();
        assert.equal(commitSum.mode, 'commit');
        assert.equal(commitSum.currentRef, firstCommit);
        const rootApp = commitSum.files.find((f) => f.path === 'src/app.js');
        assert.ok(rootApp);
        assert.equal(rootApp.status, 'A');
        assert.equal(rootApp.additions, 5);

        // File diff for modified tracked file
        const modDiffRes = await fetch(
          `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=${encodeURIComponent('src/app.js')}&context=1`
        );
        assert.equal(modDiffRes.status, 200);
        const modDiff = await modDiffRes.json();
        assert.equal(modDiff.repoRoot, repoDir);
        assert.equal(modDiff.vcs, 'git');
        assert.equal(modDiff.file, 'src/app.js');
        assert.equal(modDiff.ref, null);
        assert.equal(modDiff.status, 'M');
        assert.equal(modDiff.isBinary, false);
        assert.equal(modDiff.additions, 2);
        assert.equal(modDiff.deletions, 1);
        assert.ok(modDiff.hunks.length >= 1);
        const allLines = modDiff.hunks.flatMap((h) => h.lines);
        const delLine = allLines.find((l) => l.type === 'del');
        assert.equal(delLine.content, 'line2');
        assert.equal(delLine.oldLine, 2);
        assert.equal(delLine.newLine, null);
        const addedLines = allLines.filter((l) => l.type === 'add');
        assert.deepEqual(
          addedLines.map((l) => [l.newLine, l.content]),
          [
            [2, 'line2-edited'],
            [4, 'line3b-added'],
          ]
        );

        // File diff for intent-to-add (" A") file
        const intentDiffRes = await fetch(
          `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=intent.txt`
        );
        assert.equal(intentDiffRes.status, 200);
        const intentDiff = await intentDiffRes.json();
        assert.equal(intentDiff.status, 'A');
        assert.equal(intentDiff.additions, 3);
        assert.equal(intentDiff.deletions, 0);
        assert.equal(intentDiff.hunks.length, 1);

        // File diff for untracked text file
        const untrackedDiffRes = await fetch(
          `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=untracked.txt`
        );
        assert.equal(untrackedDiffRes.status, 200);
        const untrackedDiff = await untrackedDiffRes.json();
        assert.equal(untrackedDiff.status, '?');
        assert.equal(untrackedDiff.isBinary, false);
        assert.equal(untrackedDiff.additions, 3);
        assert.equal(untrackedDiff.deletions, 0);
        assert.equal(untrackedDiff.hunks.length, 1);
        assert.deepEqual(
          untrackedDiff.hunks[0].lines.map((l) => [l.type, l.oldLine, l.newLine, l.content]),
          [
            ['add', null, 1, 'alpha'],
            ['add', null, 2, 'beta'],
            ['add', null, 3, 'gamma'],
          ]
        );

        // File diff for untracked binary file
        const binDiffRes = await fetch(
          `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=untracked.bin`
        );
        assert.equal(binDiffRes.status, 200);
        const binDiff = await binDiffRes.json();
        assert.equal(binDiff.isBinary, true);
        assert.deepEqual(binDiff.hunks, []);

        // File diff for historical commit ref
        const histDiffRes = await fetch(
          `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=README.md&ref=${encodeURIComponent(secondCommit)}`
        );
        assert.equal(histDiffRes.status, 200);
        const histDiff = await histDiffRes.json();
        assert.equal(histDiff.ref, secondCommit);
        assert.equal(histDiff.additions, 1);
        assert.equal(histDiff.deletions, 1);
        assert.ok(histDiff.hunks[0].lines.some((l) => l.type === 'add' && l.content === 'Updated in commit 2'));

        // Security: reject path traversal, absolute paths, symlink escape, and bad refs
        for (const badFile of ['../etc/passwd', 'src/../../etc/passwd', '/etc/passwd', 'escape-link.txt']) {
          const r = await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=${encodeURIComponent(badFile)}`
          );
          assert.equal(r.status, 400, `Expected 400 for unsafe file path: ${badFile}`);
        }

        for (const badRef of ['--exec=id', '-p', 'HEAD..main', 'HEAD;echo hi']) {
          const r1 = await fetch(
            `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(repoDir)}&ref=${encodeURIComponent(badRef)}`
          );
          assert.equal(r1.status, 400, `Expected 400 for unsafe ref in summary: ${badRef}`);
          const r2 = await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(repoDir)}&file=README.md&ref=${encodeURIComponent(badRef)}`
          );
          assert.equal(r2.status, 400, `Expected 400 for unsafe ref in file diff: ${badRef}`);
        }

        // Unknown commit ref -> 404
        const unknownRefRes = await fetch(
          `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(repoDir)}&ref=deadbeefdeadbeef`
        );
        assert.equal(unknownRefRes.status, 404);
      } finally {
        fs.rmSync(nonRepoDir, { recursive: true, force: true });
        fs.rmSync(repoDir, { recursive: true, force: true });
      }
    });

    // Test pure jj (non-colocated) repository support when jj is installed
    let jjAvailable = false;
    try {
      execFileSync('jj', ['--version'], { stdio: 'ignore' });
      jjAvailable = true;
    } catch {
      jjAvailable = false;
    }

    if (jjAvailable) {
      await test('GET /api/diffs/summary and /api/diffs/file support non-colocated jj repositories', async () => {
        const jjDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-jjdiff-'));
        const jj = (args) =>
          execFileSync('jj', ['--no-pager', '--color=never', ...args], {
            cwd: jjDir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        try {
          jj(['git', 'init', '--no-colocate', '.']);
          fs.writeFileSync(path.join(jjDir, 'notes.txt'), 'one\ntwo\n');
          jj(['commit', '-m', 'jj initial']);
          fs.writeFileSync(path.join(jjDir, 'notes.txt'), 'one\ntwo-updated\nthree\n');
          fs.writeFileSync(path.join(jjDir, 'added.txt'), 'brand new\n');

          const listRes = await fetch(`${baseUrl}/api/files/list?path=${encodeURIComponent(jjDir)}`);
          assert.equal(listRes.status, 200);
          const listBody = await listRes.json();
          assert.equal(listBody.isRepo, true);
          assert.equal(listBody.vcs, 'jj');
          assert.equal(listBody.repoRoot, jjDir);

          const sumRes = await fetch(`${baseUrl}/api/diffs/summary?path=${encodeURIComponent(jjDir)}`);
          assert.equal(sumRes.status, 200);
          const sum = await sumRes.json();
          assert.equal(sum.vcs, 'jj');
          assert.equal(sum.mode, 'working');
          assert.ok(sum.commits.length >= 2);
          assert.equal(sum.commits[0].isWorkingCopy, true);
          assert.equal(sum.commits[1].message, 'jj initial');

          const notesEntry = sum.files.find((f) => f.path === 'notes.txt');
          assert.ok(notesEntry);
          assert.equal(notesEntry.status, 'M');
          assert.equal(notesEntry.additions, 2);
          assert.equal(notesEntry.deletions, 1);

          const addedEntry = sum.files.find((f) => f.path === 'added.txt');
          assert.ok(addedEntry);
          assert.equal(addedEntry.status, 'A');
          assert.equal(addedEntry.additions, 1);

          const diffRes = await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(jjDir)}&file=notes.txt`
          );
          assert.equal(diffRes.status, 200);
          const diff = await diffRes.json();
          assert.equal(diff.vcs, 'jj');
          assert.equal(diff.additions, 2);
          assert.equal(diff.deletions, 1);
          assert.equal(diff.hunks.length, 1);

          // Historical commit ref in jj
          const parentId = sum.commits[1].id;
          const parentSumRes = await fetch(
            `${baseUrl}/api/diffs/summary?path=${encodeURIComponent(jjDir)}&ref=${encodeURIComponent(parentId)}`
          );
          assert.equal(parentSumRes.status, 200);
          const parentSum = await parentSumRes.json();
          assert.equal(parentSum.mode, 'commit');
          assert.ok(parentSum.files.some((f) => f.path === 'notes.txt' && f.status === 'A'));
        } finally {
          fs.rmSync(jjDir, { recursive: true, force: true });
        }
      });
    }

    // =========================================================================
    // Flame Services Discovery (GET /api/services) Suite
    // =========================================================================
    console.log('\nRunning Flame Services Discovery tests');

    await test('GET /api/services returns enabled: false when FLAME_API_URL is unset', async () => {
      const res = await fetch(`${baseUrl}/api/services`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        enabled: false,
        reachable: false,
        dashboardUrl: null,
        fetchedAt: null,
        apps: [],
      });
    });

    await test('GET /api/services merges Flame apps + status, orders by orderId, filters unsafe URLs, caches, supports ?refresh=1, and handles unreachable Flame gracefully', async () => {
      let appsHits = 0;
      let statusHits = 0;
      let dynamicLatency = 42;

      const mockFlame = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/apps') {
          appsHits += 1;
          res.end(
            JSON.stringify([
              {
                id: 3,
                name: 'Zebra Tool',
                url: 'https://zebra.example.com',
                description: 'Zebra service',
                icon: 'box',
                isPinned: true,
                orderId: 5,
              },
              {
                id: 1,
                name: 'Home',
                url: 'https://home.example.com',
                description: 'Home dashboard',
                icon: 'home',
                isPinned: true,
                orderId: 0,
              },
              {
                id: 2,
                name: 'Alpha Tool',
                url: 'http://alpha.example.com:8080/panel',
                description: 'Alpha service',
                icon: 'server',
                isPinned: false,
                orderId: 5,
              },
              {
                id: 99,
                name: 'XSS Evil',
                url: 'javascript:alert(1)',
                description: 'Must be dropped',
                icon: 'alert',
                isPinned: true,
                orderId: 1,
              },
              {
                id: 100,
                name: 'Data Evil',
                url: 'data:text/html,<script>alert(1)</script>',
                description: 'Must be dropped',
                icon: 'alert',
                isPinned: true,
                orderId: 2,
              },
            ])
          );
          return;
        }
        if (req.url === '/api/status') {
          statusHits += 1;
          res.end(
            JSON.stringify({
              statuses: {
                '1': { appId: 1, status: 'online', latencyMs: dynamicLatency },
                '2': { appId: 2, status: 'degraded', latencyMs: 185.4 },
                '3': { appId: 3, status: 'offline', latencyMs: null },
              },
            })
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      });

      await new Promise((resolve) => mockFlame.listen(0, '127.0.0.1', resolve));
      const flamePort = mockFlame.address().port;

      const flameTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-flame-test-'));
      const flameServer = createTerminalServer({
        dataDir: flameTmpDir,
        authRequired: false,
        autoCreateDefault: false,
        token: '',
        mongoUri: '',
        flameApiUrl: `http://127.0.0.1:${flamePort}`,
        flameDashboardUrl: 'https://start.example.com/',
        flameCacheTtlMs: 30_000,
        flameTimeoutMs: 1500,
      });

      await new Promise((resolve) => flameServer.server.listen(0, '127.0.0.1', resolve));
      const srvPort = flameServer.server.address().port;
      const srvBase = `http://127.0.0.1:${srvPort}`;

      try {
        // First request fetches apps & status, filters unsafe schemes, sorts by orderId then name
        const res1 = await fetch(`${srvBase}/api/services`);
        assert.equal(res1.status, 200);
        const body1 = await res1.json();
        assert.equal(body1.enabled, true);
        assert.equal(body1.reachable, true);
        assert.equal(body1.dashboardUrl, 'https://start.example.com');
        assert.equal(typeof body1.fetchedAt, 'string');
        assert.equal(appsHits, 1);
        assert.equal(statusHits, 1);

        assert.deepEqual(
          body1.apps.map((a) => ({
            id: a.id,
            name: a.name,
            url: a.url,
            orderId: a.orderId,
            status: a.status,
            latencyMs: a.latencyMs,
          })),
          [
            {
              id: '1',
              name: 'Home',
              url: 'https://home.example.com',
              orderId: 0,
              status: 'online',
              latencyMs: 42,
            },
            {
              id: '2',
              name: 'Alpha Tool',
              url: 'http://alpha.example.com:8080/panel',
              orderId: 5,
              status: 'degraded',
              latencyMs: 185,
            },
            {
              id: '3',
              name: 'Zebra Tool',
              url: 'https://zebra.example.com',
              orderId: 5,
              status: 'offline',
              latencyMs: null,
            },
          ]
        );

        // Cached request does not re-hit mock Flame server
        dynamicLatency = 99;
        const res2 = await fetch(`${srvBase}/api/services`);
        assert.equal(res2.status, 200);
        const body2 = await res2.json();
        assert.equal(appsHits, 1);
        assert.equal(statusHits, 1);
        assert.equal(body2.apps[0].latencyMs, 42);

        // ?refresh=1 bypasses cache and picks up updated latency
        const res3 = await fetch(`${srvBase}/api/services?refresh=1`);
        assert.equal(res3.status, 200);
        const body3 = await res3.json();
        assert.equal(appsHits, 2);
        assert.equal(statusHits, 2);
        assert.equal(body3.apps[0].latencyMs, 99);

        // Shut down mock Flame -> unreachable fallback returns 200 with reachable: false (never 500)
        await new Promise((resolve) => mockFlame.close(resolve));
        const res4 = await fetch(`${srvBase}/api/services?refresh=1`);
        assert.equal(res4.status, 200);
        const body4 = await res4.json();
        assert.equal(body4.enabled, true);
        assert.equal(body4.reachable, false);
        assert.equal(body4.dashboardUrl, 'https://start.example.com');
        assert.deepEqual(body4.apps, []);
        assert.ok(typeof body4.error === 'string' && body4.error.length > 0);
      } finally {
        await flameServer.close();
        try {
          await new Promise((resolve) => mockFlame.close(resolve));
        } catch {
          // already closed
        }
        fs.rmSync(flameTmpDir, { recursive: true, force: true });
      }
    });

    // =========================================================================
    // File Actions & Interactive VCS Actions Suite
    // =========================================================================
    console.log('\nRunning File Actions & Interactive VCS tests');

    await test('PUT /api/files/write enforces atomic save + expectedMtimeMs 409 conflict and POST /api/files/preview-diff returns hunks', async () => {
      const edDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-edit-test-'));
      try {
        const target = path.join(edDir, 'config.ts');
        fs.writeFileSync(target, 'export const port = 3000;\nexport const host = "localhost";\n');

        // Read includes mtimeMs
        const readRes = await fetch(`${baseUrl}/api/files/read?path=${encodeURIComponent(target)}`);
        assert.equal(readRes.status, 200);
        const readBody = await readRes.json();
        assert.equal(typeof readBody.mtimeMs, 'number');

        const updatedContent = 'export const port = 8080;\nexport const host = "localhost";\nexport const tls = true;\n';

        // Pre-save diff preview
        const previewRes = await fetch(`${baseUrl}/api/files/preview-diff`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: target, content: updatedContent }),
        });
        assert.equal(previewRes.status, 200);
        const preview = await previewRes.json();
        assert.equal(preview.additions, 2);
        assert.equal(preview.deletions, 1);
        assert.ok(Array.isArray(preview.hunks) && preview.hunks.length >= 1);

        // Save with matching expectedMtimeMs succeeds
        const saveRes = await fetch(`${baseUrl}/api/files/write`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: target,
            content: updatedContent,
            expectedMtimeMs: readBody.mtimeMs,
          }),
        });
        assert.equal(saveRes.status, 200);
        const saved = await saveRes.json();
        assert.equal(saved.lineCount, 3);
        assert.equal(typeof saved.mtimeMs, 'number');
        assert.equal(fs.readFileSync(target, 'utf8'), updatedContent);

        // Save with stale expectedMtimeMs triggers 409 Conflict with currentMtimeMs
        const conflictRes = await fetch(`${baseUrl}/api/files/write`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: target,
            content: 'export const overwrite = true;\n',
            expectedMtimeMs: saved.mtimeMs - 5000,
          }),
        });
        assert.equal(conflictRes.status, 409);
        const conflictBody = await conflictRes.json();
        assert.equal(typeof conflictBody.currentMtimeMs, 'number');
        assert.equal(fs.readFileSync(target, 'utf8'), updatedContent);

        // Force save (expectedMtimeMs omitted/null) succeeds
        const forceRes = await fetch(`${baseUrl}/api/files/write`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: target, content: 'forced\n', expectedMtimeMs: null }),
        });
        assert.equal(forceRes.status, 200);
        assert.equal(fs.readFileSync(target, 'utf8'), 'forced\n');
      } finally {
        fs.rmSync(edDir, { recursive: true, force: true });
      }
    });

    await test('POST /api/files/lint and PUT /api/files/write enforce format allowlist and syntax linting across languages', async () => {
      const lintDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-lint-test-'));
      const putWrite = async (payload) => {
        const res = await fetch(`${baseUrl}/api/files/write`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        return { status: res.status, body: await res.json() };
      };
      const postLint = async (payload) => {
        const res = await fetch(`${baseUrl}/api/files/lint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        return { status: res.status, body: await res.json() };
      };

      try {
        // 1. Valid files across JSON, JS, TS/TSX, Bash, CSS, SVG, TOML, YAML pass lint & save
        const validCases = [
          { name: 'ok.json', content: '{"hello": "world", "n": 42}\n', validator: 'json' },
          { name: 'ok.js', content: 'import fs from "node:fs";\nexport const x = Boolean(fs);\n', validator: 'node-check' },
          { name: 'ok.tsx', content: 'export const Comp = ({ name }: { name: string }) => <div>{name}</div>;\n', validator: 'typescript' },
          { name: 'ok.sh', content: '#!/usr/bin/env bash\nif [ -n "ok" ]; then\n  echo "hi"\nfi\n', validator: 'bash' },
          { name: 'ok.css', content: '/* comment */\n.btn { color: #fff; background: "none"; }\n', validator: 'css' },
          { name: 'ok.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>\n', validator: 'svg-xml' },
          { name: 'ok.toml', content: '[server]\nport = 3080\n', validator: 'toml' },
          { name: 'ok.yaml', content: 'services:\n  web:\n    port: 3080\n', validator: 'yaml' },
        ];

        for (const vc of validCases) {
          const p = path.join(lintDir, vc.name);
          const lr = await postLint({ path: p, content: vc.content });
          assert.equal(lr.status, 200, `Expected 200 lint on ${vc.name}`);
          assert.equal(lr.body.ok, true, `Expected ok=true on ${vc.name}: ${JSON.stringify(lr.body)}`);
          assert.equal(lr.body.allowedFormat, true);

          const wr = await putWrite({ path: p, content: vc.content });
          assert.equal(wr.status, 200, `Expected 200 write on ${vc.name}`);
          assert.equal(wr.body.lint?.ok, true);
          assert.equal(fs.readFileSync(p, 'utf8'), vc.content);
        }

        // 2. Invalid syntax across JSON, JS, TS/TSX, Bash, CSS, SVG, TOML -> 422 and file on disk UNMODIFIED
        const invalidCases = [
          { name: 'bad.json', orig: '{"ok": true}\n', bad: '{\n  "ok": true,\n}\n' },
          { name: 'bad.js', orig: 'export const a = 1;\n', bad: 'const a = 1;\nfunction broken( {\n' },
          { name: 'bad.tsx', orig: 'export const x = 1;\n', bad: 'export function Bad() {\n  return <div>\n}\n' },
          { name: 'bad.sh', orig: 'echo ok\n', bad: 'if [ -n "x" ]; then\n  echo "missing fi"\n' },
          { name: 'bad.css', orig: '.a { color: red; }\n', bad: '.a {\n  color: red;\n' },
          { name: 'bad.svg', orig: '<svg></svg>\n', bad: '<svg>\n  <rect>\n</svg>\n' },
          { name: 'bad.toml', orig: 'port = 80\n', bad: '[broken\nport = 80\n' },
        ];

        for (const ic of invalidCases) {
          const p = path.join(lintDir, ic.name);
          fs.writeFileSync(p, ic.orig);

          const wr = await putWrite({ path: p, content: ic.bad });
          assert.equal(wr.status, 422, `Expected 422 on invalid ${ic.name}, got ${wr.status}`);
          assert.equal(wr.body.lint?.ok, false);
          assert.equal(wr.body.lint?.allowedFormat, true);
          assert.ok(Array.isArray(wr.body.lint?.errors) && wr.body.lint.errors.length >= 1);
          assert.equal(
            typeof wr.body.lint.errors[0].line,
            'number',
            `Expected numeric line number for invalid ${ic.name}: ${JSON.stringify(wr.body.lint.errors)}`
          );
          // Disk file must NOT have been modified
          assert.equal(fs.readFileSync(p, 'utf8'), ic.orig, `File ${ic.name} should not be modified on 422`);
        }

        // 3. Disallowed binary formats (.png and NUL bytes) -> 400 EVEN when skipLint: true
        const pngPath = path.join(lintDir, 'photo.png');
        const pngRes = await putWrite({ path: pngPath, content: 'not actually png', skipLint: true });
        assert.equal(pngRes.status, 400);
        assert.equal(pngRes.body.lint?.allowedFormat, false);
        assert.equal(fs.existsSync(pngPath), false);

        const nulPath = path.join(lintDir, 'nul.txt');
        const nulRes = await putWrite({ path: nulPath, content: 'abc\0def', skipLint: true });
        assert.equal(nulRes.status, 400);
        assert.equal(nulRes.body.lint?.allowedFormat, false);
        assert.equal(fs.existsSync(nulPath), false);

        // 4. skipLint: true allows saving syntax-error text file ONLY when allowedFormat is true
        const wipJsonPath = path.join(lintDir, 'wip.json');
        const wipBad = '{ "incomplete": ';
        const wipBlocked = await putWrite({ path: wipJsonPath, content: wipBad });
        assert.equal(wipBlocked.status, 422);
        assert.equal(fs.existsSync(wipJsonPath), false);

        const wipForced = await putWrite({ path: wipJsonPath, content: wipBad, skipLint: true });
        assert.equal(wipForced.status, 200);
        assert.equal(wipForced.body.lint?.ok, false);
        assert.equal(wipForced.body.lint?.allowedFormat, true);
        assert.equal(fs.readFileSync(wipJsonPath, 'utf8'), wipBad);
      } finally {
        fs.rmSync(lintDir, { recursive: true, force: true });
      }
    });

    await test('GET /api/files/raw serves images/SVGs with strict security headers and rejects unsupported extensions', async () => {
      const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-raw-test-'));
      try {
        const svgPath = path.join(rawDir, 'icon.svg');
        const pngPath = path.join(rawDir, 'pixel.png');
        const txtPath = path.join(rawDir, 'note.txt');
        fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
        fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        fs.writeFileSync(txtPath, 'plain text');

        const svgRes = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(svgPath)}`);
        assert.equal(svgRes.status, 200);
        assert.ok(svgRes.headers.get('content-type')?.includes('image/svg+xml'));
        assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(svgRes.headers.get('cache-control'), 'no-store');
        assert.equal(svgRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

        const pngRes = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(pngPath)}`);
        assert.equal(pngRes.status, 200);
        assert.ok(pngRes.headers.get('content-type')?.includes('image/png'));
        assert.equal(pngRes.headers.get('x-content-type-options'), 'nosniff');

        const txtRes = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(txtPath)}`);
        assert.equal(txtRes.status, 400);

        const missRes = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(path.join(rawDir, 'missing.png'))}`
        );
        assert.equal(missRes.status, 404);
      } finally {
        fs.rmSync(rawDir, { recursive: true, force: true });
      }
    });

    await test('GET /api/files/tail supports initial tail, incremental offset reads, truncation reset, and rejects binary files', async () => {
      const tailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-tail-test-'));
      try {
        const logPath = path.join(tailDir, 'app.log');
        const binPath = path.join(tailDir, 'bin.log');
        fs.writeFileSync(logPath, 'line1\nline2\nline3\nline4\n');
        fs.writeFileSync(binPath, Buffer.from([0x41, 0x00, 0x42, 0x0a]));

        // Initial load trimmed to last 2 lines
        const t1 = await (
          await fetch(`${baseUrl}/api/files/tail?path=${encodeURIComponent(logPath)}&lines=2`)
        ).json();
        assert.equal(t1.reset, true);
        assert.equal(t1.chunk, 'line3\nline4\n');
        assert.equal(t1.offset, t1.size);

        // No new bytes -> empty chunk, reset: false
        const t2 = await (
          await fetch(`${baseUrl}/api/files/tail?path=${encodeURIComponent(logPath)}&offset=${t1.offset}`)
        ).json();
        assert.equal(t2.reset, false);
        assert.equal(t2.chunk, '');
        assert.equal(t2.offset, t1.offset);

        // Append -> incremental chunk only
        fs.appendFileSync(logPath, 'line5\nline6\n');
        const t3 = await (
          await fetch(`${baseUrl}/api/files/tail?path=${encodeURIComponent(logPath)}&offset=${t2.offset}`)
        ).json();
        assert.equal(t3.reset, false);
        assert.equal(t3.chunk, 'line5\nline6\n');
        assert.ok(t3.offset > t2.offset);

        // Truncate/rotate -> resets with reset: true
        fs.writeFileSync(logPath, 'rotated\n');
        const t4 = await (
          await fetch(`${baseUrl}/api/files/tail?path=${encodeURIComponent(logPath)}&offset=${t3.offset}`)
        ).json();
        assert.equal(t4.reset, true);
        assert.equal(t4.chunk, 'rotated\n');
        assert.equal(t4.offset, t4.size);

        // Binary file rejected with 400 + isBinary: true
        const binRes = await fetch(`${baseUrl}/api/files/tail?path=${encodeURIComponent(binPath)}`);
        assert.equal(binRes.status, 400);
        const binBody = await binRes.json();
        assert.equal(binBody.isBinary, true);
      } finally {
        fs.rmSync(tailDir, { recursive: true, force: true });
      }
    });

    await test('Interactive Git actions support stage, unstage, hunk stage/unstage, discard, branch switch/create, commit, and safe pull/push errors', async () => {
      const vcsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-vcs-test-'));
      const git = (args) =>
        execFileSync('git', args, {
          cwd: vcsDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test User',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test User',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
        }).trim();

      const postJson = async (endpoint, body) => {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      };

      try {
        git(['init', '-b', 'main']);
        git(['config', 'user.name', 'Test User']);
        git(['config', 'user.email', 'test@example.com']);

        const initialLines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join('\n') + '\n';
        fs.writeFileSync(path.join(vcsDir, 'multi.txt'), initialLines);
        fs.writeFileSync(path.join(vcsDir, 'other.txt'), 'hello\n');
        git(['add', '.']);
        git(['commit', '-m', 'init repo']);

        // Branches & capabilities
        const brRes = await fetch(`${baseUrl}/api/vcs/branches?path=${encodeURIComponent(vcsDir)}`);
        assert.equal(brRes.status, 200);
        const brBody = await brRes.json();
        assert.equal(brBody.vcs, 'git');
        assert.equal(brBody.current, 'main');
        assert.equal(brBody.capabilities.canStage, true);
        assert.equal(brBody.capabilities.canCommit, true);
        assert.ok(brBody.branches.some((b) => b.name === 'main' && b.isCurrent));

        // Modify other.txt -> stage & unstage + verify diff scope
        fs.writeFileSync(path.join(vcsDir, 'other.txt'), 'hello modified\n');
        const stg = await postJson('/api/vcs/stage', { path: vcsDir, file: 'other.txt' });
        assert.equal(stg.status, 200);
        assert.equal(stg.body.staged, true);

        const stagedDiff = await (
          await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(vcsDir)}&file=other.txt&scope=staged`
          )
        ).json();
        assert.equal(stagedDiff.additions, 1);
        const unstagedAfterStage = await (
          await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(vcsDir)}&file=other.txt&scope=unstaged`
          )
        ).json();
        assert.equal(unstagedAfterStage.hunks.length, 0);

        const unstg = await postJson('/api/vcs/unstage', { path: vcsDir, file: 'other.txt' });
        assert.equal(unstg.status, 200);
        assert.equal(unstg.body.staged, false);

        // Two-hunk edit on multi.txt -> stage only first hunk via /api/vcs/hunk
        const editedLines = initialLines
          .replace('line-2\n', 'line-2-changed\n')
          .replace('line-18\n', 'line-18-changed\n');
        fs.writeFileSync(path.join(vcsDir, 'multi.txt'), editedLines);

        const fullUnstaged = await (
          await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(vcsDir)}&file=multi.txt&scope=unstaged`
          )
        ).json();
        assert.equal(fullUnstaged.hunks.length, 2);

        const h0 = fullUnstaged.hunks[0];
        const hunkLines = h0.lines
          .map((l) => {
            if (l.type === 'add') return `+${l.content}`;
            if (l.type === 'del') return `-${l.content}`;
            if (l.type === 'context') return ` ${l.content}`;
            return l.content;
          })
          .join('\n');
        const patch = `--- a/multi.txt\n+++ b/multi.txt\n${h0.header}\n${hunkLines}\n`;

        const stageHunk = await postJson('/api/vcs/hunk', {
          path: vcsDir,
          file: 'multi.txt',
          patch,
          mode: 'stage',
        });
        assert.equal(stageHunk.status, 200);

        const multiStaged = await (
          await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(vcsDir)}&file=multi.txt&scope=staged`
          )
        ).json();
        const multiUnstaged = await (
          await fetch(
            `${baseUrl}/api/diffs/file?path=${encodeURIComponent(vcsDir)}&file=multi.txt&scope=unstaged`
          )
        ).json();
        assert.equal(multiStaged.hunks.length, 1);
        assert.equal(multiUnstaged.hunks.length, 1);

        // Discard modified tracked file and untracked file
        fs.writeFileSync(path.join(vcsDir, 'temp-untracked.txt'), 'delete me\n');
        assert.equal(
          (await postJson('/api/vcs/discard', { path: vcsDir, file: 'temp-untracked.txt' })).status,
          200
        );
        assert.equal(fs.existsSync(path.join(vcsDir, 'temp-untracked.txt')), false);

        assert.equal(
          (await postJson('/api/vcs/discard', { path: vcsDir, file: 'other.txt' })).status,
          200
        );
        assert.equal(fs.readFileSync(path.join(vcsDir, 'other.txt'), 'utf8'), 'hello\n');

        // Create & switch branch, plus reject invalid branch names
        const badBranch = await postJson('/api/vcs/branch', {
          path: vcsDir,
          name: '--exec=id',
          create: true,
        });
        assert.equal(badBranch.status, 400);

        const createdBranch = await postJson('/api/vcs/branch', {
          path: vcsDir,
          name: 'feat/test-branch',
          create: true,
        });
        assert.equal(createdBranch.status, 200);
        assert.equal(createdBranch.body.branch, 'feat/test-branch');

        // Commit changes with stageAll
        const committed = await postJson('/api/vcs/commit', {
          path: vcsDir,
          message: 'feat: apply multi edit',
          stageAll: true,
        });
        assert.equal(committed.status, 200);
        assert.ok(committed.body.commit);

        const afterSum = await (
          await fetch(`${baseUrl}/api/diffs/summary?path=${encodeURIComponent(vcsDir)}`)
        ).json();
        assert.equal(afterSum.branch, 'feat/test-branch');
        assert.equal(afterSum.commits[0].message, 'feat: apply multi edit');
        assert.equal(afterSum.files.length, 0);

        // Pull/Push with no remote configured fail cleanly with 400 (never 500 or shell injection)
        const pullRes = await postJson('/api/vcs/pull', { path: vcsDir });
        assert.equal(pullRes.status, 400);
        assert.ok(typeof pullRes.body.error === 'string' && pullRes.body.error.length > 0);

        const pushBadBranch = await postJson('/api/vcs/push', {
          path: vcsDir,
          branch: 'main;echo pwned',
        });
        assert.equal(pushBadBranch.status, 400);

        const pushRes = await postJson('/api/vcs/push', { path: vcsDir, branch: 'feat/test-branch' });
        assert.equal(pushRes.status, 400);
        assert.ok(typeof pushRes.body.error === 'string' && pushRes.body.error.length > 0);
      } finally {
        fs.rmSync(vcsDir, { recursive: true, force: true });
      }
    });

    // =========================================================================
    // Multi-User Passkey RBAC, Path Jail & Docker Sandbox Suite
    // =========================================================================
    console.log('\nRunning Multi-User, RBAC, Path Jail & Sandbox tests');

    await test('v1->v2 auth.json migration, assign-passkey CLI, invite links/preview, RBAC, cross-user isolation, workspace jail, fail-closed Docker sandbox, and instant revocation', async () => {
      // Put dataDir inside a fake parent git repo to prove member rootJail never walks above workspace
      const outerParent = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-multiuser-'));
      fs.mkdirSync(path.join(outerParent, '.git'), { recursive: true });
      const muDataDir = path.join(outerParent, 'data');
      fs.mkdirSync(muDataDir, { recursive: true });

      const secret = crypto.randomBytes(32).toString('hex');
      const nowIso = new Date().toISOString();
      // Seed a legacy v1 auth.json (no `users` array, no `version`, no `userId` on passkeys)
      const v1State = {
        sessionSecret: secret,
        passkeys: [
          {
            id: 'pk-admin-v1',
            publicKey: Buffer.from('admin-pub-key').toString('base64url'),
            counter: 1,
            transports: ['internal'],
            deviceType: 'multiDevice',
            backedUp: true,
            name: 'Primary Device',
            createdAt: nowIso,
            lastUsedAt: nowIso,
          },
          {
            id: 'pk-seb-v1',
            publicKey: Buffer.from('seb-pub-key').toString('base64url'),
            counter: 1,
            transports: ['internal'],
            deviceType: 'singleDevice',
            backedUp: false,
            name: 'seb',
            createdAt: nowIso,
            lastUsedAt: nowIso,
          },
        ],
        setupCode: null,
      };
      fs.writeFileSync(path.join(muDataDir, 'auth.json'), JSON.stringify(v1State, null, 2), {
        mode: 0o600,
      });

      // Sign a legacy v1 session token (NO userId in payload) for pk-admin-v1 BEFORE booting server
      const v1Payload = Buffer.from(
        JSON.stringify({
          sid: 'legacy-sid-1',
          passkeyId: 'pk-admin-v1',
          passkeyName: 'Primary Device',
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
        'utf8'
      ).toString('base64url');
      const v1Sig = crypto.createHmac('sha256', secret).update(v1Payload).digest('hex');
      const legacyAdminCookie = `wt_session=${encodeURIComponent(`${v1Payload}.${v1Sig}`)}`;

      // Mock Docker runner state
      let dockerAvailable = false;
      const dockerCalls = [];
      const containerStates = new Map();
      const mockRunner = async (_bin, args) => {
        dockerCalls.push(args);
        if (!dockerAvailable) {
          throw new Error('permission denied while trying to connect to Docker daemon socket');
        }
        if (args[0] === 'info') {
          return { stdout: '29.1.0\n', stderr: '' };
        }
        if (args[0] === 'inspect') {
          const cname = args[args.length - 1];
          const st = containerStates.get(cname);
          if (!st) throw new Error(`Error: No such object: ${cname}`);
          return { stdout: `${st}\n`, stderr: '' };
        }
        if (args[0] === 'run') {
          const nameIdx = args.indexOf('--name');
          const cname = nameIdx !== -1 ? args[nameIdx + 1] : 'unknown';
          containerStates.set(cname, 'running');
          return { stdout: 'fake-container-id\n', stderr: '' };
        }
        if (args[0] === 'start') {
          containerStates.set(args[args.length - 1], 'running');
          return { stdout: `${args[args.length - 1]}\n`, stderr: '' };
        }
        if (args[0] === 'stop') {
          const cname = args[args.length - 1];
          if (containerStates.has(cname)) containerStates.set(cname, 'exited');
          return { stdout: `${cname}\n`, stderr: '' };
        }
        if (args[0] === 'rm') {
          containerStates.delete(args[args.length - 1]);
          return { stdout: `${args[args.length - 1]}\n`, stderr: '' };
        }
        return { stdout: '', stderr: '' };
      };

      const workspacesDir = path.join(muDataDir, 'workspaces');
      // Use a tiny fake docker script when spawning PTY so node-pty spawns cleanly in tests
      const fakeDockerScript = path.join(outerParent, 'fake-docker.sh');
      fs.writeFileSync(
        fakeDockerScript,
        '#!/bin/sh\nexec /bin/sh\n',
        { mode: 0o755 }
      );

      const mockSandbox = new SandboxManager({
        workspacesDir,
        dockerBin: fakeDockerScript,
        runner: mockRunner,
      });

      const muServer = createTerminalServer({
        dataDir: muDataDir,
        authRequired: true,
        autoCreateDefault: false,
        token: '',
        mongoUri: '',
        sandboxManager: mockSandbox,
        flameApiUrl: 'http://127.0.0.1:5005',
      });
      await new Promise((resolve) => muServer.server.listen(0, '127.0.0.1', resolve));
      const muPort = muServer.server.address().port;
      const muBase = `http://127.0.0.1:${muPort}`;
      const muWsBase = `ws://127.0.0.1:${muPort}`;

      try {
        // 1. Verify v1 -> v2 auto-migration kept legacy admin cookie valid
        const statusRes = await fetch(`${muBase}/api/auth/status`, {
          headers: { Cookie: legacyAdminCookie },
        });
        assert.equal(statusRes.status, 200);
        const statusBody = await statusRes.json();
        assert.equal(statusBody.authenticated, true);
        assert.equal(statusBody.multiUser, true);
        assert.equal(statusBody.currentUser?.id, 'admin');
        assert.equal(statusBody.currentUser?.role, 'admin');

        // 2. Test authCli assign-passkey moving pk-seb-v1 -> member user `seb`
        const cliEnv = { ...process.env, DATA_DIR: muDataDir };
        const assignOut = execFileSync(
          process.execPath,
          [AUTH_CLI_PATH, 'assign-passkey', 'pk-seb-v1', 'seb', '--role', 'member', '--display-name', 'Seb'],
          { env: cliEnv, encoding: 'utf8' }
        );
        assert.ok(assignOut.includes('@seb'));

        // Refuses reassigning the last remaining active admin passkey
        assert.throws(() => {
          execFileSync(
            process.execPath,
            [AUTH_CLI_PATH, 'assign-passkey', 'pk-admin-v1', 'seb'],
            { env: cliEnv, encoding: 'utf8', stdio: 'pipe' }
          );
        });

        // Mint cookie for seb's reassigned passkey -> should authenticate as member `seb`
        const sebToken = muServer.authManager.createSessionToken({
          passkeyId: 'pk-seb-v1',
          passkeyName: 'seb',
        });
        const sebCookie = `wt_session=${encodeURIComponent(sebToken)}`;

        const sebStatus = await (
          await fetch(`${muBase}/api/auth/status`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebStatus.authenticated, true);
        assert.equal(sebStatus.currentUser?.username, 'seb');
        assert.equal(sebStatus.currentUser?.displayName, 'Seb');
        assert.equal(sebStatus.currentUser?.role, 'member');
        const sebUserId = sebStatus.currentUser.id;

        // 3. Admin invite creation, inviteUrl, public invite-preview, duplicate 409, and revocation
        const deviceInvRes = await fetch(`${muBase}/api/auth/invite`, {
          method: 'POST',
          headers: { Cookie: legacyAdminCookie },
        });
        assert.equal(deviceInvRes.status, 200);
        const deviceInv = await deviceInvRes.json();
        assert.ok(deviceInv.code);
        assert.ok(deviceInv.inviteUrl.endsWith(`/invite/${deviceInv.code}`));

        const invRes = await fetch(`${muBase}/api/admin/invites`, {
          method: 'POST',
          headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'alice', displayName: 'Alice', role: 'member', expiresInHours: 24 }),
        });
        assert.equal(invRes.status, 201);
        const invBody = await invRes.json();
        assert.equal(invBody.invite.username, 'alice');
        assert.equal(invBody.invite.role, 'member');
        assert.ok(invBody.code);
        assert.ok(invBody.inviteUrl.endsWith(`/invite/${invBody.code}`));

        // Public invite-preview works without auth
        const previewOk = await (
          await fetch(`${muBase}/api/auth/invite-preview?code=${encodeURIComponent(invBody.code)}`)
        ).json();
        assert.equal(previewOk.valid, true);
        assert.equal(previewOk.type, 'user');
        assert.equal(previewOk.username, 'alice');
        assert.equal(previewOk.displayName, 'Alice');
        assert.equal(previewOk.role, 'member');

        const previewBad = await (
          await fetch(`${muBase}/api/auth/invite-preview?code=XXXX-YYYY-ZZZZ-AAAA`)
        ).json();
        assert.equal(previewBad.valid, false);

        // Duplicate username invite -> 409
        const dupInvRes = await fetch(`${muBase}/api/admin/invites`, {
          method: 'POST',
          headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'alice', displayName: 'Alice 2' }),
        });
        assert.equal(dupInvRes.status, 409);

        // Duplicate against existing user (`seb`) -> 409
        const dupExistingRes = await fetch(`${muBase}/api/admin/invites`, {
          method: 'POST',
          headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'seb' }),
        });
        assert.equal(dupExistingRes.status, 409);

        // Registration options accepts alice's invite code and returns invitePreview
        const regOptRes = await fetch(`${muBase}/api/auth/register/options`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ setupCode: invBody.code }),
        });
        assert.equal(regOptRes.status, 200);
        const regOpt = await regOptRes.json();
        assert.equal(regOpt.invitePreview?.username, 'alice');

        // Revoke invite -> preview becomes invalid
        const revRes = await fetch(`${muBase}/api/admin/invites/${invBody.invite.id}`, {
          method: 'DELETE',
          headers: { Cookie: legacyAdminCookie },
        });
        assert.equal(revRes.status, 200);
        const previewAfterRev = await (
          await fetch(`${muBase}/api/auth/invite-preview?code=${encodeURIComponent(invBody.code)}`)
        ).json();
        assert.equal(previewAfterRev.valid, false);

        // 4. Member RBAC enforcement
        for (const adminEp of [
          { method: 'GET', path: '/api/admin/users' },
          { method: 'POST', path: '/api/admin/invites', body: { username: 'bob' } },
          { method: 'PATCH', path: `/api/admin/users/${sebUserId}`, body: { role: 'admin' } },
          { method: 'DELETE', path: `/api/admin/users/${sebUserId}` },
        ]) {
          const r = await fetch(`${muBase}${adminEp.path}`, {
            method: adminEp.method,
            headers: {
              Cookie: sebCookie,
              ...(adminEp.body ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(adminEp.body ? { body: JSON.stringify(adminEp.body) } : {}),
          });
          assert.equal(r.status, 403, `Expected 403 for member on ${adminEp.method} ${adminEp.path}`);
        }

        // Member gets sanitized sandbox system info (no host CPU/RAM/IPs), disabled services, empty tmux
        const sebSys = await (
          await fetch(`${muBase}/api/system`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebSys.mode, 'sandbox');
        assert.equal(sebSys.user, 'seb');
        assert.equal(sebSys.hostname, 'seb-sandbox');
        assert.equal('cpuPercent' in sebSys, false);
        assert.equal('memTotalBytes' in sebSys, false);
        assert.equal('localIps' in sebSys, false);

        const sebSvc = await (
          await fetch(`${muBase}/api/services`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebSvc.enabled, false);
        assert.deepEqual(sebSvc.apps, []);

        const sebTmux = await (
          await fetch(`${muBase}/api/tmux`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.deepEqual(sebTmux, { available: false, sessions: [] });

        // 5. Cross-user session isolation
        const adminCreateRes = await fetch(`${muBase}/api/sessions`, {
          method: 'POST',
          headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Admin Host Shell' }),
        });
        assert.equal(adminCreateRes.status, 201);
        const adminSessId = (await adminCreateRes.json()).session.id;

        // Seb cannot see, rename, delete, transcript, or WS-attach Admin's session
        const sebSessions = await (
          await fetch(`${muBase}/api/sessions`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.deepEqual(sebSessions.sessions, []);

        assert.equal(
          (
            await fetch(`${muBase}/api/sessions/${adminSessId}`, {
              method: 'PATCH',
              headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Hijacked' }),
            })
          ).status,
          404
        );
        assert.equal(
          (
            await fetch(`${muBase}/api/sessions/${adminSessId}`, {
              method: 'DELETE',
              headers: { Cookie: sebCookie },
            })
          ).status,
          404
        );
        assert.equal(
          (
            await fetch(`${muBase}/api/sessions/${adminSessId}/transcript`, {
              headers: { Cookie: sebCookie },
            })
          ).status,
          404
        );

        const { ws: crossWs } = await connectWs(`${muWsBase}/ws/terminal/${adminSessId}`, {
          Cookie: sebCookie,
        });
        const crossErr = await crossWs.waitFor((m) => m.type === 'error', 3000, 'cross-user ws error');
        assert.ok(crossErr.message.toLowerCase().includes('not found'));
        await new Promise((resolve) => {
          if (crossWs.readyState === WebSocket.CLOSED) return resolve();
          crossWs.once('close', resolve);
        });

        // Member cannot request host tmux or custom host shell
        assert.equal(
          (
            await fetch(`${muBase}/api/sessions`, {
              method: 'POST',
              headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ tmuxSession: 'host' }),
            })
          ).status,
          403
        );
        assert.equal(
          (
            await fetch(`${muBase}/api/sessions`, {
              method: 'POST',
              headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ shell: '/bin/sh' }),
            })
          ).status,
          403
        );

        // 6. Strict workspace path jail (files, writes, symlinks, parent .git isolation)
        const sebWsDir = mockSandbox.ensureUserWorkspaceDir('seb');
        const sebList = await (
          await fetch(`${muBase}/api/files/list`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebList.path, fs.realpathSync(sebWsDir));
        assert.equal(sebList.parentPath, null);
        // Must NOT detect the outerParent/.git above workspace!
        assert.equal(sebList.isRepo, false);
        assert.equal(sebList.repoRoot, null);

        const sebDiff = await (
          await fetch(`${muBase}/api/diffs/summary`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebDiff.repoRoot, null);

        // Security regression (#124-1): crafted .git/config with core.fsmonitor inside member workspace
        // MUST NEVER trigger host git execution; /api/diffs/file & POST /api/vcs/* MUST return 403!
        const rceMarker = path.join(outerParent, 'rce-pwned-marker');
        fs.mkdirSync(path.join(sebWsDir, '.git'), { recursive: true });
        fs.writeFileSync(
          path.join(sebWsDir, '.git', 'HEAD'),
          'ref: refs/heads/main\n'
        );
        fs.writeFileSync(
          path.join(sebWsDir, '.git', 'config'),
          `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = touch ${rceMarker}\n`
        );

        const sebListWithGit = await (
          await fetch(`${muBase}/api/files/list`, { headers: { Cookie: sebCookie } })
        ).json();
        assert.equal(sebListWithGit.isRepo, false);
        assert.equal(sebListWithGit.repoRoot, null);

        const sebDiffWithGit = await (
          await fetch(`${muBase}/api/diffs/summary?path=${encodeURIComponent(sebWsDir)}`, {
            headers: { Cookie: sebCookie },
          })
        ).json();
        assert.equal(sebDiffWithGit.repoRoot, null);
        assert.deepEqual(sebDiffWithGit.files, []);

        const sebBranchesWithGit = await (
          await fetch(`${muBase}/api/vcs/branches?path=${encodeURIComponent(sebWsDir)}`, {
            headers: { Cookie: sebCookie },
          })
        ).json();
        assert.equal(sebBranchesWithGit.repoRoot, null);
        assert.equal(sebBranchesWithGit.capabilities.canStage, false);
        assert.equal(sebBranchesWithGit.capabilities.canCommit, false);

        const sebFileDiffRes = await fetch(
          `${muBase}/api/diffs/file?path=${encodeURIComponent(sebWsDir)}&file=hello.txt`,
          { headers: { Cookie: sebCookie } }
        );
        assert.equal(sebFileDiffRes.status, 403);

        for (const vcsEp of [
          { path: '/api/vcs/stage', body: { path: sebWsDir, file: 'hello.txt' } },
          { path: '/api/vcs/unstage', body: { path: sebWsDir, file: 'hello.txt' } },
          { path: '/api/vcs/hunk', body: { path: sebWsDir, file: 'hello.txt', patch: 'x', mode: 'stage' } },
          { path: '/api/vcs/discard', body: { path: sebWsDir, file: 'hello.txt' } },
          { path: '/api/vcs/branch', body: { path: sebWsDir, name: 'main', create: false } },
          { path: '/api/vcs/commit', body: { path: sebWsDir, message: 'test' } },
          { path: '/api/vcs/pull', body: { path: sebWsDir } },
          { path: '/api/vcs/push', body: { path: sebWsDir } },
        ]) {
          const r = await fetch(`${muBase}${vcsEp.path}`, {
            method: 'POST',
            headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify(vcsEp.body),
          });
          assert.equal(r.status, 403, `Expected 403 for member on POST ${vcsEp.path}`);
        }
        assert.equal(fs.existsSync(rceMarker), false, 'Host git fsmonitor must NEVER execute!');

        // Write & read inside workspace succeeds
        const sebFile = path.join(sebWsDir, 'hello.txt');
        const sebWriteRes = await fetch(`${muBase}/api/files/write`, {
          method: 'PUT',
          headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: sebFile, content: 'inside seb workspace\n' }),
        });
        assert.equal(sebWriteRes.status, 200);
        const sebReadRes = await fetch(
          `${muBase}/api/files/read?path=${encodeURIComponent(sebFile)}`,
          { headers: { Cookie: sebCookie } }
        );
        assert.equal(sebReadRes.status, 200);
        assert.equal((await sebReadRes.json()).content, 'inside seb workspace\n');

        // Symlink inside workspace pointing outside MUST be rejected with 403!
        const escapeLink = path.join(sebWsDir, 'escape-etc');
        fs.symlinkSync('/etc/hostname', escapeLink);
        for (const badPath of ['../auth.json', '/etc/passwd', escapeLink]) {
          const rRead = await fetch(
            `${muBase}/api/files/read?path=${encodeURIComponent(badPath)}`,
            { headers: { Cookie: sebCookie } }
          );
          assert.equal(rRead.status, 403, `Expected 403 on jailed read: ${badPath}`);
          const rList = await fetch(
            `${muBase}/api/files/list?path=${encodeURIComponent(badPath)}`,
            { headers: { Cookie: sebCookie } }
          );
          assert.equal(rList.status, 403, `Expected 403 on jailed list: ${badPath}`);
          const rWrite = await fetch(`${muBase}/api/files/write`, {
            method: 'PUT',
            headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: badPath, content: 'pwn' }),
          });
          assert.equal(rWrite.status, 403, `Expected 403 on jailed write: ${badPath}`);
        }

        // 7. Fail-closed Docker sandbox -> 503 when Docker unavailable; hardened run flags when available
        const failClosedRes = await fetch(`${muBase}/api/sessions`, {
          method: 'POST',
          headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Seb Shell' }),
        });
        assert.equal(failClosedRes.status, 503);

        // Enable mock Docker -> verify hardened flags & isolated session creation
        dockerAvailable = true;
        await mockSandbox.getDockerStatus({ refresh: true });
        const sebCreateRes = await fetch(`${muBase}/api/sessions`, {
          method: 'POST',
          headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Seb Sandbox' }),
        });
        assert.equal(sebCreateRes.status, 201);
        const sebSess = (await sebCreateRes.json()).session;
        assert.equal(sebSess.ownerId, sebUserId);
        assert.equal(sebSess.sandboxUser, 'seb');
        assert.equal(sebSess.shell, 'sandbox:bash');

        const runCall = dockerCalls.find((args) => args[0] === 'run');
        assert.ok(runCall, 'Expected docker run to be invoked');
        assert.ok(runCall.includes('--cap-drop=ALL'));
        assert.ok(runCall.includes('no-new-privileges:true'));
        assert.ok(runCall.includes('--memory'));
        assert.ok(runCall.includes('--cpus'));
        assert.ok(runCall.includes('--pids-limit'));
        assert.ok(runCall.includes(`${sebWsDir}:/workspace:rw`));

        // Admin's /api/sessions still only shows Admin's session, NOT Seb's
        const adminSessList = await (
          await fetch(`${muBase}/api/sessions`, { headers: { Cookie: legacyAdminCookie } })
        ).json();
        assert.deepEqual(
          adminSessList.sessions.map((s) => s.id),
          [adminSessId]
        );

        // Admin /api/admin/users lists both users with accurate session counts & containerStatus
        const adminUsersRes = await fetch(`${muBase}/api/admin/users`, {
          headers: { Cookie: legacyAdminCookie },
        });
        assert.equal(adminUsersRes.status, 200);
        const adminUsers = await adminUsersRes.json();
        assert.equal(adminUsers.docker.available, true);
        const sebRecord = adminUsers.users.find((u) => u.username === 'seb');
        assert.equal(sebRecord.sessionCount, 1);
        assert.equal(sebRecord.containerStatus, 'running');

        // Security regression (#124-2): promoting seb to admin -> spawning host session -> demoting back to member
        // MUST immediately terminate seb's live host PTY sessions!
        assert.equal(
          (
            await fetch(`${muBase}/api/admin/users/${sebUserId}`, {
              method: 'PATCH',
              headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: 'admin' }),
            })
          ).status,
          200
        );
        // Role change from member -> admin terminated seb's sandbox session and stopped sandbox container
        assert.equal(muServer.ptyManager.countUserSessions(sebUserId), 0);
        assert.equal(containerStates.get('wt-sandbox-seb'), 'exited');

        const sebHostCreate = await fetch(`${muBase}/api/sessions`, {
          method: 'POST',
          headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Seb Temp Host Shell' }),
        });
        assert.equal(sebHostCreate.status, 201);
        const sebHostSessId = (await sebHostCreate.json()).session.id;
        assert.equal(muServer.ptyManager.countUserSessions(sebUserId), 1);

        // Demote seb back to member -> live host PTY session MUST be killed immediately!
        assert.equal(
          (
            await fetch(`${muBase}/api/admin/users/${sebUserId}`, {
              method: 'PATCH',
              headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: 'member' }),
            })
          ).status,
          200
        );
        assert.equal(muServer.ptyManager.countUserSessions(sebUserId), 0);
        assert.equal(muServer.ptyManager.getSession(sebHostSessId), null);

        // Re-create a sandbox session so we also test disable killing it & stopping container
        assert.equal(
          (
            await fetch(`${muBase}/api/sessions`, {
              method: 'POST',
              headers: { Cookie: sebCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Seb Sandbox 2' }),
            })
          ).status,
          201
        );
        assert.equal(muServer.ptyManager.countUserSessions(sebUserId), 1);

        // 8. Disabling seb immediately terminates seb's sessions, stops container, and invalidates cookie (401)
        const disableRes = await fetch(`${muBase}/api/admin/users/${sebUserId}`, {
          method: 'PATCH',
          headers: { Cookie: legacyAdminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ disabled: true }),
        });
        assert.equal(disableRes.status, 200);
        assert.equal(muServer.ptyManager.countUserSessions(sebUserId), 0);
        assert.equal(containerStates.get('wt-sandbox-seb'), 'exited');

        const postDisableRes = await fetch(`${muBase}/api/sessions`, {
          headers: { Cookie: sebCookie },
        });
        assert.equal(postDisableRes.status, 401);

        // Deleting seb removes passkeys & container
        const delUserRes = await fetch(`${muBase}/api/admin/users/${sebUserId}`, {
          method: 'DELETE',
          headers: { Cookie: legacyAdminCookie },
        });
        assert.equal(delUserRes.status, 200);
        assert.equal(containerStates.has('wt-sandbox-seb'), false);
      } finally {
        await muServer.close();
        fs.rmSync(outerParent, { recursive: true, force: true });
      }
    });

    await test('SandboxManager bind-mounts agy & CA certs strictly :ro without host home/.gemini, supports disabling both, and recreates on restartUserContainer', async () => {
      const agyTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-agy-sandbox-'));
      const fakeAgyBin = path.join(agyTestDir, 'fake-agy');
      const fakeCaCert = path.join(agyTestDir, 'ca-certificates.crt');
      fs.writeFileSync(fakeAgyBin, '#!/bin/sh\necho fake-agy\n', { mode: 0o755 });
      fs.writeFileSync(fakeCaCert, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');
      const realAgyBin = fs.realpathSync(fakeAgyBin);
      const realCaCert = fs.realpathSync(fakeCaCert);
      const wsRoot = path.join(agyTestDir, 'workspaces');

      const calls = [];
      const states = new Map();
      const runner = async (_bin, args) => {
        calls.push(args);
        if (args[0] === 'info') return { stdout: '29.1.0\n', stderr: '' };
        if (args[0] === 'inspect') {
          const cname = args[args.length - 1];
          const st = states.get(cname);
          if (!st) throw new Error(`No such object: ${cname}`);
          return { stdout: `${st}\n`, stderr: '' };
        }
        if (args[0] === 'run') {
          const nameIdx = args.indexOf('--name');
          states.set(args[nameIdx + 1], 'running');
          return { stdout: 'cid-1\n', stderr: '' };
        }
        if (args[0] === 'rm') {
          states.delete(args[args.length - 1]);
          return { stdout: `${args[args.length - 1]}\n`, stderr: '' };
        }
        return { stdout: '', stderr: '' };
      };

      try {
        // 1. With agyBin and caCertFile configured
        const smWithAgy = new SandboxManager({
          workspacesDir: wsRoot,
          agyBin: fakeAgyBin,
          caCertFile: fakeCaCert,
          runner,
        });
        const status1 = await smWithAgy.getDockerStatus({ refresh: true });
        assert.equal(status1.available, true);
        assert.equal(status1.agyShared, true);

        await smWithAgy.ensureUserContainer('seb');
        const sebWs = smWithAgy.getUserWorkspaceDir('seb');
        const runArgs1 = calls.find((a) => a[0] === 'run');
        assert.ok(runArgs1, 'Expected docker run call');

        // Extract every -v mount passed to docker run
        const mounts1 = [];
        for (let i = 0; i < runArgs1.length; i += 1) {
          if (runArgs1[i] === '-v') mounts1.push(runArgs1[i + 1]);
        }
        assert.deepEqual(mounts1, [
          `${sebWs}:/workspace:rw`,
          `${realAgyBin}:/usr/local/bin/agy:ro`,
          `${realCaCert}:/etc/ssl/certs/ca-certificates.crt:ro`,
        ]);
        // Never mount host /home/ or .gemini or .config
        assert.ok(
          mounts1.every(
            (m) => !m.includes('.gemini') && !m.includes('.config') && !m.startsWith('/home/')
          ),
          `Unexpected host mount in sandbox: ${JSON.stringify(mounts1)}`
        );
        // Must isolate HOME=/workspace and set SSL_CERT_FILE
        assert.ok(runArgs1.includes('HOME=/workspace'));
        assert.ok(runArgs1.includes('SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'));

        // 2. restartUserContainer recreates container (rm -f then run)
        calls.length = 0;
        const restarted = await smWithAgy.restartUserContainer('seb');
        assert.equal(restarted.status, 'running');
        const rmIdx = calls.findIndex((a) => a[0] === 'rm' && a.includes('-f'));
        const rerunIdx = calls.findIndex((a) => a[0] === 'run');
        assert.ok(rmIdx !== -1 && rerunIdx > rmIdx, 'Expected rm -f followed by docker run on restart');

        // 3. agyBin: 'false' and caCertFile: 'false' disable both bind-mounts cleanly
        calls.length = 0;
        states.clear();
        const smDisabled = new SandboxManager({
          workspacesDir: wsRoot,
          agyBin: 'false',
          caCertFile: 'false',
          runner,
        });
        const status2 = await smDisabled.getDockerStatus({ refresh: true });
        assert.equal(status2.agyShared, false);

        await smDisabled.ensureUserContainer('seb');
        const runArgs2 = calls.find((a) => a[0] === 'run');
        const mounts2 = [];
        for (let i = 0; i < runArgs2.length; i += 1) {
          if (runArgs2[i] === '-v') mounts2.push(runArgs2[i + 1]);
        }
        assert.deepEqual(mounts2, [`${sebWs}:/workspace:rw`]);
        assert.equal(
          runArgs2.includes('SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'),
          false,
          'SSL_CERT_FILE must not be passed when caCertFile is disabled'
        );
      } finally {
        fs.rmSync(agyTestDir, { recursive: true, force: true });
      }
    });

    await test('Admin can register a passkey directly as a new sandboxed OS user (newUser) and assign existing passkeys via POST /api/admin/passkeys/:id/assign', async () => {
      // Build a real ES256 attestationType="none" WebAuthn registration response
      function buildNoneRegistrationResponse({ challenge, origin, rpId }) {
        const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const jwk = publicKey.export({ format: 'jwk' });
        const x = Buffer.from(jwk.x, 'base64url');
        const y = Buffer.from(jwk.y, 'base64url');
        const credId = crypto.randomBytes(16);
        const rpIdHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
        const flags = Buffer.from([0x45]); // UP | UV | AT
        const signCount = Buffer.alloc(4);
        const aaguid = Buffer.alloc(16);
        const credIdLen = Buffer.alloc(2);
        credIdLen.writeUInt16BE(credId.length, 0);
        const coseKey = Buffer.concat([
          Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
          x,
          Buffer.from([0x22, 0x58, 0x20]),
          y,
        ]);
        const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credIdLen, credId, coseKey]);
        const authDataLenHdr =
          authData.length < 256
            ? Buffer.from([0x58, authData.length])
            : Buffer.from([0x59, (authData.length >> 8) & 0xff, authData.length & 0xff]);
        const attestationObject = Buffer.concat([
          Buffer.from([0xa3, 0x63]),
          Buffer.from('fmt', 'utf8'),
          Buffer.from([0x64]),
          Buffer.from('none', 'utf8'),
          Buffer.from([0x67]),
          Buffer.from('attStmt', 'utf8'),
          Buffer.from([0xa0, 0x68]),
          Buffer.from('authData', 'utf8'),
          authDataLenHdr,
          authData,
        ]);
        const clientDataJSON = Buffer.from(
          JSON.stringify({
            type: 'webauthn.create',
            challenge,
            origin,
            crossOrigin: false,
          }),
          'utf8'
        );
        const idB64 = credId.toString('base64url');
        return {
          id: idB64,
          rawId: idB64,
          type: 'public-key',
          response: {
            clientDataJSON: clientDataJSON.toString('base64url'),
            attestationObject: attestationObject.toString('base64url'),
            transports: ['internal'],
          },
          clientExtensionResults: {},
        };
      }

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-newuser-reg-'));
      const workspacesDir = path.join(dir, 'workspaces');
      const nowIso = new Date().toISOString();
      const secret = crypto.randomBytes(32).toString('hex');

      fs.writeFileSync(
        path.join(dir, 'auth.json'),
        JSON.stringify(
          {
            version: 2,
            sessionSecret: secret,
            users: [
              {
                id: 'admin',
                username: 'admin',
                displayName: 'Admin',
                role: 'admin',
                disabled: false,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
              {
                id: 'usr_member1',
                username: 'member1',
                displayName: 'Member 1',
                role: 'member',
                disabled: false,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
            ],
            passkeys: [
              {
                id: 'pk-admin-main',
                userId: 'admin',
                publicKey: Buffer.from('a1').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'multiDevice',
                backedUp: true,
                name: 'Admin Main',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
              {
                id: 'pk-admin-extra',
                userId: 'admin',
                publicKey: Buffer.from('a2').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'singleDevice',
                backedUp: false,
                name: 'Extra Device',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
              {
                id: 'pk-member1',
                userId: 'usr_member1',
                publicKey: Buffer.from('m1').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'singleDevice',
                backedUp: false,
                name: 'Member Key',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
            ],
            invites: [],
            setupCode: null,
          },
          null,
          2
        ),
        { mode: 0o600 }
      );

      const states = new Map();
      const mockSandbox = new SandboxManager({
        workspacesDir,
        agyBin: 'false',
        runner: async (_bin, args) => {
          if (args[0] === 'info') return { stdout: '29.1.0\n', stderr: '' };
          if (args[0] === 'inspect') {
            const cname = args[args.length - 1];
            const st = states.get(cname);
            if (!st) throw new Error(`No such object: ${cname}`);
            return { stdout: `${st}\n`, stderr: '' };
          }
          if (args[0] === 'run') {
            const nameIdx = args.indexOf('--name');
            states.set(args[nameIdx + 1], 'running');
            return { stdout: 'cid-alex\n', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      });

      const srv = createTerminalServer({
        dataDir: dir,
        authRequired: true,
        autoCreateDefault: false,
        token: '',
        mongoUri: '',
        rpId: 'localhost',
        origin: 'http://localhost',
        sandboxManager: mockSandbox,
      });
      await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
      const port = srv.server.address().port;
      const base = `http://127.0.0.1:${port}`;

      const adminCookie = `wt_session=${encodeURIComponent(
        srv.authManager.createSessionToken({
          passkeyId: 'pk-admin-main',
          passkeyName: 'Admin Main',
          userId: 'admin',
        })
      )}`;
      const memberCookie = `wt_session=${encodeURIComponent(
        srv.authManager.createSessionToken({
          passkeyId: 'pk-member1',
          passkeyName: 'Member Key',
          userId: 'usr_member1',
        })
      )}`;

      try {
        // 1. Non-admin member attempting newUser MUST be rejected with 403
        const memberAttempt = await fetch(`${base}/api/auth/register/options`, {
          method: 'POST',
          headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Sneaky',
            newUser: { username: 'sneaky', displayName: 'Sneaky', role: 'member' },
          }),
        });
        assert.equal(memberAttempt.status, 403);

        // 2. Authenticated admin starts registration for a new sandboxed member user `alex`
        const optRes = await fetch(`${base}/api/auth/register/options`, {
          method: 'POST',
          headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Alex Laptop',
            newUser: { username: 'alex', displayName: 'Alex', role: 'member' },
          }),
        });
        assert.equal(optRes.status, 200);
        const optBody = await optRes.json();
        assert.equal(optBody.options.user.name, 'alex');
        assert.equal(optBody.options.user.displayName, 'Alex');

        const regResponse = buildNoneRegistrationResponse({
          challenge: optBody.options.challenge,
          origin: 'http://localhost',
          rpId: 'localhost',
        });

        const verifyRes = await fetch(`${base}/api/auth/register/verify`, {
          method: 'POST',
          headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            challengeId: optBody.challengeId,
            name: 'Alex Laptop',
            response: regResponse,
          }),
        });
        assert.equal(verifyRes.status, 200);
        const verifyBody = await verifyRes.json();
        assert.equal(verifyBody.ok, true);
        assert.equal(verifyBody.createdNewUser, true);
        assert.equal(verifyBody.user?.username, 'alex');
        assert.equal(verifyBody.user?.role, 'member');
        assert.equal(verifyBody.sandboxReady, true);

        // Verify admin's wt_session cookie was NOT overwritten
        const setCookieHeader = verifyRes.headers.get('set-cookie') || '';
        assert.ok(
          !setCookieHeader.includes('wt_session='),
          `Admin wt_session cookie must not be overwritten, got: ${setCookieHeader}`
        );

        // Workspace dir & container were provisioned for alex
        assert.equal(fs.existsSync(path.join(workspacesDir, 'alex')), true);
        assert.equal(states.get('wt-sandbox-alex'), 'running');

        // Duplicate username rejected with 409
        const dupRes = await fetch(`${base}/api/auth/register/options`, {
          method: 'POST',
          headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            newUser: { username: 'alex', role: 'member' },
          }),
        });
        assert.equal(dupRes.status, 409);

        // 3. GET /api/admin/users includes passkeys array without publicKey
        const usersList = await (
          await fetch(`${base}/api/admin/users`, { headers: { Cookie: adminCookie } })
        ).json();
        const adminEntry = usersList.users.find((u) => u.id === 'admin');
        assert.equal(adminEntry.passkeyCount, 2);
        assert.equal(adminEntry.passkeys.length, 2);
        assert.equal('publicKey' in adminEntry.passkeys[0], false);

        // 4. POST /api/admin/passkeys/:id/assign rejects non-admins (403) and lets admin move pk-admin-extra -> casey
        const memberAssignRes = await fetch(`${base}/api/admin/passkeys/pk-admin-extra/assign`, {
          method: 'POST',
          headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'casey', displayName: 'Casey', role: 'member' }),
        });
        assert.equal(memberAssignRes.status, 403);

        const adminAssignRes = await fetch(`${base}/api/admin/passkeys/pk-admin-extra/assign`, {
          method: 'POST',
          headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'casey', displayName: 'Casey', role: 'member' }),
        });
        assert.equal(adminAssignRes.status, 200);
        const assigned = await adminAssignRes.json();
        assert.equal(assigned.ok, true);
        assert.equal(assigned.user.username, 'casey');
        assert.equal(assigned.user.role, 'member');
        assert.equal(assigned.passkey.id, 'pk-admin-extra');
        assert.equal(fs.existsSync(path.join(workspacesDir, 'casey')), true);
      } finally {
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await test('Revoking/reassigning a member last passkey shuts down their sandbox container, plus startup reconciliation and stopAllManagedContainers', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-revoke-stop-'));
      const workspacesDir = path.join(dir, 'workspaces');
      const fakeDockerScript = path.join(dir, 'fake-docker.sh');
      fs.writeFileSync(fakeDockerScript, '#!/bin/sh\nexec /bin/sh\n', { mode: 0o755 });

      const nowIso = new Date().toISOString();
      const secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(
        path.join(dir, 'auth.json'),
        JSON.stringify(
          {
            version: 2,
            sessionSecret: secret,
            users: [
              {
                id: 'admin',
                username: 'admin',
                displayName: 'Admin',
                role: 'admin',
                disabled: false,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
              {
                id: 'usr_alice',
                username: 'alice',
                displayName: 'Alice',
                role: 'member',
                disabled: false,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
              {
                id: 'usr_bob',
                username: 'bob',
                displayName: 'Bob',
                role: 'member',
                disabled: false,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
              {
                id: 'usr_disabled',
                username: 'disableduser',
                displayName: 'Disabled',
                role: 'member',
                disabled: true,
                createdAt: nowIso,
                lastLoginAt: nowIso,
              },
            ],
            passkeys: [
              {
                id: 'pk-admin-only',
                userId: 'admin',
                publicKey: Buffer.from('a').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'multiDevice',
                backedUp: true,
                name: 'Admin Only',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
              {
                id: 'pk-alice-only',
                userId: 'usr_alice',
                publicKey: Buffer.from('al').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'singleDevice',
                backedUp: false,
                name: 'Alice Key',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
              {
                id: 'pk-bob-only',
                userId: 'usr_bob',
                publicKey: Buffer.from('b').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'singleDevice',
                backedUp: false,
                name: 'Bob Key',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
              {
                id: 'pk-disabled',
                userId: 'usr_disabled',
                publicKey: Buffer.from('d').toString('base64url'),
                counter: 1,
                transports: ['internal'],
                deviceType: 'singleDevice',
                backedUp: false,
                name: 'Disabled Key',
                createdAt: nowIso,
                lastUsedAt: nowIso,
              },
            ],
            invites: [],
            setupCode: null,
          },
          null,
          2
        ),
        { mode: 0o600 }
      );

      const runningContainers = new Map([
        ['wt-sandbox-alice', 'alice'],
        ['wt-sandbox-bob', 'bob'],
        ['wt-sandbox-disableduser', 'disableduser'],
        ['wt-sandbox-orphan', 'orphan'],
      ]);
      const stoppedContainers = [];

      const mockSandbox = new SandboxManager({
        workspacesDir,
        dockerBin: fakeDockerScript,
        agyBin: 'false',
        caCertFile: 'false',
        runner: async (_bin, args) => {
          if (args[0] === 'info') return { stdout: '29.1.0\n', stderr: '' };
          if (args[0] === 'ps') {
            const lines = Array.from(runningContainers.entries()).map(
              ([cname, uname]) => `${cname}\t${uname}`
            );
            return { stdout: lines.length ? `${lines.join('\n')}\n` : '', stderr: '' };
          }
          if (args[0] === 'inspect') {
            const cname = args[args.length - 1];
            return { stdout: runningContainers.has(cname) ? 'running\n' : 'exited\n', stderr: '' };
          }
          if (args[0] === 'stop') {
            const cname = args[args.length - 1];
            stoppedContainers.push(cname);
            runningContainers.delete(cname);
            return { stdout: `${cname}\n`, stderr: '' };
          }
          if (args[0] === 'run') {
            const nameIdx = args.indexOf('--name');
            const cname = args[nameIdx + 1];
            const uname = cname.replace(/^wt-sandbox-/, '');
            runningContainers.set(cname, uname);
            return { stdout: 'cid\n', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      });

      const srv = createTerminalServer({
        dataDir: dir,
        authRequired: true,
        autoCreateDefault: false,
        token: '',
        mongoUri: '',
        sandboxManager: mockSandbox,
      });

      // 1. Startup init() reconciles running containers -> stops disableduser & orphan, keeps alice & bob running!
      await srv.init();
      assert.equal(runningContainers.has('wt-sandbox-alice'), true);
      assert.equal(runningContainers.has('wt-sandbox-bob'), true);
      assert.equal(runningContainers.has('wt-sandbox-disableduser'), false);
      assert.equal(runningContainers.has('wt-sandbox-orphan'), false);
      assert.ok(stoppedContainers.includes('wt-sandbox-disableduser'));
      assert.ok(stoppedContainers.includes('wt-sandbox-orphan'));

      await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
      const port = srv.server.address().port;
      const base = `http://127.0.0.1:${port}`;

      const adminCookie = `wt_session=${encodeURIComponent(
        srv.authManager.createSessionToken({
          passkeyId: 'pk-admin-only',
          passkeyName: 'Admin Only',
          userId: 'admin',
        })
      )}`;
      const aliceCookie = `wt_session=${encodeURIComponent(
        srv.authManager.createSessionToken({
          passkeyId: 'pk-alice-only',
          passkeyName: 'Alice Key',
          userId: 'usr_alice',
        })
      )}`;
      const bobCookie = `wt_session=${encodeURIComponent(
        srv.authManager.createSessionToken({
          passkeyId: 'pk-bob-only',
          passkeyName: 'Bob Key',
          userId: 'usr_bob',
        })
      )}`;

      try {
        // Spawn active sandbox sessions for alice and bob
        assert.equal(
          (
            await fetch(`${base}/api/sessions`, {
              method: 'POST',
              headers: { Cookie: aliceCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Alice Term' }),
            })
          ).status,
          201
        );
        assert.equal(
          (
            await fetch(`${base}/api/sessions`, {
              method: 'POST',
              headers: { Cookie: bobCookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Bob Term' }),
            })
          ).status,
          201
        );
        assert.equal(srv.ptyManager.countUserSessions('usr_alice'), 1);
        assert.equal(srv.ptyManager.countUserSessions('usr_bob'), 1);

        // Non-admin member cannot call DELETE /api/admin/passkeys/:id -> 403
        assert.equal(
          (
            await fetch(`${base}/api/admin/passkeys/pk-bob-only`, {
              method: 'DELETE',
              headers: { Cookie: aliceCookie },
            })
          ).status,
          403
        );

        // Admin cannot delete the last active admin passkey -> 400
        assert.equal(
          (
            await fetch(`${base}/api/admin/passkeys/pk-admin-only`, {
              method: 'DELETE',
              headers: { Cookie: adminCookie },
            })
          ).status,
          400
        );

        // 2. Admin revokes Alice's last passkey -> terminates Alice's PTYs, invalidates cookie (401), stops wt-sandbox-alice!
        const revokeAliceRes = await fetch(`${base}/api/admin/passkeys/pk-alice-only`, {
          method: 'DELETE',
          headers: { Cookie: adminCookie },
        });
        assert.equal(revokeAliceRes.status, 200);
        const revokeAliceBody = await revokeAliceRes.json();
        assert.equal(revokeAliceBody.ok, true);
        assert.equal(revokeAliceBody.remainingPasskeysForUser, 0);
        assert.equal(revokeAliceBody.sandboxStopped, true);
        assert.equal(srv.ptyManager.countUserSessions('usr_alice'), 0);
        assert.equal(runningContainers.has('wt-sandbox-alice'), false);
        assert.equal(
          (await fetch(`${base}/api/sessions`, { headers: { Cookie: aliceCookie } })).status,
          401
        );

        // 3. Reassigning Bob's only passkey away to new user `carol` -> terminates Bob's PTYs and stops wt-sandbox-bob!
        const moveBobRes = await fetch(`${base}/api/admin/passkeys/pk-bob-only/assign`, {
          method: 'POST',
          headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'carol', displayName: 'Carol', role: 'member' }),
        });
        assert.equal(moveBobRes.status, 200);
        assert.equal(srv.ptyManager.countUserSessions('usr_bob'), 0);
        assert.equal(runningContainers.has('wt-sandbox-bob'), false);

        // 4. stopAllManagedContainers stops every remaining running sandbox container
        runningContainers.set('wt-sandbox-carol', 'carol');
        runningContainers.set('wt-sandbox-extra', 'extra');
        const stopAllRes = await mockSandbox.stopAllManagedContainers();
        assert.deepEqual(stopAllRes.stopped.sort(), ['wt-sandbox-carol', 'wt-sandbox-extra']);
        assert.equal(runningContainers.size, 0);
      } finally {
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await test('GET /api/files/raw streams MP4/MP3 media with 206 byte ranges, 416 errors, download header, and member rootJail', async () => {
      // Unit checks on parseHttpRange
      assert.equal(parseHttpRange(undefined, 100), null);
      assert.equal(parseHttpRange('', 100), null);
      assert.deepEqual(parseHttpRange('bytes=0-15', 100), { ok: true, start: 0, end: 15 });
      assert.deepEqual(parseHttpRange('bytes=10-', 100), { ok: true, start: 10, end: 99 });
      assert.deepEqual(parseHttpRange('bytes=-8', 100), { ok: true, start: 92, end: 99 });
      assert.deepEqual(parseHttpRange('bytes=-500', 100), { ok: true, start: 0, end: 99 });
      assert.deepEqual(parseHttpRange('bytes=0-500', 100), { ok: true, start: 0, end: 99 });
      assert.deepEqual(parseHttpRange('bytes=100-110', 100), { ok: false });
      assert.deepEqual(parseHttpRange('bytes=20-10', 100), { ok: false });
      assert.deepEqual(parseHttpRange('bytes=-0', 100), { ok: false });
      assert.deepEqual(parseHttpRange('bytes=0-0', 0), { ok: false });
      assert.deepEqual(parseHttpRange('items=0-10', 100), { ok: false });

      const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termocean-media-test-'));
      try {
        const mp4Bytes = Buffer.from(
          '00000018ftypmp4200000000mp42isom_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789'
        );
        const mp3Bytes = Buffer.from(
          'ID3\x03\x00\x00\x00\x00\x00\x0f_AUDIO_PAYLOAD_0123456789_END_MP3!'
        );
        const mp4Path = path.join(mediaDir, 'demo clip.mp4');
        const mp3Path = path.join(mediaDir, 'track-01.mp3');
        const webmPath = path.join(mediaDir, 'screen.webm');
        fs.writeFileSync(mp4Path, mp4Bytes);
        fs.writeFileSync(mp3Path, mp3Bytes);
        fs.writeFileSync(webmPath, Buffer.from('WEBM_DATA'));

        // 1. 200 full responses with Accept-Ranges & exact MIME types
        const mp4Full = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp4Path)}`);
        assert.equal(mp4Full.status, 200);
        assert.equal(mp4Full.headers.get('content-type'), 'video/mp4');
        assert.equal(mp4Full.headers.get('accept-ranges'), 'bytes');
        assert.equal(mp4Full.headers.get('content-length'), String(mp4Bytes.length));
        assert.equal(mp4Full.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(mp4Full.headers.get('cache-control'), 'no-store');
        assert.deepEqual(Buffer.from(await mp4Full.arrayBuffer()), mp4Bytes);

        const mp3Full = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp3Path)}`);
        assert.equal(mp3Full.status, 200);
        assert.equal(mp3Full.headers.get('content-type'), 'audio/mpeg');
        assert.equal(mp3Full.headers.get('accept-ranges'), 'bytes');
        assert.equal(mp3Full.headers.get('content-length'), String(mp3Bytes.length));
        assert.deepEqual(Buffer.from(await mp3Full.arrayBuffer()), mp3Bytes);

        const webmHead = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(webmPath)}`,
          { method: 'HEAD' }
        );
        assert.equal(webmHead.status, 200);
        assert.equal(webmHead.headers.get('content-type'), 'video/webm');
        assert.equal(webmHead.headers.get('accept-ranges'), 'bytes');
        assert.equal(webmHead.headers.get('content-length'), '9');

        // 2. 206 Partial Content: bytes=0-15, bytes=10-, bytes=-8
        const rStart = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp4Path)}`, {
          headers: { Range: 'bytes=0-15' },
        });
        assert.equal(rStart.status, 206);
        assert.equal(rStart.headers.get('content-type'), 'video/mp4');
        assert.equal(rStart.headers.get('accept-ranges'), 'bytes');
        assert.equal(rStart.headers.get('content-range'), `bytes 0-15/${mp4Bytes.length}`);
        assert.equal(rStart.headers.get('content-length'), '16');
        assert.deepEqual(Buffer.from(await rStart.arrayBuffer()), mp4Bytes.subarray(0, 16));

        const rOpen = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp4Path)}`, {
          headers: { Range: 'bytes=10-' },
        });
        assert.equal(rOpen.status, 206);
        assert.equal(
          rOpen.headers.get('content-range'),
          `bytes 10-${mp4Bytes.length - 1}/${mp4Bytes.length}`
        );
        assert.equal(rOpen.headers.get('content-length'), String(mp4Bytes.length - 10));
        assert.deepEqual(Buffer.from(await rOpen.arrayBuffer()), mp4Bytes.subarray(10));

        const rSuffix = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp3Path)}`, {
          headers: { Range: 'bytes=-8' },
        });
        assert.equal(rSuffix.status, 206);
        assert.equal(rSuffix.headers.get('content-type'), 'audio/mpeg');
        assert.equal(
          rSuffix.headers.get('content-range'),
          `bytes ${mp3Bytes.length - 8}-${mp3Bytes.length - 1}/${mp3Bytes.length}`
        );
        assert.equal(rSuffix.headers.get('content-length'), '8');
        assert.deepEqual(
          Buffer.from(await rSuffix.arrayBuffer()),
          mp3Bytes.subarray(mp3Bytes.length - 8)
        );

        // 3. 416 Range Not Satisfiable on out-of-bounds range
        const r416 = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp4Path)}`, {
          headers: { Range: `bytes=${mp4Bytes.length + 10}-${mp4Bytes.length + 20}` },
        });
        assert.equal(r416.status, 416);
        assert.equal(r416.headers.get('content-range'), `bytes */${mp4Bytes.length}`);

        const rBad = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mp3Path)}`, {
          headers: { Range: 'bytes=30-10' },
        });
        assert.equal(rBad.status, 416);
        assert.equal(rBad.headers.get('content-range'), `bytes */${mp3Bytes.length}`);

        // 4. ?download=1 sets Content-Disposition: attachment with sanitized filename (ASCII + RFC 5987 Unicode)
        assert.equal(
          buildContentDispositionAttachment('demo clip.mp4'),
          'attachment; filename="demo clip.mp4"'
        );
        const macHeader = buildContentDispositionAttachment('Screen Recording\u202fAM.mp4');
        assert.ok(macHeader.startsWith('attachment; filename="Screen Recording_AM.mp4"; filename*=UTF-8\'\''));
        assert.ok(macHeader.includes('%E2%80%AF'));
        assert.equal(/[^\x20-\x7e]/.test(macHeader), false);

        const dlRes = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(mp4Path)}&download=1`
        );
        assert.equal(dlRes.status, 200);
        assert.equal(dlRes.headers.get('content-disposition'), 'attachment; filename="demo clip.mp4"');
        assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), mp4Bytes);

        // macOS narrow no-break space (\u202f) filename must return 200 (never ERR_INVALID_CHAR 500)
        const macMp4Path = path.join(mediaDir, 'Screen Recording\u202fAM.mp4');
        fs.writeFileSync(macMp4Path, mp4Bytes);
        const macDlRes = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(macMp4Path)}&download=1`
        );
        assert.equal(macDlRes.status, 200);
        assert.equal(macDlRes.headers.get('content-type'), 'video/mp4');
        assert.equal(
          macDlRes.headers.get('content-disposition'),
          'attachment; filename="Screen Recording_AM.mp4"; filename*=UTF-8\'\'Screen%20Recording%E2%80%AFAM.mp4'
        );
        assert.deepEqual(Buffer.from(await macDlRes.arrayBuffer()), mp4Bytes);

        // Non-media files (.mkv, .txt) stream cleanly with ?download=1, while inline preview still returns 400
        const mkvPath = path.join(mediaDir, 'archive.mkv');
        const txtPath = path.join(mediaDir, 'notes.txt');
        const mkvBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x01, 0x02, 0x03]);
        const txtBytes = Buffer.from('hello download text\n', 'utf8');
        fs.writeFileSync(mkvPath, mkvBytes);
        fs.writeFileSync(txtPath, txtBytes);

        const mkvInline = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(mkvPath)}`);
        assert.equal(mkvInline.status, 400);
        const txtInline = await fetch(`${baseUrl}/api/files/raw?path=${encodeURIComponent(txtPath)}`);
        assert.equal(txtInline.status, 400);

        const mkvDl = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(mkvPath)}&download=1`
        );
        assert.equal(mkvDl.status, 200);
        assert.equal(mkvDl.headers.get('content-type'), 'application/octet-stream');
        assert.equal(mkvDl.headers.get('content-disposition'), 'attachment; filename="archive.mkv"');
        assert.equal(mkvDl.headers.get('x-content-type-options'), 'nosniff');
        assert.deepEqual(Buffer.from(await mkvDl.arrayBuffer()), mkvBytes);

        const txtDl = await fetch(
          `${baseUrl}/api/files/raw?path=${encodeURIComponent(txtPath)}&download=1`
        );
        assert.equal(txtDl.status, 200);
        assert.equal(txtDl.headers.get('content-type'), 'application/octet-stream');
        assert.equal(txtDl.headers.get('content-disposition'), 'attachment; filename="notes.txt"');
        assert.deepEqual(Buffer.from(await txtDl.arrayBuffer()), txtBytes);

        // Early binary sniff in /api/files/read detects binary files without reading full 1 MiB
        const bigBinPath = path.join(mediaDir, 'big-video.mp4');
        const bigBin = Buffer.alloc(64 * 1024, 0x41);
        bigBin[12] = 0x00;
        fs.writeFileSync(bigBinPath, bigBin);
        const readBinRes = await fetch(
          `${baseUrl}/api/files/read?path=${encodeURIComponent(bigBinPath)}`
        );
        assert.equal(readBinRes.status, 200);
        const readBinBody = await readBinRes.json();
        assert.equal(readBinBody.isBinary, true);
        assert.equal(readBinBody.content, '');
        assert.equal(readBinBody.size, 64 * 1024);

        // 5. Member rootJail allows media inside workspace and blocks media outside with 403
        const jailDataDir = path.join(mediaDir, 'jail-data');
        const jailWorkspacesDir = path.join(jailDataDir, 'workspaces');
        fs.mkdirSync(jailWorkspacesDir, { recursive: true });
        const nowIso = new Date().toISOString();
        fs.writeFileSync(
          path.join(jailDataDir, 'auth.json'),
          JSON.stringify(
            {
              version: 2,
              sessionSecret: crypto.randomBytes(32).toString('base64url'),
              users: [
                {
                  id: 'usr_admin',
                  username: 'admin',
                  displayName: 'Admin',
                  role: 'admin',
                  disabled: false,
                  createdAt: nowIso,
                },
                {
                  id: 'usr_media',
                  username: 'mediauser',
                  displayName: 'Media User',
                  role: 'member',
                  disabled: false,
                  createdAt: nowIso,
                },
              ],
              passkeys: [
                {
                  id: 'pk-admin-media',
                  userId: 'usr_admin',
                  publicKey: Buffer.from('a').toString('base64url'),
                  counter: 1,
                  transports: ['internal'],
                  deviceType: 'singleDevice',
                  backedUp: true,
                  name: 'Admin',
                  createdAt: nowIso,
                  lastUsedAt: nowIso,
                },
                {
                  id: 'pk-member-media',
                  userId: 'usr_media',
                  publicKey: Buffer.from('m').toString('base64url'),
                  counter: 1,
                  transports: ['internal'],
                  deviceType: 'singleDevice',
                  backedUp: false,
                  name: 'Media Member',
                  createdAt: nowIso,
                  lastUsedAt: nowIso,
                },
              ],
              invites: [],
              setupCode: null,
            },
            null,
            2
          ),
          { mode: 0o600 }
        );

        const noopSandbox = new SandboxManager({
          workspacesDir: jailWorkspacesDir,
          dockerBin: '/nonexistent-docker',
          agyBin: 'false',
          caCertFile: 'false',
          runner: async () => ({ stdout: '', stderr: '' }),
        });
        const memberWs = noopSandbox.ensureUserWorkspaceDir('mediauser');
        const insideMp4 = path.join(memberWs, 'inside.mp4');
        const insideMp3 = path.join(memberWs, 'inside.mp3');
        const insideMkv = path.join(memberWs, 'inside.mkv');
        fs.writeFileSync(insideMp4, mp4Bytes);
        fs.writeFileSync(insideMp3, mp3Bytes);
        fs.writeFileSync(insideMkv, mkvBytes);

        const jailSrv = createTerminalServer({
          dataDir: jailDataDir,
          workspacesDir: jailWorkspacesDir,
          sandboxManager: noopSandbox,
          authRequired: true,
          autoCreateDefault: false,
          mongoUri: '',
          flameApiUrl: '',
        });
        await jailSrv.init();
        await new Promise((resolve) => jailSrv.server.listen(0, '127.0.0.1', resolve));
        const jailBase = `http://127.0.0.1:${jailSrv.server.address().port}`;
        try {
          const memberToken = jailSrv.authManager.createSessionToken({
            passkeyId: 'pk-member-media',
            passkeyName: 'Media Member',
            userId: 'usr_media',
          });
          const memberCookie = `wt_session=${encodeURIComponent(memberToken)}`;

          // Allowed inside workspace (206 range + 200)
          const okInsideMp4 = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(insideMp4)}`,
            { headers: { Cookie: memberCookie, Range: 'bytes=0-7' } }
          );
          assert.equal(okInsideMp4.status, 206);
          assert.deepEqual(Buffer.from(await okInsideMp4.arrayBuffer()), mp4Bytes.subarray(0, 8));

          const okInsideMp3 = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(insideMp3)}`,
            { headers: { Cookie: memberCookie } }
          );
          assert.equal(okInsideMp3.status, 200);
          assert.equal(okInsideMp3.headers.get('content-type'), 'audio/mpeg');

          const okInsideMkvDl = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(insideMkv)}&download=1`,
            { headers: { Cookie: memberCookie } }
          );
          assert.equal(okInsideMkvDl.status, 200);
          assert.equal(okInsideMkvDl.headers.get('content-type'), 'application/octet-stream');
          assert.equal(
            okInsideMkvDl.headers.get('content-disposition'),
            'attachment; filename="inside.mkv"'
          );

          // Blocked outside workspace (403)
          const blockedMp4 = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(mp4Path)}`,
            { headers: { Cookie: memberCookie } }
          );
          assert.equal(blockedMp4.status, 403);

          const blockedMp3 = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(mp3Path)}`,
            { headers: { Cookie: memberCookie } }
          );
          assert.equal(blockedMp3.status, 403);

          const blockedMkvDl = await fetch(
            `${jailBase}/api/files/raw?path=${encodeURIComponent(mkvPath)}&download=1`,
            { headers: { Cookie: memberCookie } }
          );
          assert.equal(blockedMkvDl.status, 403);
        } finally {
          await jailSrv.close();
        }
      } finally {
        fs.rmSync(mediaDir, { recursive: true, force: true });
      }
    });

    console.log(`\nAll ${passed} backend tests passed!`);
  } finally {
    try {
      execFileSync('tmux', ['kill-session', '-t', testTmuxName], { stdio: 'ignore' });
    } catch {
      // ignore
    }
    await instance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
