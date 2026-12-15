import { execFile as execFileCb, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveJailedPath, resolveRepoFile, validateRef } from './filesService.js';

const execFile = promisify(execFileCb);

const EXEC_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 20_000;
const EXEC_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_COMMIT_MSG_CHARS = 10_000;

const EMPTY_CAPABILITIES = Object.freeze({
  canStage: false,
  canDiscard: false,
  canBranch: false,
  canCommit: false,
  canPull: false,
  canPush: false,
});

function createHttpError(statusCode, message, extras = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  Object.assign(err, extras);
  return err;
}

function mapFsError(err, notFoundMessage) {
  if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
    return createHttpError(404, notFoundMessage);
  }
  if (err?.code === 'EACCES' || err?.code === 'EPERM') {
    return createHttpError(403, 'Permission denied');
  }
  return err;
}

function buildExecEnv() {
  const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
  const currentPath = process.env.PATH || '';
  const pathParts = currentPath.split(path.delimiter).filter(Boolean);
  const fullPath = pathParts.includes(cargoBin)
    ? currentPath
    : [cargoBin, ...pathParts].join(path.delimiter);

  return {
    ...process.env,
    PATH: fullPath,
    GIT_TERMINAL_PROMPT: '0',
    PAGER: 'cat',
    LC_ALL: 'C',
  };
}

function combineOutput(stdout, stderr) {
  return [stdout, stderr]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .join('\n');
}

function formatExecError(err, fallbackMessage) {
  if (err?.killed && err?.signal) {
    return createHttpError(504, `${fallbackMessage}: command timed out`);
  }
  const detail = combineOutput(err?.stderr, err?.stdout);
  if (detail) {
    return createHttpError(400, detail);
  }
  return createHttpError(400, err?.message || fallbackMessage);
}

async function runExec(cmd, args, cwd, { timeout = EXEC_TIMEOUT_MS } = {}) {
  const { stdout, stderr } = await execFile(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: EXEC_MAX_BUFFER,
    env: buildExecEnv(),
  });
  return { stdout, stderr };
}

async function runGit(repoRoot, args, opts) {
  return runExec('git', args, repoRoot, opts);
}

async function runJj(repoRoot, args, opts) {
  return runExec('jj', ['--no-pager', '--color=never', ...args], repoRoot, opts);
}

let cachedJjAvailable = null;
async function isJjAvailable() {
  if (cachedJjAvailable !== null) return cachedJjAvailable;
  try {
    await execFile('jj', ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      env: buildExecEnv(),
    });
    cachedJjAvailable = true;
  } catch {
    cachedJjAvailable = false;
  }
  return cachedJjAvailable;
}

async function existsPath(target) {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

function escapeJjFilesetPath(relPosix) {
  const escaped = relPosix.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `root-file:"${escaped}"`;
}

export function validateBranchName(name) {
  if (typeof name !== 'string') {
    throw createHttpError(400, 'Branch or bookmark name is required');
  }
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 128) {
    throw createHttpError(400, 'Invalid branch or bookmark name');
  }
  if (
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.startsWith('.') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed === '@' ||
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    trimmed.includes('@{') ||
    /[\x00-\x1f\x7f\s\\]/.test(trimmed) ||
    !/^[a-zA-Z0-9._/@-]+$/.test(trimmed)
  ) {
    throw createHttpError(400, 'Invalid branch or bookmark name');
  }
  return trimmed;
}

function validateCommitMessage(message) {
  if (typeof message !== 'string') {
    throw createHttpError(400, 'Commit message is required');
  }
  if (message.includes('\0')) {
    throw createHttpError(400, 'Invalid commit message');
  }
  const trimmed = message.trim();
  if (!trimmed) {
    throw createHttpError(400, 'Commit message cannot be empty');
  }
  if (trimmed.length > MAX_COMMIT_MSG_CHARS) {
    throw createHttpError(400, `Commit message exceeds maximum length of ${MAX_COMMIT_MSG_CHARS} characters`);
  }
  return trimmed;
}

