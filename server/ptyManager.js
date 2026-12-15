import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pty from 'node-pty';

const MAX_SCROLLBACK_BYTES = 128 * 1024;
const TMUX_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const MIN_COLS = 20;
const MAX_COLS = 1000;
const MIN_ROWS = 5;
const MAX_ROWS = 300;

/**
 * Strip ANSI escape sequences and normalize carriage returns for plain-text transcript downloads.
 */
export function stripAnsi(input) {
  if (!input) return '';
  let text = input
    // OSC sequences (BEL or ST terminated)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // DCS / SOS / PM / APC sequences
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g, '')
    // CSI sequences
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // Two-character ESC sequences and charset designations
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\x1b[()#][0-9A-Za-z]/g, '')
    // Normalize CRLF -> LF
    .replace(/\r\n/g, '\n');

  // Resolve inline carriage returns (e.g. progress bars / prompt redraws) line by line
  const lines = text.split('\n').map((line) => {
    if (!line.includes('\r')) return line;
    const parts = line.split('\r');
    let resolved = '';
    for (const part of parts) {
      if (part.length >= resolved.length) {
        resolved = part;
      } else {
        resolved = part + resolved.slice(part.length);
      }
    }
    return resolved;
  });

  // Remove remaining non-printable control chars except tab and newline
  return lines.join('\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function clamp(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function resolveDefaultShell() {
  const envShell = process.env.SHELL;
  if (envShell && fs.existsSync(envShell)) return envShell;
  if (fs.existsSync('/bin/bash')) return '/bin/bash';
  return '/bin/sh';
}

function resolveCwd(requestedCwd) {
  const fallback = os.homedir();
  if (!requestedCwd || typeof requestedCwd !== 'string') return fallback;
  const expanded = requestedCwd.startsWith('~')
    ? path.join(os.homedir(), requestedCwd.slice(1))
    : requestedCwd;
  const resolved = path.resolve(expanded);
  try {
    if (fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch {
    // fall through
  }
  return fallback;
}

function resolveShell(requestedShell, { allowFallback = false } = {}) {
  if (!requestedShell || typeof requestedShell !== 'string') {
    return resolveDefaultShell();
  }
  const trimmed = requestedShell.trim();
  if (!trimmed) return resolveDefaultShell();
  // Disallow whitespace/control chars in shell binary path
  if (/[\s\0]/.test(trimmed)) {
    if (allowFallback) return resolveDefaultShell();
    throw Object.assign(new Error('Invalid shell path'), { statusCode: 400 });
  }
  if (!fs.existsSync(trimmed)) {
    if (allowFallback) return resolveDefaultShell();
    throw Object.assign(new Error(`Shell not found: ${trimmed}`), { statusCode: 400 });
  }
  return trimmed;
}

function readLiveCwd(pid, fallback) {
  if (!pid || process.platform !== 'linux') return fallback;
  try {
    const live = fs.readlinkSync(`/proc/${pid}/cwd`);
    if (live && fs.existsSync(live)) {
      return live;
    }
  } catch {
    // Process may have exited or /proc may be inaccessible
  }
  return fallback;
}

function trimScrollback(text, maxBytes) {
  if (!text) return '';
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (byteLen <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8');
  let start = buf.length - maxBytes;
  // Advance past UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte char
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
    start++;
  }
  return buf.subarray(start).toString('utf8');
}

export class PtyManager {
  constructor({
    maxScrollbackBytes = MAX_SCROLLBACK_BYTES,
    sessionStore = null,
    sandboxManager = null,
    persistDebounceMs = 1500,
    persistMaxWaitMs = 3000,
  } = {}) {
    this.sessions = new Map();
    this.maxScrollbackBytes = maxScrollbackBytes;
    this.sessionStore = sessionStore;
    this.sandboxManager = sandboxManager;
    this.persistDebounceMs = persistDebounceMs;
    this.persistMaxWaitMs = persistMaxWaitMs;

    this._persistTimers = new Map();
    this._persistFirstDirty = new Map();
    this._pendingWrites = new Set();
    this._shuttingDown = false;
  }

  get engine() {
    return 'node-pty';
  }

  _hasConnectedStore() {
    return Boolean(this.sessionStore && this.sessionStore.connected);
  }

  _getOwnedRecord(id, ownerId = null) {
    const record = this.sessions.get(id);
    if (!record) return null;
    if (ownerId && record.ownerId !== ownerId) return null;
    return record;
  }

  _refreshLiveCwd(record) {
    if (record.status === 'running' && !record.tmuxSession && !record.sandboxUser && record.pid) {
      record.cwd = readLiveCwd(record.pid, record.cwd);
    }
    return record.cwd;
  }

  _serialize(record) {
    this._refreshLiveCwd(record);
    return {
      id: record.id,
      ownerId: record.ownerId,
      sandboxUser: record.sandboxUser ?? null,
      name: record.name,
      shell: record.shell,
      cwd: record.cwd,
      pid: record.pid,
      cols: record.cols,
      rows: record.rows,
      createdAt: record.createdAt,
      lastActivityAt: record.lastActivityAt,
      status: record.status,
      exitCode: record.exitCode,
      attachedClients: record.clients.size,
      tmuxSession: record.tmuxSession,
      order: record.order,
    };
  }

  _toStoreDoc(record) {
    this._refreshLiveCwd(record);
    return {
      id: record.id,
      ownerId: record.ownerId || 'admin',
      sandboxUser: record.sandboxUser ?? null,
      name: record.name,
      shell: record.shell,
      cwd: record.cwd,
      pid: record.pid,
      cols: record.cols,
      rows: record.rows,
      createdAt: record.createdAt,
      lastActivityAt: record.lastActivityAt,
      status: record.status,
      exitCode: record.exitCode,
      signal: record.signal,
      tmuxSession: record.tmuxSession,
      scrollback: record.scrollback,
      order: record.order,
    };
  }

  _enqueueWrite(fn) {
    if (!this._hasConnectedStore()) return Promise.resolve();
    const p = Promise.resolve()
      .then(fn)
      .catch((err) => {
        console.error('[ptyManager] Session persistence write error:', err?.message || err);
      })
      .finally(() => {
        this._pendingWrites.delete(p);
      });
    this._pendingWrites.add(p);
    return p;
  }

  _cancelPersistTimer(id) {
    const timer = this._persistTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this._persistTimers.delete(id);
    }
    this._persistFirstDirty.delete(id);
  }

  _persistNow(record) {
    if (!record) return Promise.resolve();
    this._cancelPersistTimer(record.id);
    if (!this._hasConnectedStore()) return Promise.resolve();
    const doc = this._toStoreDoc(record);
    return this._enqueueWrite(() => this.sessionStore.saveSession(doc));
  }

  _schedulePersist(id) {
    if (!this._hasConnectedStore() || this._shuttingDown) return;

    const now = Date.now();
    if (!this._persistFirstDirty.has(id)) {
      this._persistFirstDirty.set(id, now);
    }
    const elapsed = now - this._persistFirstDirty.get(id);

    const existing = this._persistTimers.get(id);
    if (existing) {
      clearTimeout(existing);
      this._persistTimers.delete(id);
    }

    const delay =
      elapsed >= this.persistMaxWaitMs
        ? 0
        : Math.min(this.persistDebounceMs, Math.max(0, this.persistMaxWaitMs - elapsed));

    const timer = setTimeout(() => {
      this._persistTimers.delete(id);
      this._persistFirstDirty.delete(id);
      const record = this.sessions.get(id);
      if (record && !this._shuttingDown) {
        this._persistNow(record);
      }
    }, delay);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this._persistTimers.set(id, timer);
  }

  _nextOrder(ownerId = null) {
    let maxOrder = -1;
    for (const record of this.sessions.values()) {
      if (ownerId && record.ownerId !== ownerId) continue;
      if (typeof record.order === 'number' && record.order > maxOrder) {
        maxOrder = record.order;
      }
    }
    return maxOrder + 1;
  }

  _appendScrollback(record, chunk) {
    if (!chunk) return;
    record.scrollback = trimScrollback(record.scrollback + chunk, this.maxScrollbackBytes);
  }

  _broadcast(record, payload) {
    const serialized = JSON.stringify(payload);
    for (const ws of record.clients) {
      if (ws.readyState === 1) {
        try {
          ws.send(serialized);
        } catch {
          // ignore broken socket, close handler cleans up
        }
      }
    }
  }

  _spawnPtyProcess({
    shell,
    tmuxSession,
    cwd,
    cols,
    rows,
    allowShellFallback = false,
    execSpec = null,
  }) {
    let resolvedTmux = null;
    let file;
    let args = [];
    let shellLabel;

    if (execSpec && typeof execSpec.file === 'string') {
      file = execSpec.file;
      args = Array.isArray(execSpec.args) ? execSpec.args : [];
      shellLabel = execSpec.shellLabel || 'sandbox:bash';
    } else if (
      tmuxSession !== undefined &&
      tmuxSession !== null &&
      String(tmuxSession).trim() !== ''
    ) {
      const candidate = String(tmuxSession).trim();
      if (candidate.length > 64 || !TMUX_NAME_RE.test(candidate)) {
        throw Object.assign(
          new Error('Invalid tmuxSession name (allowed: letters, digits, ., _, -)'),
          { statusCode: 400 }
        );
      }
      resolvedTmux = candidate;
      file = fs.existsSync('/usr/bin/tmux') ? '/usr/bin/tmux' : 'tmux';
      args = ['new-session', '-A', '-s', resolvedTmux];
      shellLabel = `tmux:${resolvedTmux}`;
    } else {
      file = resolveShell(shell, { allowFallback: allowShellFallback });
      shellLabel = file;
    }

    const env = { ...process.env };
    delete env.TMUX;
    delete env.TMUX_PANE;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    if (!env.LANG) env.LANG = 'en_US.UTF-8';

    let ptyProcess;
    try {
      ptyProcess = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env,
      });
    } catch (err) {
      throw Object.assign(new Error(`Failed to spawn terminal: ${err.message}`), {
        statusCode: 500,
      });
    }

    return { ptyProcess, shellLabel, tmuxSession: resolvedTmux };
  }

  _wirePtyListeners(record, ptyProcess) {
    ptyProcess.onData((data) => {
      record.lastActivityAt = new Date().toISOString();
      this._appendScrollback(record, data);
      this._broadcast(record, { type: 'output', data });
      this._schedulePersist(record.id);
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      if (this._shuttingDown || record._detachedForShutdown) {
        return;
      }
      record.status = 'exited';
      record.exitCode = typeof exitCode === 'number' ? exitCode : null;
      record.signal = signal ?? null;
      record.lastActivityAt = new Date().toISOString();
      this._persistNow(record);
      this._broadcast(record, {
        type: 'exit',
        exitCode: record.exitCode,
        ...(signal ? { signal } : {}),
      });
    });
  }

  async restoreSessions() {
    if (!this._hasConnectedStore()) {
      return { restoredCount: 0, runningCount: 0, exitedCount: 0 };
    }

    let docs = [];
    try {
      docs = await this.sessionStore.loadAll();
    } catch (err) {
      console.error('[ptyManager] Failed to load persisted sessions:', err?.message || err);
      return { restoredCount: 0, runningCount: 0, exitedCount: 0 };
    }

    let runningCount = 0;
    let exitedCount = 0;

    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      if (!doc?.id || this.sessions.has(doc.id)) continue;

      const ownerId = typeof doc.ownerId === 'string' && doc.ownerId ? doc.ownerId : 'admin';
      const sandboxUser =
        typeof doc.sandboxUser === 'string' && doc.sandboxUser ? doc.sandboxUser : null;
      const cols = clamp(doc.cols, MIN_COLS, MAX_COLS, 100);
      const rows = clamp(doc.rows, MIN_ROWS, MAX_ROWS, 30);
      const cwd = sandboxUser && this.sandboxManager
        ? this.sandboxManager.ensureUserWorkspaceDir(sandboxUser)
        : resolveCwd(doc.cwd);
      const scrollback = trimScrollback(
        typeof doc.scrollback === 'string' ? doc.scrollback : '',
        this.maxScrollbackBytes
      );
      const createdAt = doc.createdAt || new Date().toISOString();
      const lastActivityAt = doc.lastActivityAt || createdAt;
      const order = typeof doc.order === 'number' ? doc.order : i;
      const name =
        typeof doc.name === 'string' && doc.name.trim()
          ? doc.name.trim()
          : this.nextAvailableConsoleName(ownerId);

      if (doc.status === 'running') {
        try {
          let spawnOpts;
          if (sandboxUser) {
            // Fail closed: NEVER spawn a member sandbox session on the host shell!
            if (!this.sandboxManager) {
              throw new Error('Sandbox manager unavailable');
            }
            await this.sandboxManager.ensureUserContainer(sandboxUser);
            const execSpec = this.sandboxManager.buildPtyExecSpec(sandboxUser, {
              cwd: doc.cwd || '/workspace',
              cols,
              rows,
            });
            spawnOpts = { execSpec, cwd, cols, rows };
          } else {
            spawnOpts = {
              shell: doc.shell,
              tmuxSession: doc.tmuxSession,
              cwd,
              cols,
              rows,
              allowShellFallback: true,
            };
          }

          const { ptyProcess, shellLabel, tmuxSession } = this._spawnPtyProcess(spawnOpts);

          const record = {
            id: doc.id,
            ownerId,
            sandboxUser,
            name,
            shell: shellLabel,
            cwd,
            pid: ptyProcess.pid,
            cols,
            rows,
            createdAt,
            lastActivityAt,
            status: 'running',
            exitCode: null,
            signal: null,
            tmuxSession,
            order,
            pty: ptyProcess,
            scrollback,
            clients: new Set(),
            _detachedForShutdown: false,
          };

          this._wirePtyListeners(record, ptyProcess);
          this.sessions.set(record.id, record);
          this._persistNow(record);
          runningCount += 1;
          continue;
        } catch (err) {
          console.error(
            `[ptyManager] Failed to respawn persisted session "${name}" (${doc.id}):`,
            err?.message || err
          );
          // Fall through and restore as exited so scrollback history is still preserved
        }
      }

      const exitedRecord = {
        id: doc.id,
        ownerId,
        sandboxUser,
        name,
        shell:
          typeof doc.shell === 'string' && doc.shell
            ? doc.shell
            : sandboxUser
              ? 'sandbox:bash'
              : resolveDefaultShell(),
        cwd,
        pid: typeof doc.pid === 'number' ? doc.pid : null,
        cols,
        rows,
        createdAt,
        lastActivityAt,
        status: 'exited',
        exitCode: typeof doc.exitCode === 'number' ? doc.exitCode : null,
        signal: doc.signal ?? null,
        tmuxSession: sandboxUser ? null : (doc.tmuxSession ?? null),
        order,
        pty: null,
        scrollback,
        clients: new Set(),
        _detachedForShutdown: false,
      };
      this.sessions.set(exitedRecord.id, exitedRecord);
      exitedCount += 1;
    }

    await this.flush();
    return {
      restoredCount: runningCount + exitedCount,
      runningCount,
      exitedCount,
    };
  }

  listSessions(ownerId = null) {
    return Array.from(this.sessions.values())
      .filter((r) => !ownerId || r.ownerId === ownerId)
      .sort((a, b) => {
        const orderDiff = (a.order ?? 0) - (b.order ?? 0);
        if (orderDiff !== 0) return orderDiff;
        return String(a.createdAt).localeCompare(String(b.createdAt));
      })
      .map((r) => this._serialize(r));
  }

  countUserSessions(ownerId) {
    let count = 0;
    for (const r of this.sessions.values()) {
      if (r.ownerId === ownerId) count += 1;
    }
    return count;
  }

  getSession(id, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    return record ? this._serialize(record) : null;
  }

  nextAvailableConsoleName(ownerId = null) {
    const usedNames = new Set();
    for (const record of this.sessions.values()) {
      if (ownerId && record.ownerId !== ownerId) continue;
      if (typeof record.name === 'string') {
        usedNames.add(record.name.trim().toLowerCase());
      }
    }
    let n = 1;
    while (usedNames.has(`console ${n}`)) {
      n += 1;
    }
    return `Console ${n}`;
  }

  createSession(options = {}) {
    const ownerId =
      typeof options.ownerId === 'string' && options.ownerId ? options.ownerId : 'admin';
    const sandboxUser =
      typeof options.sandboxUser === 'string' && options.sandboxUser ? options.sandboxUser : null;
    const cols = clamp(options.cols, MIN_COLS, MAX_COLS, 100);
    const rows = clamp(options.rows, MIN_ROWS, MAX_ROWS, 30);
    const cwd = resolveCwd(options.cwd);

    const { ptyProcess, shellLabel, tmuxSession } = this._spawnPtyProcess({
      shell: options.shell,
      tmuxSession: options.tmuxSession,
      cwd,
      cols,
      rows,
      execSpec: options.execSpec || null,
    });

    const id = crypto.randomBytes(6).toString('hex');
    const customName = typeof options.name === 'string' ? options.name.trim() : '';
    const name =
      customName || (tmuxSession ? `tmux: ${tmuxSession}` : this.nextAvailableConsoleName(ownerId));

    const now = new Date().toISOString();
    const record = {
      id,
      ownerId,
      sandboxUser,
      name,
      shell: shellLabel,
      cwd,
      pid: ptyProcess.pid,
      cols,
      rows,
      createdAt: now,
      lastActivityAt: now,
      status: 'running',
      exitCode: null,
      signal: null,
      tmuxSession,
      order: this._nextOrder(ownerId),
      pty: ptyProcess,
      scrollback: '',
      clients: new Set(),
      _detachedForShutdown: false,
    };

    this._wirePtyListeners(record, ptyProcess);
    this.sessions.set(id, record);
    this._persistNow(record);
    return this._serialize(record);
  }

  renameSession(id, name, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record) return null;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed || trimmed.length > 100) {
      throw Object.assign(new Error('Session name must be between 1 and 100 characters'), {
        statusCode: 400,
      });
    }
    record.name = trimmed;
    record.lastActivityAt = new Date().toISOString();
    this._enqueueWrite(() =>
      this.sessionStore.updateFields(id, {
        name: record.name,
        lastActivityAt: record.lastActivityAt,
      })
    );
    return this._serialize(record);
  }

  reorderSessions(orderedIds, ownerId = null) {
    if (!Array.isArray(orderedIds)) {
      throw Object.assign(new Error('ids must be an array of session IDs'), { statusCode: 400 });
    }

    const currentSorted = this.listSessions(ownerId).map((s) => s.id);
    const ownedSet = new Set(currentSorted);
    const fullOrder = [];
    const seen = new Set();

    for (const rawId of orderedIds) {
      if (typeof rawId === 'string' && ownedSet.has(rawId) && !seen.has(rawId)) {
        fullOrder.push(rawId);
        seen.add(rawId);
      }
    }
    for (const id of currentSorted) {
      if (!seen.has(id)) {
        fullOrder.push(id);
        seen.add(id);
      }
    }

    fullOrder.forEach((id, idx) => {
      const record = this.sessions.get(id);
      if (record) {
        record.order = idx;
      }
    });

    this._enqueueWrite(() => this.sessionStore.updateOrder(fullOrder));
    return this.listSessions(ownerId);
  }

  deleteSession(id, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record) return false;

    this._cancelPersistTimer(id);
    record._detachedForShutdown = true;

    for (const ws of record.clients) {
      try {
        ws.close(1000, 'Session deleted');
      } catch {
        // ignore
      }
    }
    record.clients.clear();

    if (record.status === 'running' && record.pty) {
      try {
        record.pty.kill('SIGHUP');
      } catch {
        try {
          record.pty.kill();
        } catch {
          // already exited
        }
      }
    }

    this.sessions.delete(id);
    this._enqueueWrite(() => this.sessionStore.deleteSession(id));
    return true;
  }

  terminateUserSessions(ownerId) {
    if (!ownerId) return 0;
    const targetIds = [];
    for (const [id, record] of this.sessions.entries()) {
      if (record.ownerId === ownerId) {
        targetIds.push(id);
      }
    }
    for (const id of targetIds) {
      const record = this.sessions.get(id);
      if (!record) continue;
      this._cancelPersistTimer(id);
      record._detachedForShutdown = true;
      for (const ws of record.clients) {
        try {
          ws.close(4403, 'Session terminated');
        } catch {
          // ignore
        }
      }
      record.clients.clear();
      if (record.status === 'running' && record.pty) {
        try {
          record.pty.kill('SIGHUP');
        } catch {
          try {
            record.pty.kill();
          } catch {
            // already exited
          }
        }
      }
      this.sessions.delete(id);
    }
    this._enqueueWrite(() => this.sessionStore.deleteByOwner(ownerId));
    return targetIds.length;
  }

  attachClient(id, ws, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record) return null;
    record.clients.add(ws);
    return {
      session: this._serialize(record),
      history: record.scrollback,
    };
  }

  detachClient(id, ws) {
    const record = this.sessions.get(id);
    if (!record) return;
    record.clients.delete(ws);
  }

  writeInput(id, data, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record || record.status !== 'running' || !record.pty) return false;
    if (typeof data !== 'string' || data.length === 0) return true;
    record.lastActivityAt = new Date().toISOString();
    record.pty.write(data);
    return true;
  }

  resize(id, cols, rows, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record || record.status !== 'running' || !record.pty) return false;
    const nextCols = clamp(cols, MIN_COLS, MAX_COLS, record.cols);
    const nextRows = clamp(rows, MIN_ROWS, MAX_ROWS, record.rows);
    if (nextCols === record.cols && nextRows === record.rows) {
      return true;
    }
    try {
      record.pty.resize(nextCols, nextRows);
      record.cols = nextCols;
      record.rows = nextRows;
      record.lastActivityAt = new Date().toISOString();
      this._broadcast(record, { type: 'resized', cols: nextCols, rows: nextRows });
      this._schedulePersist(id);
      return true;
    } catch {
      return false;
    }
  }

  clearScrollback(id, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record) return false;
    record.scrollback = '';
    this._cancelPersistTimer(id);
    this._enqueueWrite(() =>
      this.sessionStore.updateFields(id, {
        scrollback: '',
        lastActivityAt: record.lastActivityAt,
      })
    );
    return true;
  }

  getTranscript(id, ownerId = null) {
    const record = this._getOwnedRecord(id, ownerId);
    if (!record) return null;
    return {
      name: record.name,
      text: stripAnsi(record.scrollback),
    };
  }

  async flush() {
    const dirtyIds = Array.from(this._persistTimers.keys());
    for (const id of dirtyIds) {
      const record = this.sessions.get(id);
      if (record) {
        this._persistNow(record);
      } else {
        this._cancelPersistTimer(id);
      }
    }
    while (this._pendingWrites.size > 0) {
      const batch = Array.from(this._pendingWrites);
      await Promise.allSettled(batch);
    }
  }

  async shutdown() {
    this._shuttingDown = true;

    for (const id of Array.from(this._persistTimers.keys())) {
      this._cancelPersistTimer(id);
    }

    // Flush final live cwd + scrollback for all sessions BEFORE killing PTYs
    if (this._hasConnectedStore()) {
      for (const record of this.sessions.values()) {
        this._persistNow(record);
      }
      await this.flush();
    }

    for (const record of this.sessions.values()) {
      record._detachedForShutdown = true;
      for (const ws of record.clients) {
        try {
          ws.close(1001, 'Server shutting down');
        } catch {
          // ignore
        }
      }
      record.clients.clear();
      if (record.status === 'running' && record.pty) {
        try {
          record.pty.kill('SIGHUP');
        } catch {
          try {
            record.pty.kill();
          } catch {
            // already exited
          }
        }
      }
    }

    this.sessions.clear();
  }

  destroyAll() {
    for (const id of Array.from(this.sessions.keys())) {
      this.deleteSession(id);
    }
  }
}
