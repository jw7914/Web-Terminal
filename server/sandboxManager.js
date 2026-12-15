import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const DEFAULT_STATUS_CACHE_TTL_MS = 10_000;
const DOCKER_INFO_TIMEOUT_MS = 5_000;
const DOCKER_OP_TIMEOUT_MS = 30_000;
const DOCKER_RUN_TIMEOUT_MS = 60_000;
const DOCKER_MAX_BUFFER = 4 * 1024 * 1024;

const DOCKER_UNAVAILABLE_MESSAGE =
  'Docker sandbox is unavailable on this host. Ask an admin to grant Docker access and restart the service.';

function createHttpError(statusCode, message, extras = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extras);
  return err;
}

function getDefaultHostUsername() {
  try {
    return os.userInfo().username || process.env.USER || '$USER';
  } catch {
    return process.env.USER || '$USER';
  }
}

function extractErrorText(err) {
  const parts = [err?.stderr, err?.stdout, err?.message]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean);
  return parts[0] || 'Unknown Docker error';
}

function isMissingContainerError(err) {
  const text = extractErrorText(err);
  return /no such (?:container|object)/i.test(text);
}

function isAlreadyInUseError(err) {
  const text = extractErrorText(err);
  return /already in use by container/i.test(text);
}

function isDockerUnavailableError(err) {
  if (err?.code === 'ENOENT' || err?.code === 'EACCES') return true;
  const text = extractErrorText(err);
  return (
    /permission denied/i.test(text) ||
    /cannot connect to the docker daemon/i.test(text) ||
    /is the docker daemon running/i.test(text) ||
    /error during connect/i.test(text) ||
    /dial unix/i.test(text)
  );
}

const DISABLED_TOGGLE_VALUES = new Set(['false', 'none', 'off', 'disabled']);

function expandUserPath(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/')) {
    return path.resolve(os.homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
}

function tryResolveRegularFile(candidatePath, { requireExecutable = false } = {}) {
  if (typeof candidatePath !== 'string') return null;
  const trimmed = candidatePath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  try {
    const expanded = expandUserPath(trimmed);
    const realPath = fs.realpathSync(expanded);
    const st = fs.statSync(realPath);
    if (!st.isFile()) return null;
    fs.accessSync(realPath, requireExecutable ? fs.constants.X_OK : fs.constants.R_OK);
    return realPath;
  } catch {
    return null;
  }
}

export function resolveAgyBinary(configuredPath) {
  if (configuredPath === false) {
    return null;
  }

  if (typeof configuredPath === 'string') {
    const trimmed = configuredPath.trim();
    if (trimmed) {
      if (DISABLED_TOGGLE_VALUES.has(trimmed.toLowerCase())) {
        return null;
      }
      return tryResolveRegularFile(trimmed, { requireExecutable: true });
    }
  }

  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
  ];
  for (const candidate of candidates) {
    const resolved = tryResolveRegularFile(candidate, { requireExecutable: true });
    if (resolved) return resolved;
  }
  return null;
}

export function resolveCaCertFile(configuredPath) {
  if (configuredPath === false) {
    return null;
  }

  if (typeof configuredPath === 'string') {
    const trimmed = configuredPath.trim();
    if (trimmed) {
      if (DISABLED_TOGGLE_VALUES.has(trimmed.toLowerCase())) {
        return null;
      }
      return tryResolveRegularFile(trimmed);
    }
  }

  const candidates = [
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/pki/tls/certs/ca-bundle.crt',
  ];
  for (const candidate of candidates) {
    const resolved = tryResolveRegularFile(candidate);
    if (resolved) return resolved;
  }
  return null;
}

export function validateSandboxUsername(username) {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    throw createHttpError(
      400,
      'Invalid sandbox username: must be 2-32 lowercase alphanumeric, underscore, or hyphen characters starting with a letter or digit'
    );
  }
  return username;
}