function buildCapabilities(vcs) {
  if (vcs === 'git') {
    return {
      canStage: true,
      canDiscard: true,
      canBranch: true,
      canCommit: true,
      canPull: true,
      canPush: true,
    };
  }
  if (vcs === 'jj') {
    return {
      canStage: false,
      canDiscard: true,
      canBranch: true,
      canCommit: true,
      canPull: true,
      canPush: true,
    };
  }
  return { ...EMPTY_CAPABILITIES };
}

async function detectVcsContext(startDir, { rootJail = null } = {}) {
  let current = path.resolve(startDir);
  let stopDir = null;
  if (rootJail) {
    try {
      stopDir = await fs.realpath(path.resolve(rootJail));
    } catch {
      stopDir = path.resolve(rootJail);
    }
  }
  while (true) {
    if (stopDir) {
      const rel = path.relative(stopDir, current);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return {
          repoRoot: null,
          vcs: null,
          hasGit: false,
          hasJj: false,
          isColocated: false,
          capabilities: { ...EMPTY_CAPABILITIES },
        };
      }
    }
    const [hasGit, hasJj] = await Promise.all([
      existsPath(path.join(current, '.git')),
      existsPath(path.join(current, '.jj')),
    ]);

    if (hasGit || hasJj) {
      const isColocated = hasGit && hasJj;
      let vcs;
      if (hasJj && (await isJjAvailable())) {
        vcs = 'jj';
      } else if (hasGit) {
        vcs = 'git';
      } else {
        vcs = 'jj';
      }
      return {
        repoRoot: current,
        vcs,
        hasGit,
        hasJj,
        isColocated,
        capabilities: buildCapabilities(vcs),
      };
    }

    if (stopDir && current === stopDir) {
      return {
        repoRoot: null,
        vcs: null,
        hasGit: false,
        hasJj: false,
        isColocated: false,
        capabilities: { ...EMPTY_CAPABILITIES },
      };
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return {
        repoRoot: null,
        vcs: null,
        hasGit: false,
        hasJj: false,
        isColocated: false,
        capabilities: { ...EMPTY_CAPABILITIES },
      };
    }
    current = parent;
  }
}

async function resolveVcsContext(requestedPath, { requireRepo = true, rootJail = null } = {}) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: true });
  let st;
  try {
    st = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `Path not found: ${resolved}`);
  }
  const startDir = st.isDirectory() ? resolved : path.dirname(resolved);
  const ctx = await detectVcsContext(startDir, { rootJail });
  if (requireRepo && (!ctx.repoRoot || !ctx.vcs)) {
    throw createHttpError(400, 'Directory is not inside a git or jj repository');
  }
  return ctx;
}

function unquotePatchPath(rawPath) {
  let value = rawPath.split('\t')[0].trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return value;
}

function stripPatchPrefix(rawPath, expectedPrefix) {
  const unquoted = unquotePatchPath(rawPath);
  if (unquoted === '/dev/null') return '/dev/null';
  const stripped = unquoted.startsWith(expectedPrefix)
    ? unquoted.slice(expectedPrefix.length)
    : unquoted;
  return stripped.replace(/\\/g, '/');
}

function assertNormalizedPathMatches(candidate, relPosix) {
  if (!candidate || candidate.startsWith('/') || candidate.includes('\0')) {
    throw createHttpError(400, 'Patch targets an invalid file path');
  }
  const parts = candidate.split('/');
  if (parts.some((p) => p === '..' || p === '.')) {
    throw createHttpError(400, 'Patch path traversal is not allowed');
  }
  if (candidate !== relPosix) {
    throw createHttpError(400, `Patch target "${candidate}" does not match requested file "${relPosix}"`);
  }
}

