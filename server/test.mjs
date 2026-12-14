import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { WebSocket } from 'ws';

import { createTerminalServer } from './index.js';
import { stripAnsi } from './ptyManager.js';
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

      // Live resize check (TIOCSWINSZ)
      ws.send(JSON.stringify({ type: 'resize', cols: 132, rows: 42 }));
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
        const cliEnv = { ...process.env, DATA_DIR: authDir };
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
          s1 = createTerminalServer({
            dataDir: persistDir,
            authRequired: false,
            autoCreateDefault: false,
            token: '',
            mongoUri,
            mongoDb: mongoTestDb,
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