export class SandboxManager {
  constructor({
    workspacesDir = path.resolve(process.cwd(), 'data', 'workspaces'),
    image = process.env.SANDBOX_IMAGE || 'ubuntu:24.04',
    memory = process.env.SANDBOX_MEMORY || '2g',
    cpus = process.env.SANDBOX_CPUS || '1',
    pidsLimit = process.env.SANDBOX_PIDS_LIMIT || '256',
    dockerBin = process.env.DOCKER_BIN || 'docker',
    agyBin,
    caCertFile,
    runner = null,
  } = {}) {
    this.workspacesDir = path.resolve(String(workspacesDir));
    this.image = String(image || 'ubuntu:24.04').trim();
    this.memory = String(memory || '2g').trim();
    this.cpus = String(cpus || '1').trim();
    this.pidsLimit = String(pidsLimit || '256').trim();
    this.dockerBin = String(dockerBin || 'docker').trim();
    this.agyBinPath = resolveAgyBinary(agyBin ?? process.env.SANDBOX_AGY_BIN);
    this.caCertFile = resolveCaCertFile(caCertFile ?? process.env.SANDBOX_CA_CERT_FILE);
    this.runner = typeof runner === 'function' ? runner : null;

    this._dockerStatusCache = null;
    this._dockerStatusCachedAt = 0;
    this._statusCacheTtlMs = DEFAULT_STATUS_CACHE_TTL_MS;
    this._setupHint = `sudo usermod -aG docker ${getDefaultHostUsername()} && systemctl --user restart terminal-gui.service`;
  }

  async _execDocker(args, { timeout = DOCKER_OP_TIMEOUT_MS } = {}) {
    const execOptions = {
      encoding: 'utf8',
      timeout,
      maxBuffer: DOCKER_MAX_BUFFER,
      env: process.env,
    };

    if (this.runner) {
      const res = await this.runner(this.dockerBin, args, execOptions);
      if (typeof res === 'string') {
        return { stdout: res, stderr: '' };
      }
      return {
        stdout: typeof res?.stdout === 'string' ? res.stdout : '',
        stderr: typeof res?.stderr === 'string' ? res.stderr : '',
      };
    }

    const { stdout, stderr } = await execFile(this.dockerBin, args, execOptions);
    return {
      stdout: typeof stdout === 'string' ? stdout : '',
      stderr: typeof stderr === 'string' ? stderr : '',
    };
  }

  getContainerName(username) {
    const valid = validateSandboxUsername(username);
    return `wt-sandbox-${valid}`;
  }