function validatePatchTargetsFile(patch, relPosix) {
  if (typeof patch !== 'string' || !patch.trim()) {
    throw createHttpError(400, 'Patch content is required');
  }
  if (patch.includes('\0')) {
    throw createHttpError(400, 'Invalid patch content');
  }
  if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
    throw createHttpError(413, `Patch exceeds maximum size of ${MAX_PATCH_BYTES} bytes`);
  }

  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  let remainingOld = 0;
  let remainingNew = 0;
  let hasMinus = false;
  let hasPlus = false;
  let minusIsNull = false;
  let plusIsNull = false;
  let hunkCount = 0;

  for (const line of lines) {
    if (remainingOld > 0 || remainingNew > 0) {
      if (line.startsWith('\\')) {
        continue;
      }
      if (line.startsWith(' ')) {
        remainingOld -= 1;
        remainingNew -= 1;
        continue;
      }
      if (line.startsWith('-')) {
        remainingOld -= 1;
        continue;
      }
      if (line.startsWith('+')) {
        remainingNew -= 1;
        continue;
      }
      if (line === '') {
        // Blank context line without leading space
        if (remainingOld > 0 && remainingNew > 0) {
          remainingOld -= 1;
          remainingNew -= 1;
          continue;
        }
      }
      throw createHttpError(400, 'Malformed hunk in patch');
    }

    if (
      line.startsWith('GIT binary patch') ||
      line.startsWith('Binary files ') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ') ||
      line.startsWith('copy from ') ||
      line.startsWith('copy to ')
    ) {
      throw createHttpError(400, 'Binary or rename patches are not supported for hunk operations');
    }

    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git (?:a\/(.+?)|"a\/(.+?)") (?:b\/(.+?)|"b\/(.+?)")$/);
      if (!m) {
        throw createHttpError(400, 'Invalid diff --git header in patch');
      }
      const oldP = (m[1] ?? m[2]).replace(/\\/g, '/');
      const newP = (m[3] ?? m[4]).replace(/\\/g, '/');
      assertNormalizedPathMatches(oldP, relPosix);
      assertNormalizedPathMatches(newP, relPosix);
      continue;
    }

    if (line.startsWith('--- ')) {
      const target = stripPatchPrefix(line.slice(4), 'a/');
      hasMinus = true;
      if (target === '/dev/null') {
        minusIsNull = true;
      } else {
        assertNormalizedPathMatches(target, relPosix);
      }
      continue;
    }

    if (line.startsWith('+++ ')) {
      const target = stripPatchPrefix(line.slice(4), 'b/');
      hasPlus = true;
      if (target === '/dev/null') {
        plusIsNull = true;
      } else {
        assertNormalizedPathMatches(target, relPosix);
      }
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      remainingOld = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      remainingNew = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      hunkCount += 1;
      continue;
    }
  }

  if (!hasMinus || !hasPlus || hunkCount === 0) {
    throw createHttpError(400, 'Patch must include valid --- / +++ file headers and at least one @@ hunk');
  }
  if (minusIsNull && plusIsNull) {
    throw createHttpError(400, 'Patch does not target a valid file');
  }
}

function runGitWithStdin(repoRoot, args, stdinContent, { timeout = EXEC_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: repoRoot,
      shell: false,
      env: buildExecEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let totalBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(createHttpError(504, 'git apply timed out'));
      }
    }, timeout);

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result);
    };

    child.stdout.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= EXEC_MAX_BUFFER) stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= EXEC_MAX_BUFFER) stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      finish(createHttpError(500, `Failed to spawn git: ${err.message}`));
    });

    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        finish(null, { stdout, stderr });
        return;
      }
      const detail = combineOutput(stderr, stdout) || `git apply failed with exit code ${code}`;
      const statusCode = /patch does not apply|patch failed|already exists/i.test(detail) ? 409 : 400;
      finish(createHttpError(statusCode, detail));
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE if git exits early
    });
    const payload = stdinContent.endsWith('\n') ? stdinContent : `${stdinContent}\n`;
    child.stdin.end(payload, 'utf8');
  });
}

