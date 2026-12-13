import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pty from 'node-pty';

const MAX_SCROLLBACK_BYTES = 128 * 1024;
const TMUX_NAME_RE = /^[a-zA-Z0-9._-]+$/;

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

function resolveShell(requestedShell) {
  if (!requestedShell || typeof requestedShell !== 'string') {
    return resolveDefaultShell();
  }
  const trimmed = requestedShell.trim();
  if (!trimmed) return resolveDefaultShell();
  // Disallow whitespace/control chars in shell binary path
  if (/[\s\0]/.test(trimmed)) {
    throw Object.assign(new Error('Invalid shell path'), { statusCode: 400 });
  }
  if (!fs.existsSync(trimmed)) {
    throw Object.assign(new Error(`Shell not found: ${trimmed}`), { statusCode: 400 });
  }
  return trimmed;
}

export class PtyManager {
  constructor({ maxScrollbackBytes = MAX_SCROLLBACK_BYTES } = {}) {
    this.sessions = new Map();
    this.maxScrollbackBytes = maxScrollbackBytes;
  }

  get engine() {
    return 'node-pty';
  }

  _serialize(record) {
    return {
      id: record.id,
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
    };
  }

  _appendScrollback(record, chunk) {
    if (!chunk) return;
    record.scrollback += chunk;
    const byteLen = Buffer.byteLength(record.scrollback, 'utf8');
    if (byteLen > this.maxScrollbackBytes) {
      const buf = Buffer.from(record.scrollback, 'utf8');
      let start = buf.length - this.maxScrollbackBytes;
      // Advance past UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte char
      while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
        start++;
      }
      record.scrollback = buf.subarray(start).toString('utf8');
    }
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

  listSessions() {
    return Array.from(this.sessions.values()).map((r) => this._serialize(r));
  }

  getSession(id) {
    const record = this.sessions.get(id);
    return record ? this._serialize(record) : null;
  }

  nextAvailableConsoleName() {
    const usedNames = new Set();
    for (const record of this.sessions.values()) {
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
    const cols = clamp(options.cols, 20, 500, 100);
    const rows = clamp(options.rows, 5, 200, 30);
    const cwd = resolveCwd(options.cwd);

    let tmuxSession = null;
    let file;
    let args = [];
    let shellLabel;

    if (options.tmuxSession !== undefined && options.tmuxSession !== null && String(options.tmuxSession).trim() !== '') {
      const candidate = String(options.tmuxSession).trim();
      if (candidate.length > 64 || !TMUX_NAME_RE.test(candidate)) {
        throw Object.assign(
          new Error('Invalid tmuxSession name (allowed: letters, digits, ., _, -)'),
          { statusCode: 400 }
        );
      }
      tmuxSession = candidate;
      file = fs.existsSync('/usr/bin/tmux') ? '/usr/bin/tmux' : 'tmux';
      args = ['new-session', '-A', '-s', tmuxSession];
      shellLabel = `tmux:${tmuxSession}`;
    } else {
      file = resolveShell(options.shell);
      shellLabel = file;
    }

    const id = crypto.randomBytes(6).toString('hex');
    const customName = typeof options.name === 'string' ? options.name.trim() : '';
    const name =
      customName || (tmuxSession ? `tmux: ${tmuxSession}` : this.nextAvailableConsoleName());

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

    const now = new Date().toISOString();
    const record = {
      id,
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
      pty: ptyProcess,
      scrollback: '',
      clients: new Set(),
    };

    ptyProcess.onData((data) => {
      record.lastActivityAt = new Date().toISOString();
      this._appendScrollback(record, data);
      this._broadcast(record, { type: 'output', data });
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      record.status = 'exited';
      record.exitCode = typeof exitCode === 'number' ? exitCode : null;
      record.signal = signal ?? null;
      record.lastActivityAt = new Date().toISOString();
      this._broadcast(record, {
        type: 'exit',
        exitCode: record.exitCode,
        ...(signal ? { signal } : {}),
      });
    });

    this.sessions.set(id, record);
    return this._serialize(record);
  }

  renameSession(id, name) {
    const record = this.sessions.get(id);
    if (!record) return null;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed || trimmed.length > 100) {
      throw Object.assign(new Error('Session name must be between 1 and 100 characters'), {
        statusCode: 400,
      });
    }
    record.name = trimmed;
    record.lastActivityAt = new Date().toISOString();
    return this._serialize(record);
  }

  deleteSession(id) {
    const record = this.sessions.get(id);
    if (!record) return false;

    for (const ws of record.clients) {
      try {
        ws.close(1000, 'Session deleted');
      } catch {
        // ignore
      }
    }
    record.clients.clear();

    if (record.status === 'running') {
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
    return true;
  }

  attachClient(id, ws) {
    const record = this.sessions.get(id);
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

  writeInput(id, data) {
    const record = this.sessions.get(id);
    if (!record || record.status !== 'running') return false;
    if (typeof data !== 'string' || data.length === 0) return true;
    record.lastActivityAt = new Date().toISOString();
    record.pty.write(data);
    return true;
  }

  resize(id, cols, rows) {
    const record = this.sessions.get(id);
    if (!record || record.status !== 'running') return false;
    const nextCols = clamp(cols, 20, 500, record.cols);
    const nextRows = clamp(rows, 5, 200, record.rows);
    if (nextCols === record.cols && nextRows === record.rows) {
      return true;
    }
    try {
      record.pty.resize(nextCols, nextRows);
      record.cols = nextCols;
      record.rows = nextRows;
      record.lastActivityAt = new Date().toISOString();
      return true;
    } catch {
      return false;
    }
  }

  clearScrollback(id) {
    const record = this.sessions.get(id);
    if (!record) return false;
    record.scrollback = '';
    return true;
  }

  getTranscript(id) {
    const record = this.sessions.get(id);
    if (!record) return null;
    return {
      name: record.name,
      text: stripAnsi(record.scrollback),
    };
  }

  destroyAll() {
    for (const id of Array.from(this.sessions.keys())) {
      this.deleteSession(id);
    }
  }
}