  getUserWorkspaceDir(username) {
    const valid = validateSandboxUsername(username);
    const root = path.resolve(this.workspacesDir);
    const resolved = path.resolve(root, valid);
    const rel = path.relative(root, resolved);
    if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw createHttpError(400, 'Invalid sandbox workspace directory');
    }
    return resolved;
  }

  ensureUserWorkspaceDir(username) {
    const dir = this.getUserWorkspaceDir(username);
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    return dir;
  }

  async getDockerStatus({ refresh = false } = {}) {
    const now = Date.now();
    if (
      !refresh &&
      this._dockerStatusCache &&
      now - this._dockerStatusCachedAt < this._statusCacheTtlMs
    ) {
      return { ...this._dockerStatusCache };
    }

    let status;
    try {
      const { stdout } = await this._execDocker(['info', '--format', '{{.ServerVersion}}'], {
        timeout: DOCKER_INFO_TIMEOUT_MS,
      });
      const version = stdout.trim() || null;
      status = {
        available: true,
        version,
        image: this.image,
        agyShared: Boolean(this.agyBinPath),
        error: null,
        setupHint: this._setupHint,
      };
    } catch (err) {
      status = {
        available: false,
        version: null,
        image: this.image,
        agyShared: Boolean(this.agyBinPath),
        error: extractErrorText(err),
        setupHint: this._setupHint,
      };
    }

    this._dockerStatusCache = status;
    this._dockerStatusCachedAt = now;
    return { ...status };
  }

  async _inspectRawContainerState(containerName) {
    try {
      const { stdout } = await this._execDocker(
        ['inspect', '--format', '{{.State.Status}}', containerName],
        { timeout: DOCKER_INFO_TIMEOUT_MS }
      );
      return stdout.trim().toLowerCase() || 'exited';
    } catch (err) {
      if (isMissingContainerError(err)) {
        return 'missing';
      }
      if (isDockerUnavailableError(err)) {
        return 'unavailable';
      }
      const docker = await this.getDockerStatus({ refresh: true });
      if (!docker.available) {
        return 'unavailable';
      }
      return 'missing';
    }
  }

  async getContainerStatus(username) {
    const containerName = this.getContainerName(username);
    const rawState = await this._inspectRawContainerState(containerName);
    if (rawState === 'running') return 'running';
    if (rawState === 'missing') return 'missing';
    if (rawState === 'unavailable') return 'unavailable';
    return 'exited';
  }

  async ensureUserContainer(username) {
    const valid = validateSandboxUsername(username);
    const containerName = this.getContainerName(valid);

    const docker = await this.getDockerStatus({ refresh: true });
    if (!docker.available) {
      throw createHttpError(503, DOCKER_UNAVAILABLE_MESSAGE, {
        dockerError: docker.error,
        setupHint: docker.setupHint,
      });
    }

    const workspaceDir = this.ensureUserWorkspaceDir(valid);
    const rawState = await this._inspectRawContainerState(containerName);

    if (rawState === 'unavailable') {
      throw createHttpError(503, DOCKER_UNAVAILABLE_MESSAGE, {
        setupHint: docker.setupHint,
      });
    }

    if (rawState === 'running') {
      return { containerName, workspaceDir, status: 'running' };
    }

    if (rawState === 'paused') {
      try {
        await this._execDocker(['unpause', containerName]);
        return { containerName, workspaceDir, status: 'running' };
      } catch (err) {
        throw createHttpError(503, `Failed to unpause sandbox container: ${extractErrorText(err)}`);
      }
    }

    if (rawState !== 'missing') {
      // 'exited', 'created', 'dead', etc.
      try {
        await this._execDocker(['start', containerName]);
        return { containerName, workspaceDir, status: 'running' };
      } catch (err) {
        throw createHttpError(503, `Failed to start sandbox container: ${extractErrorText(err)}`);
      }
    }

    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;

    const runArgs = [
      'run',
      '-d',
      '--name',
      containerName,
      '--hostname',
      `${valid}-sandbox`,
      '--label',
      'web-terminal.sandbox=true',
      '--label',
      `web-terminal.user=${valid}`,
      '--cap-drop=ALL',
      '--security-opt',
      'no-new-privileges:true',
      '--memory',
      this.memory,
      '--cpus',
      this.cpus,
      '--pids-limit',
      this.pidsLimit,
      '--user',
      `${uid}:${gid}`,
      '-e',
      'HOME=/workspace',
      '-v',
      `${workspaceDir}:/workspace:rw`,
    ];

    if (this.agyBinPath) {
      // Mount ONLY the standalone agy binary read-only; never mount host ~/.gemini or ~/.config
      runArgs.push('-v', `${this.agyBinPath}:/usr/local/bin/agy:ro`);
    }

    if (this.caCertFile) {
      // Mount public system root CA bundle read-only so TLS (agy, curl, git, node) works even on minimal base images
      runArgs.push(
        '-v',
        `${this.caCertFile}:/etc/ssl/certs/ca-certificates.crt:ro`,
        '-e',
        'SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'
      );
    }

    runArgs.push(
      '-w',
      '/workspace',
      '--restart',
      'unless-stopped',
      this.image,
      'sleep',
      'infinity'
    );

    try {
      await this._execDocker(runArgs, { timeout: DOCKER_RUN_TIMEOUT_MS });
      return { containerName, workspaceDir, status: 'running' };
    } catch (err) {
      if (isAlreadyInUseError(err)) {
        // Concurrent creation race: start the existing container
        try {
          await this._execDocker(['start', containerName]);
          return { containerName, workspaceDir, status: 'running' };
        } catch (startErr) {
          throw createHttpError(
            503,
            `Failed to start sandbox container: ${extractErrorText(startErr)}`
          );
        }
      }
      throw createHttpError(503, `Failed to create sandbox container: ${extractErrorText(err)}`);
    }
  }

  _mapCwdToContainer(workspaceDir, cwd) {
    if (typeof cwd !== 'string') return '/workspace';
    const trimmed = cwd.trim();
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
      return '/workspace';
    }

    // Container-space path (/workspace or /workspace/...)
    if (trimmed === '/workspace' || trimmed.startsWith('/workspace/')) {
      const normalized = path.posix.normalize(trimmed);
      if (normalized === '/workspace' || normalized.startsWith('/workspace/')) {
        return normalized.length > 1 && normalized.endsWith('/')
          ? normalized.slice(0, -1)
          : normalized;
      }
      return '/workspace';
    }

    // Host-space path inside workspaceDir
    if (path.isAbsolute(trimmed)) {
      const resolvedRoot = path.resolve(workspaceDir);
      const resolvedCwd = path.resolve(trimmed);
      const rel = path.relative(resolvedRoot, resolvedCwd);
      if (rel === '') {
        return '/workspace';
      }
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        const posixRel = rel.split(path.sep).join('/');
        const mapped = path.posix.normalize(`/workspace/${posixRel}`);
        if (mapped === '/workspace' || mapped.startsWith('/workspace/')) {
          return mapped;
        }
      }
      return '/workspace';
    }

    // Relative path interpreted inside /workspace
    const normalizedRel = path.posix.resolve('/workspace', trimmed.replace(/\\/g, '/'));
    if (normalizedRel === '/workspace' || normalizedRel.startsWith('/workspace/')) {
      return normalizedRel;
    }
    return '/workspace';
  }

  buildPtyExecSpec(username, { cwd = '/workspace', cols = 100, rows = 30 } = {}) {
    const valid = validateSandboxUsername(username);
    const containerName = this.getContainerName(valid);
    const workspaceDir = this.getUserWorkspaceDir(valid);
    const containerCwd = this._mapCwdToContainer(workspaceDir, cwd);

    // Keep cols/rows accepted as part of the spec signature without mutating docker exec flags
    void cols;
    void rows;

    return {
      file: this.dockerBin,
      args: [
        'exec',
        '-it',
        '-e',
        'TERM=xterm-256color',
        '-e',
        'COLORTERM=truecolor',
        '-e',
        'HOME=/workspace',
        '-w',
        containerCwd,
        containerName,
        '/bin/bash',
        '-l',
      ],
      shellLabel: 'sandbox:bash',
      containerName,
      containerCwd,
    };
  }

  async stopUserContainer(username) {
    const containerName = this.getContainerName(username);
    try {
      await this._execDocker(['stop', '-t', '3', containerName]);
      return { ok: true, containerName, status: 'exited' };
    } catch (err) {
      if (isMissingContainerError(err)) {
        return { ok: true, containerName, status: 'missing' };
      }
      throw createHttpError(503, `Failed to stop sandbox container: ${extractErrorText(err)}`);
    }
  }

  async restartUserContainer(username) {
    const valid = validateSandboxUsername(username);

    const docker = await this.getDockerStatus({ refresh: true });
    if (!docker.available) {
      throw createHttpError(503, DOCKER_UNAVAILABLE_MESSAGE, {
        dockerError: docker.error,
        setupHint: docker.setupHint,
      });
    }

    // Recreate container cleanly so updated mounts/image take effect while preserving host /workspace
    await this.removeUserContainer(valid);
    const ensured = await this.ensureUserContainer(valid);
    return {
      ok: true,
      ...ensured,
    };
  }

  async removeUserContainer(username) {
    const containerName = this.getContainerName(username);
    try {
      await this._execDocker(['rm', '-f', containerName]);
      return { ok: true, containerName, status: 'missing' };
    } catch (err) {
      if (isMissingContainerError(err)) {
        return { ok: true, containerName, status: 'missing' };
      }
      throw createHttpError(503, `Failed to remove sandbox container: ${extractErrorText(err)}`);
    }
  }

  async listRunningManagedContainers() {
    try {
      const { stdout } = await this._execDocker(
        [
          'ps',
          '--filter',
          'label=web-terminal.sandbox=true',
          '--format',
          '{{.Names}}\t{{.Label "web-terminal.user"}}',
        ],
        { timeout: DOCKER_INFO_TIMEOUT_MS }
      );
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [containerName, rawUser = ''] = line.split('\t');
          const username =
            rawUser.trim() ||
            (containerName.startsWith('wt-sandbox-')
              ? containerName.slice('wt-sandbox-'.length)
              : '');
          return { containerName: containerName.trim(), username };
        })
        .filter((entry) => Boolean(entry.containerName));
    } catch {
      return [];
    }
  }

  async stopAllManagedContainers() {
    const running = await this.listRunningManagedContainers();
    const stopped = [];
    for (const { containerName } of running) {
      try {
        await this._execDocker(['stop', '-t', '3', containerName]);
        stopped.push(containerName);
      } catch (err) {
        if (!isMissingContainerError(err)) {
          // Best-effort: continue stopping remaining containers
        }
      }
    }
    return { stopped };
  }

  async reconcileRunningContainers(activeMemberUsernames) {
    const activeSet =
      activeMemberUsernames instanceof Set
        ? activeMemberUsernames
        : new Set(Array.isArray(activeMemberUsernames) ? activeMemberUsernames : []);
    const running = await this.listRunningManagedContainers();
    const stopped = [];
    for (const { containerName, username } of running) {
      if (!username || !activeSet.has(username)) {
        try {
          await this._execDocker(['stop', '-t', '3', containerName]);
          stopped.push(containerName);
        } catch (err) {
          if (!isMissingContainerError(err)) {
            // Best-effort: continue reconciling remaining containers
          }
        }
      }
    }
    return { stopped };
  }
}