async function getGitHeadSha(repoRoot) {
  try {
    const { stdout } = await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function getJjCurrentBookmark(repoRoot) {
  try {
    const { stdout } = await runJj(repoRoot, [
      'log',
      '-n',
      '2',
      '-r',
      '@ | @-',
      '--no-graph',
      '-T',
      'bookmarks ++ "\\n"',
    ]);
    const found = stdout
      .split(/\s+/)
      .map((s) => s.replace(/\*$/, '').trim())
      .find((s) => s && !s.includes('@'));
    if (found) return found;
  } catch {
    // ignore
  }
  return null;
}

async function getJjCurrentChangeShort(repoRoot) {
  try {
    const { stdout } = await runJj(repoRoot, [
      'log',
      '-n',
      '1',
      '-r',
      '@',
      '--no-graph',
      '-T',
      'change_id.short(8)',
    ]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function sortBranches(branches) {
  return branches.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (a.isRemote !== b.isRemote) return a.isRemote ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

async function safeRemoveUntrackedFile(repoRoot, absPath) {
  const realRoot = await fs.realpath(repoRoot);
  const parentDir = path.dirname(absPath);
  let realParent;
  try {
    realParent = await fs.realpath(parentDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw mapFsError(err, 'Target path not found');
  }

  const relParent = path.relative(realRoot, realParent);
  if (relParent.startsWith('..') || path.isAbsolute(relParent)) {
    throw createHttpError(400, 'Refusing to remove file outside repository root');
  }

  let lstat;
  try {
    lstat = await fs.lstat(absPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw mapFsError(err, 'Target file not found');
  }

  if (lstat.isDirectory()) {
    throw createHttpError(400, 'Refusing to discard a directory');
  }
  await fs.rm(absPath, { force: true });
}

export async function getVcsBranches(requestedPath, { rootJail = null } = {}) {
  const ctx = await resolveVcsContext(requestedPath, { requireRepo: false, rootJail });
  if (!ctx.repoRoot || !ctx.vcs) {
    return {
      repoRoot: null,
      vcs: null,
      hasJj: false,
      isColocated: false,
      current: null,
      branches: [],
      capabilities: { ...EMPTY_CAPABILITIES },
    };
  }

  const { repoRoot, vcs, hasJj, isColocated, capabilities } = ctx;

  if (vcs === 'git') {
    let current = null;
    try {
      const { stdout } = await runGit(repoRoot, ['symbolic-ref', '--short', 'HEAD']);
      current = stdout.trim() || null;
    } catch {
      // Detached HEAD or unborn repo
      try {
        const { stdout } = await runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
        current = stdout.trim() || null;
      } catch {
        current = null;
      }
    }

    const branches = [];
    try {
      const { stdout } = await runGit(repoRoot, [
        'for-each-ref',
        '--format=%(refname:short)%09%(HEAD)%09%(refname)%09%(objectname:short)',
        'refs/heads',
        'refs/remotes',
      ]);
      for (const line of stdout.split('\n')) {
        if (!line) continue;
        const [name, headFlag, fullRef, commit] = line.split('\t');
        if (!name || !fullRef) continue;
        if (fullRef.endsWith('/HEAD')) continue;
        const isRemote = fullRef.startsWith('refs/remotes/');
        const isCurrent = !isRemote && headFlag === '*';
        branches.push({
          name,
          isCurrent,
          isRemote,
          commit: commit || '',
        });
      }
    } catch (err) {
      throw formatExecError(err, 'Failed to list git branches');
    }

    sortBranches(branches);
    return {
      repoRoot,
      vcs: 'git',
      hasJj,
      isColocated,
      current,
      branches,
      capabilities,
    };
  }

  // Jujutsu mode
  const currentBookmark = await getJjCurrentBookmark(repoRoot);
  const current = currentBookmark || (await getJjCurrentChangeShort(repoRoot));

  const branches = [];
  const seen = new Set();
  try {
    const { stdout } = await runJj(repoRoot, [
      'bookmark',
      'list',
      '-a',
      '-T',
      'name ++ "\\t" ++ if(remote, remote, "") ++ "\\t" ++ if(present && normal_target, normal_target.commit_id().short(7), "") ++ "\\n"',
    ]);
    for (const line of stdout.split('\n')) {
      if (!line) continue;
      const [bmName, remote, commit] = line.split('\t');
      if (!bmName) continue;
      if (remote === 'git') continue; // Internal colocated git tracking ref
      const isRemote = Boolean(remote);
      const displayName = isRemote ? `${remote}/${bmName}` : bmName;
      const key = `${isRemote ? 'r' : 'l'}:${displayName}`;
      if (seen.has(key)) continue;
      seen.add(key);

      branches.push({
        name: displayName,
        isCurrent: !isRemote && Boolean(currentBookmark) && bmName === currentBookmark,
        isRemote,
        commit: commit || '',
      });
    }
  } catch (err) {
    throw formatExecError(err, 'Failed to list jj bookmarks');
  }

  sortBranches(branches);
  return {
    repoRoot,
    vcs: 'jj',
    hasJj,
    isColocated,
    current,
    branches,
    capabilities,
  };
}

export async function stageFile(requestedPath, file, { rootJail = null } = {}) {
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });
  const { relPosix } = resolveRepoFile(repoRoot, file);

  if (vcs !== 'git') {
    throw createHttpError(400, 'Staging files is only supported in git repositories');
  }

  try {
    await runGit(repoRoot, ['add', '-A', '--', relPosix]);
  } catch (err) {
    throw formatExecError(err, `Failed to stage ${relPosix}`);
  }

  return {
    ok: true,
    repoRoot,
    vcs: 'git',
    file: relPosix,
    staged: true,
  };
}

export async function unstageFile(requestedPath, file, { rootJail = null } = {}) {
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });
  const { relPosix } = resolveRepoFile(repoRoot, file);

  if (vcs !== 'git') {
    throw createHttpError(400, 'Unstaging files is only supported in git repositories');
  }

  const hasHead = Boolean(await getGitHeadSha(repoRoot));
  try {
    if (hasHead) {
      await runGit(repoRoot, ['reset', 'HEAD', '--', relPosix]);
    } else {
      await runGit(repoRoot, ['rm', '--cached', '-f', '--', relPosix]);
    }
  } catch (err) {
    throw formatExecError(err, `Failed to unstage ${relPosix}`);
  }

  return {
    ok: true,
    repoRoot,
    vcs: 'git',
    file: relPosix,
    staged: false,
  };
}

export async function applyHunkPatch(
  requestedPath,
  { file, patch, mode = 'stage', rootJail = null } = {}
) {
  const allowedModes = new Set(['stage', 'unstage', 'discard']);
  if (!allowedModes.has(mode)) {
    throw createHttpError(400, 'Invalid hunk patch mode: expected "stage", "unstage", or "discard"');
  }

  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });
  const { relPosix } = resolveRepoFile(repoRoot, file);

  if ((mode === 'stage' || mode === 'unstage') && vcs !== 'git') {
    throw createHttpError(400, `Hunk ${mode} is only supported in git repositories`);
  }

  validatePatchTargetsFile(patch, relPosix);

  let args;
  if (mode === 'stage') {
    args = ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn'];
  } else if (mode === 'unstage') {
    args = ['apply', '--cached', '-R', '--unidiff-zero', '--whitespace=nowarn'];
  } else {
    args = ['apply', '-R', '--unidiff-zero', '--whitespace=nowarn'];
  }

  await runGitWithStdin(repoRoot, args, patch);

  return {
    ok: true,
    repoRoot,
    vcs,
    file: relPosix,
    mode,
  };
}

export async function discardFile(requestedPath, file, { rootJail = null } = {}) {
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });
  const { absPath, relPosix } = resolveRepoFile(repoRoot, file);

  if (vcs === 'git') {
    let statusOut = '';
    try {
      const res = await runGit(repoRoot, [
        'status',
        '--porcelain=v1',
        '-z',
        '-uall',
        '--',
        relPosix,
      ]);
      statusOut = res.stdout;
    } catch (err) {
      throw formatExecError(err, `Failed to inspect status for ${relPosix}`);
    }

    const firstToken = statusOut.split('\0').find(Boolean) || '';
    const isUntracked = firstToken.startsWith('?? ');

    if (isUntracked) {
      await safeRemoveUntrackedFile(repoRoot, absPath);
      return {
        ok: true,
        repoRoot,
        vcs: 'git',
        file: relPosix,
        action: 'removed',
      };
    }

    let existsInHead = false;
    try {
      await runGit(repoRoot, ['cat-file', '-e', `HEAD:${relPosix}`]);
      existsInHead = true;
    } catch {
      existsInHead = false;
    }

    if (existsInHead) {
      try {
        await runGit(repoRoot, [
          'restore',
          '--staged',
          '--worktree',
          '--source=HEAD',
          '--',
          relPosix,
        ]);
      } catch (err) {
        throw formatExecError(err, `Failed to discard changes in ${relPosix}`);
      }
      return {
        ok: true,
        repoRoot,
        vcs: 'git',
        file: relPosix,
        action: 'restored',
      };
    }

    // Staged new file not yet in HEAD: remove from index and working tree
    try {
      await runGit(repoRoot, ['rm', '--cached', '-f', '--', relPosix]);
    } catch {
      // Ignore if not in index
    }
    await safeRemoveUntrackedFile(repoRoot, absPath);
    return {
      ok: true,
      repoRoot,
      vcs: 'git',
      file: relPosix,
      action: 'removed',
    };
  }

  // Jujutsu mode: jj restore reverts modified/deleted files and removes newly added files in @
  try {
    await runJj(repoRoot, ['restore', '--', escapeJjFilesetPath(relPosix)]);
  } catch (err) {
    throw formatExecError(err, `Failed to restore ${relPosix}`);
  }

  return {
    ok: true,
    repoRoot,
    vcs: 'jj',
    file: relPosix,
    action: 'restored',
  };
}

