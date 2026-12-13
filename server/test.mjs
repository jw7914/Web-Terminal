import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

import { createTerminalServer } from './index.js';
import { stripAnsi } from './ptyManager.js';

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
  const snippetsPath = path.join(tmpDir, 'snippets.json');
  const testTmuxName = `termocean_test_${process.pid}`;

  const instance = createTerminalServer({
    snippetsPath,
    autoCreateDefault: true,
    token: '',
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

  console.log(`Running TermOcean backend tests on ${baseUrl} (engine: ${instance.ptyManager.engine})`);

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

    await test('Snippets CRUD persists to disk and pre-seeds defaults', async () => {
      const listRes = await fetch(`${baseUrl}/api/snippets`);
      assert.equal(listRes.status, 200);
      const { snippets } = await listRes.json();
      assert.ok(snippets.length >= 6, `Expected >= 6 seeded snippets, got ${snippets.length}`);

      const createRes = await fetch(`${baseUrl}/api/snippets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Custom Ping',
          command: 'echo "SNIPPET_PING"',
          category: 'Custom',
          description: 'Test snippet',
          autoRun: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const { snippet } = await createRes.json();
      assert.equal(snippet.name, 'Custom Ping');
      assert.equal(snippet.autoRun, true);

      // Verify persisted JSON file contains the new snippet
      const diskData = JSON.parse(fs.readFileSync(snippetsPath, 'utf8'));
      assert.ok(diskData.some((s) => s.id === snippet.id));

      const delRes = await fetch(`${baseUrl}/api/snippets/${snippet.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.ok, true);

      const afterRes = await fetch(`${baseUrl}/api/snippets`);
      const afterBody = await afterRes.json();
      assert.ok(!afterBody.snippets.some((s) => s.id === snippet.id));
    });

    await test('DELETE /api/sessions/:id removes session and returns 404 thereafter', async () => {
      const delRes = await fetch(`${baseUrl}/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { ok: true });

      const delAgain = await fetch(`${baseUrl}/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.equal(delAgain.status, 404);
    });

    await test('Optional TERMINAL_GUI_TOKEN protects /api/* and /ws/*', async () => {
      const authed = createTerminalServer({
        snippetsPath: path.join(tmpDir, 'auth-snippets.json'),
        autoCreateDefault: true,
        token: 'super-secret-token',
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

        // Protected API succeeds with Bearer header
        const bearerRes = await fetch(`http://127.0.0.1:${authPort}/api/sessions`, {
          headers: { Authorization: 'Bearer super-secret-token' },
        });
        assert.equal(bearerRes.status, 200);
        const { sessions } = await bearerRes.json();
        const sid = sessions[0].id;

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