export async function switchBranch(
  requestedPath,
  { name, create = false, rootJail = null } = {}
) {
  const validName = validateBranchName(name);
  const shouldCreate = Boolean(create);
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });

  if (vcs === 'git') {
    const args = shouldCreate ? ['checkout', '-b', validName] : ['checkout', validName];
    try {
      const { stdout, stderr } = await runGit(repoRoot, args);
      return {
        ok: true,
        repoRoot,
        vcs: 'git',
        branch: validName,
        created: shouldCreate,
        output: combineOutput(stdout, stderr),
      };
    } catch (err) {
      throw formatExecError(err, `Failed to ${shouldCreate ? 'create' : 'switch to'} branch ${validName}`);
    }
  }

  // Jujutsu mode
  if (shouldCreate) {
    try {
      const { stdout, stderr } = await runJj(repoRoot, ['bookmark', 'create', '--', validName]);
      return {
        ok: true,
        repoRoot,
        vcs: 'jj',
        branch: validName,
        created: true,
        output: combineOutput(stdout, stderr),
      };
    } catch (err) {
      throw formatExecError(err, `Failed to create bookmark ${validName}`);
    }
  }

  // Switching in jj: convert remote/bookmark display names to bookmark@remote if not a local bookmark
  let targetRev = validName;
  if (validName.includes('/')) {
    const info = await getVcsBranches(repoRoot);
    const hasLocal = info.branches.some((b) => !b.isRemote && b.name === validName);
    const hasRemote = info.branches.some((b) => b.isRemote && b.name === validName);
    if (!hasLocal && hasRemote) {
      const slashIdx = validName.indexOf('/');
      const remoteName = validName.slice(0, slashIdx);
      const bmName = validName.slice(slashIdx + 1);
      targetRev = `${bmName}@${remoteName}`;
    }
  }

  validateRef(targetRev);
  try {
    const { stdout, stderr } = await runJj(repoRoot, ['new', targetRev]);
    return {
      ok: true,
      repoRoot,
      vcs: 'jj',
      branch: validName,
      created: false,
      output: combineOutput(stdout, stderr),
    };
  } catch (err) {
    throw formatExecError(err, `Failed to switch to ${validName}`);
  }
}

export async function commitChanges(
  requestedPath,
  { message, stageAll = false, rootJail = null } = {}
) {
  const validMessage = validateCommitMessage(message);
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });

  if (vcs === 'git') {
    if (stageAll) {
      try {
        await runGit(repoRoot, ['add', '-A']);
      } catch (err) {
        throw formatExecError(err, 'Failed to stage changes');
      }
    }

    let output = '';
    try {
      const { stdout, stderr } = await runGit(repoRoot, ['commit', '-m', validMessage]);
      output = combineOutput(stdout, stderr);
    } catch (err) {
      throw formatExecError(err, 'Failed to commit changes');
    }

    let commit = null;
    try {
      const { stdout } = await runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
      commit = stdout.trim() || null;
    } catch {
      commit = null;
    }

    return {
      ok: true,
      repoRoot,
      vcs: 'git',
      commit,
      output,
    };
  }

  // Jujutsu mode
  let output = '';
  try {
    const { stdout, stderr } = await runJj(repoRoot, ['commit', '-m', validMessage]);
    output = combineOutput(stdout, stderr);
  } catch (err) {
    throw formatExecError(err, 'Failed to commit changes');
  }

  let commit = null;
  try {
    const { stdout } = await runJj(repoRoot, [
      'log',
      '-n',
      '1',
      '-r',
      '@-',
      '--no-graph',
      '-T',
      'commit_id.short(7)',
    ]);
    commit = stdout.trim() || null;
  } catch {
    commit = null;
  }

  return {
    ok: true,
    repoRoot,
    vcs: 'jj',
    commit,
    output,
  };
}

export async function pullRepo(requestedPath, { rootJail = null } = {}) {
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });

  if (vcs === 'git') {
    try {
      const { stdout, stderr } = await runGit(repoRoot, ['pull', '--ff-only'], {
        timeout: NETWORK_TIMEOUT_MS,
      });
      return {
        ok: true,
        repoRoot,
        vcs: 'git',
        output: combineOutput(stdout, stderr),
      };
    } catch (err) {
      throw formatExecError(err, 'Failed to pull from remote');
    }
  }

  try {
    const { stdout, stderr } = await runJj(repoRoot, ['git', 'fetch'], {
      timeout: NETWORK_TIMEOUT_MS,
    });
    return {
      ok: true,
      repoRoot,
      vcs: 'jj',
      output: combineOutput(stdout, stderr),
    };
  } catch (err) {
    throw formatExecError(err, 'Failed to fetch from remote');
  }
}

export async function pushRepo(requestedPath, { branch, rootJail = null } = {}) {
  const { repoRoot, vcs } = await resolveVcsContext(requestedPath, { requireRepo: true, rootJail });
  const validBranch = branch !== undefined && branch !== null && String(branch).trim() !== ''
    ? validateBranchName(String(branch))
    : null;

  if (vcs === 'git') {
    let args = ['push'];
    if (validBranch) {
      let remote = '';
      try {
        const { stdout } = await runGit(repoRoot, ['config', '--get', `branch.${validBranch}.remote`]);
        remote = stdout.trim();
      } catch {
        // Fallback to first configured remote
      }
      if (!remote) {
        try {
          const { stdout } = await runGit(repoRoot, ['remote']);
          remote = stdout.split('\n').map((s) => s.trim()).find(Boolean) || '';
        } catch {
          // ignore
        }
      }
      args = ['push', '--', remote || 'origin', validBranch];
    }

    try {
      const { stdout, stderr } = await runGit(repoRoot, args, {
        timeout: NETWORK_TIMEOUT_MS,
      });
      return {
        ok: true,
        repoRoot,
        vcs: 'git',
        branch: validBranch,
        output: combineOutput(stdout, stderr),
      };
    } catch (err) {
      throw formatExecError(err, 'Failed to push to remote');
    }
  }

  // Jujutsu mode
  const targetBookmark = validBranch || (await getJjCurrentBookmark(repoRoot));
  const args = targetBookmark
    ? ['git', 'push', '--bookmark', targetBookmark]
    : ['git', 'push'];

  try {
    const { stdout, stderr } = await runJj(repoRoot, args, {
      timeout: NETWORK_TIMEOUT_MS,
    });
    return {
      ok: true,
      repoRoot,
      vcs: 'jj',
      branch: targetBookmark || null,
      output: combineOutput(stdout, stderr),
    };
  } catch (err) {
    throw formatExecError(err, 'Failed to push to remote');
  }
}
