import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
const MAX_ALLOWED_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_DIFF_BYTES = 1024 * 1024; // 1 MiB
const BINARY_SNIFF_BYTES = 8192;
const EXEC_TIMEOUT_MS = 15_000;
const EXEC_MAX_BUFFER = 8 * 1024 * 1024; // 8 MiB

const EXT_LANGUAGE_MAP = new Map([
  ['.ts', 'ts'],
  ['.mts', 'ts'],
  ['.cts', 'ts'],
  ['.tsx', 'tsx'],
  ['.js', 'js'],
  ['.mjs', 'js'],
  ['.cjs', 'js'],
  ['.jsx', 'jsx'],
  ['.json', 'json'],
  ['.jsonc', 'json'],
  ['.md', 'md'],
  ['.markdown', 'md'],
  ['.mdx', 'md'],
  ['.css', 'css'],
  ['.scss', 'css'],
  ['.less', 'css'],
  ['.html', 'html'],
  ['.htm', 'html'],
  ['.xml', 'html'],
  ['.svg', 'html'],
  ['.py', 'py'],
  ['.pyw', 'py'],
  ['.pyi', 'py'],
  ['.rs', 'rs'],
  ['.sh', 'sh'],
  ['.bash', 'sh'],
  ['.zsh', 'sh'],
  ['.fish', 'sh'],
  ['.env', 'sh'],
  ['.yml', 'yaml'],
  ['.yaml', 'yaml'],
  ['.toml', 'toml'],
  ['.sql', 'sql'],
  ['.go', 'go'],
]);

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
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

export function resolveUserPath(requestedPath, { defaultToHome = true } = {}) {
  const raw = requestedPath === undefined || requestedPath === null ? '' : String(requestedPath).trim();
  if (!raw) {
    if (defaultToHome) return os.homedir();
    throw createHttpError(400, 'Path is required');
  }
  if (raw.includes('\0')) {
    throw createHttpError(400, 'Invalid path');
  }
  if (raw === '~') {
    return os.homedir();
  }
  if (raw.startsWith('~/')) {
    return path.resolve(os.homedir(), raw.slice(2));
  }
  return path.resolve(raw);
}

export async function resolveJailedPath(
  requestedPath,
  rootJail = null,
  { defaultToHome = true } = {}
) {
  if (!rootJail) {
    return resolveUserPath(requestedPath, { defaultToHome });
  }

  const jailAbs = path.resolve(rootJail);
  let realJail;
  try {
    realJail = await fs.realpath(jailAbs);
  } catch (err) {
    throw mapFsError(err, `Workspace directory not found: ${jailAbs}`);
  }

  const raw =
    requestedPath === undefined || requestedPath === null ? '' : String(requestedPath).trim();
  if (raw.includes('\0')) {
    throw createHttpError(400, 'Invalid path');
  }

  let candidate;
  if (!raw || raw === '~') {
    if (!defaultToHome && !raw) {
      throw createHttpError(400, 'Path is required');
    }
    candidate = realJail;
  } else if (raw.startsWith('~/')) {
    candidate = path.resolve(realJail, raw.slice(2));
  } else if (raw === '/workspace' || raw.startsWith('/workspace/')) {
    const sub = raw.slice('/workspace'.length).replace(/^\/+/, '');
    candidate = sub ? path.resolve(realJail, sub) : realJail;
  } else if (path.isAbsolute(raw)) {
    candidate = path.resolve(raw);
  } else {
    candidate = path.resolve(realJail, raw);
  }

  // First check lexical containment
  const lexRel = path.relative(realJail, candidate);
  if (lexRel.startsWith('..') || path.isAbsolute(lexRel)) {
    throw createHttpError(403, 'Access denied: path is outside your workspace');
  }

  // Then check symlink/realpath containment walking up to nearest existing ancestor
  let probe = candidate;
  const trailing = [];
  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      const relCheck = path.relative(realJail, realProbe);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        throw createHttpError(403, 'Access denied: path escapes your workspace');
      }
      return trailing.length > 0 ? path.join(realProbe, ...trailing.reverse()) : realProbe;
    } catch (err) {
      if (err?.statusCode) throw err;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        throw mapFsError(err, `Path not found: ${candidate}`);
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        throw createHttpError(403, 'Access denied: path is outside your workspace');
      }
      trailing.push(path.basename(probe));
      probe = parent;
    }
  }
}

export function validateRef(ref) {
  const trimmed = ref === undefined || ref === null ? '' : String(ref).trim();
  if (!trimmed) return '';
  if (trimmed.length > 128) {
    throw createHttpError(400, 'Invalid revision reference');
  }
  if (
    trimmed.startsWith('-') ||
    /[\x00-\x1f\x7f\s\\]/.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    !/^[a-zA-Z0-9._/@~^][a-zA-Z0-9._/@~^+-]*$/.test(trimmed)
  ) {
    throw createHttpError(400, 'Invalid revision reference');
  }
  return trimmed;
}

export function resolveRepoFile(repoRoot, file) {
  const raw = file === undefined || file === null ? '' : String(file);
  if (!raw || raw.trim() === '') {
    throw createHttpError(400, 'File path is required');
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw createHttpError(400, 'Invalid file path');
  }
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/') || path.isAbsolute(raw)) {
    throw createHttpError(400, 'File path must be relative to repository root');
  }
  const absPath = path.resolve(repoRoot, normalized);
  const relPath = path.relative(repoRoot, absPath);
  if (!relPath || relPath === '.' || relPath.startsWith('..') || path.isAbsolute(relPath)) {
    throw createHttpError(400, 'Invalid file path: path traversal is not allowed');
  }
  return {
    absPath,
    relPosix: relPath.split(path.sep).join('/'),
  };
}

export function inferLanguage(filename) {
  const base = path.basename(filename).toLowerCase();
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) {
    return 'dockerfile';
  }
  if (base === '.bashrc' || base === '.zshrc' || base === '.profile' || base === '.bash_profile') {
    return 'sh';
  }
  const ext = path.extname(base).toLowerCase();
  return EXT_LANGUAGE_MAP.get(ext) || 'text';
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countTextLines(content) {
  if (!content) return 0;
  const parts = content.split('\n');
  return content.endsWith('\n') ? parts.length - 1 : parts.length;
}

async function existsPath(target) {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function detectVcsRepo(startDir, { rootJail = null } = {}) {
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
        return { repoRoot: null, vcs: null };
      }
    }
    // Prefer git when .git exists (including colocated jj+git repos) so all operations stay read-only
    // and reflect both staged/unstaged working changes and commit history accurately.
    if (await existsPath(path.join(current, '.git'))) {
      return { repoRoot: current, vcs: 'git' };
    }
    if (await existsPath(path.join(current, '.jj'))) {
      return { repoRoot: current, vcs: 'jj' };
    }
    if (stopDir && current === stopDir) {
      return { repoRoot: null, vcs: null };
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return { repoRoot: null, vcs: null };
    }
    current = parent;
  }
}

async function runExec(cmd, args, cwd) {
  const { stdout, stderr } = await execFile(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: EXEC_TIMEOUT_MS,
    maxBuffer: EXEC_MAX_BUFFER,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      PAGER: 'cat',
      LC_ALL: 'C',
    },
  });
  return { stdout, stderr };
}

async function runGit(repoRoot, args) {
  return runExec('git', args, repoRoot);
}

async function runJj(repoRoot, args) {
  return runExec('jj', ['--no-pager', '--color=never', ...args], repoRoot);
}

function escapeJjFilesetPath(relPosix) {
  const escaped = relPosix.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `root-file:"${escaped}"`;
}

export async function listDirectory(
  requestedPath,
  { showHidden = false, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: true });

  let realJail = null;
  if (rootJail) {
    try {
      realJail = await fs.realpath(path.resolve(rootJail));
    } catch {
      realJail = path.resolve(rootJail);
    }
  }

  let dirStat;
  try {
    dirStat = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `Directory not found: ${resolved}`);
  }
  if (!dirStat.isDirectory()) {
    throw createHttpError(400, `Path is not a directory: ${resolved}`);
  }

  let dirents;
  try {
    dirents = await fs.readdir(resolved, { withFileTypes: true });
  } catch (err) {
    throw mapFsError(err, `Directory not found: ${resolved}`);
  }

  const entries = [];
  for (const dirent of dirents) {
    const isHidden = dirent.name.startsWith('.');
    if (isHidden && !showHidden) continue;

    const fullPath = path.join(resolved, dirent.name);
    let type = 'file';
    if (dirent.isDirectory()) {
      type = 'dir';
    } else if (dirent.isSymbolicLink()) {
      type = 'symlink';
    }

    let size = 0;
    let mtime = '';
    try {
      const st = await fs.lstat(fullPath);
      size = st.size;
      mtime = st.mtime.toISOString();
    } catch {
      // Ignore vanished entries or unreadable metadata
    }

    const ext = type === 'dir' ? '' : path.extname(dirent.name).toLowerCase();
    entries.push({
      name: dirent.name,
      path: fullPath,
      type,
      size,
      mtime,
      isHidden,
      ext,
    });
  }

  entries.sort((a, b) => {
    const aDir = a.type === 'dir' ? 0 : 1;
    const bDir = b.type === 'dir' ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });

  const parent = path.dirname(resolved);
  const parentPath =
    parent === resolved || (realJail && resolved === realJail) ? null : parent;
  // Never run host-side VCS detection inside a jailed member workspace (prevents .git/config host RCE)
  const { repoRoot, vcs } = realJail
    ? { repoRoot: null, vcs: null }
    : await detectVcsRepo(resolved, { rootJail: null });

  return {
    path: resolved,
    parentPath,
    isRepo: Boolean(repoRoot),
    repoRoot,
    vcs,
    entries,
  };
}

export async function readFileContent(
  requestedPath,
  { maxBytes = DEFAULT_MAX_FILE_BYTES, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });
  const effectiveMax = Math.max(
    1,
    Math.min(MAX_ALLOWED_FILE_BYTES, Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : DEFAULT_MAX_FILE_BYTES)
  );

  let st;
  try {
    st = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `File not found: ${resolved}`);
  }
  if (st.isDirectory()) {
    throw createHttpError(400, `Path is a directory, not a file: ${resolved}`);
  }
  if (!st.isFile()) {
    throw createHttpError(400, `Path is not a regular file: ${resolved}`);
  }

  const name = path.basename(resolved);
  const ext = path.extname(name).toLowerCase();
  const language = inferLanguage(name);
  const mtime = st.mtime.toISOString();
  const mtimeMs = Math.floor(st.mtimeMs);
  const size = st.size;

  const bytesToRead = Math.min(size, effectiveMax);
  let buf = Buffer.alloc(0);

  if (bytesToRead > 0) {
    let fh;
    try {
      fh = await fs.open(resolved, 'r');
      const sniffLen = Math.min(bytesToRead, BINARY_SNIFF_BYTES);
      const sniffTarget = Buffer.allocUnsafe(sniffLen);
      let sniffRead = 0;
      while (sniffRead < sniffLen) {
        const { bytesRead } = await fh.read(
          sniffTarget,
          sniffRead,
          sniffLen - sniffRead,
          sniffRead
        );
        if (bytesRead === 0) break;
        sniffRead += bytesRead;
      }
      const sniffBuf = sniffRead === sniffLen ? sniffTarget : sniffTarget.subarray(0, sniffRead);

      if (isBinaryBuffer(sniffBuf)) {
        return {
          path: resolved,
          name,
          size,
          mtime,
          mtimeMs,
          ext,
          language,
          isBinary: true,
          truncated: false,
          lineCount: 0,
          content: '',
        };
      }

      if (bytesToRead <= sniffRead || sniffRead < sniffLen) {
        buf = sniffBuf;
      } else {
        const target = Buffer.allocUnsafe(bytesToRead);
        sniffBuf.copy(target, 0);
        let totalRead = sniffRead;
        while (totalRead < bytesToRead) {
          const { bytesRead } = await fh.read(
            target,
            totalRead,
            bytesToRead - totalRead,
            totalRead
          );
          if (bytesRead === 0) break;
          totalRead += bytesRead;
        }
        buf = totalRead === bytesToRead ? target : target.subarray(0, totalRead);
      }
    } catch (err) {
      throw mapFsError(err, `File not found: ${resolved}`);
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  const truncated = size > effectiveMax;
  const content = buf.toString('utf8');
  const lineCount = countTextLines(content);

  return {
    path: resolved,
    name,
    size,
    mtime,
    mtimeMs,
    ext,
    language,
    isBinary: false,
    truncated,
    lineCount,
    content,
  };
}

export function parseUnifiedDiff(rawDiff) {
  if (!rawDiff) {
    return {
      hunks: [],
      additions: 0,
      deletions: 0,
      isBinary: false,
      detectedStatus: null,
    };
  }

  const isBinary =
    /^Binary files .+ differ$/m.test(rawDiff) || /^GIT binary patch$/m.test(rawDiff);

  let detectedStatus = null;
  if (/^rename from /m.test(rawDiff)) {
    detectedStatus = 'R';
  } else if (/^new file mode /m.test(rawDiff) || /^--- \/dev\/null$/m.test(rawDiff)) {
    detectedStatus = 'A';
  } else if (/^deleted file mode /m.test(rawDiff) || /^\+\+\+ \/dev\/null$/m.test(rawDiff)) {
    detectedStatus = 'D';
  }

  if (isBinary) {
    return {
      hunks: [],
      additions: 0,
      deletions: 0,
      isBinary: true,
      detectedStatus,
    };
  }

  const rawLines = rawDiff.split('\n');
  // Drop final empty artifact created by trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const hunks = [];
  let currentHunk = null;
  let oldCursor = 0;
  let newCursor = 0;
  let additions = 0;
  let deletions = 0;

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      currentHunk = null;
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunkMatch) {
      const oldStart = Number(hunkMatch[1]);
      const oldLines = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      const newStart = Number(hunkMatch[3]);
      const newLines = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      oldCursor = oldStart;
      newCursor = newStart;
      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('+')) {
      currentHunk.lines.push({
        type: 'add',
        oldLine: null,
        newLine: newCursor,
        content: line.slice(1),
      });
      newCursor += 1;
      additions += 1;
    } else if (line.startsWith('-')) {
      currentHunk.lines.push({
        type: 'del',
        oldLine: oldCursor,
        newLine: null,
        content: line.slice(1),
      });
      oldCursor += 1;
      deletions += 1;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        oldLine: oldCursor,
        newLine: newCursor,
        content: line.slice(1),
      });
      oldCursor += 1;
      newCursor += 1;
    } else if (line.startsWith('\\')) {
      currentHunk.lines.push({
        type: 'meta',
        oldLine: null,
        newLine: null,
        content: line,
      });
    } else if (line === '') {
      // Handle blank context lines if trailing space was stripped
      const oldRemaining = currentHunk.oldStart + currentHunk.oldLines - oldCursor;
      const newRemaining = currentHunk.newStart + currentHunk.newLines - newCursor;
      if (oldRemaining > 0 && newRemaining > 0) {
        currentHunk.lines.push({
          type: 'context',
          oldLine: oldCursor,
          newLine: newCursor,
          content: '',
        });
        oldCursor += 1;
        newCursor += 1;
      }
    }
  }

  return {
    hunks,
    additions,
    deletions,
    isBinary: false,
    detectedStatus: detectedStatus || (hunks.length > 0 ? 'M' : null),
  };
}

function truncateDiffOutput(rawDiff) {
  if (Buffer.byteLength(rawDiff, 'utf8') <= MAX_DIFF_BYTES) {
    return { text: rawDiff, truncated: false };
  }
  const sliced = Buffer.from(rawDiff, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8');
  const lastNewline = sliced.lastIndexOf('\n');
  const clean = lastNewline > 0 ? sliced.slice(0, lastNewline + 1) : sliced;
  return { text: clean, truncated: true };
}

function parseGitStatusPorcelainZ(output) {
  const entries = [];
  if (!output) return entries;
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const x = token[0];
    const y = token[1];
    const filePath = token.slice(3);
    let oldPath;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1] || undefined;
      i += 1;
    }

    let status = 'M';
    let staged = false;

    if (x === '?' && y === '?') {
      status = '?';
      staged = false;
    } else if (
      (x === 'U' || y === 'U') ||
      (x === 'D' && y === 'D') ||
      (x === 'A' && y === 'A')
    ) {
      status = 'U';
      staged = false;
    } else {
      staged = x !== ' ' && x !== '?';
      if (x === 'R' || y === 'R') {
        status = 'R';
      } else if (x === 'A' || y === 'A') {
        status = y === 'D' ? 'D' : 'A';
      } else if (x === 'D' || y === 'D') {
        status = 'D';
      } else {
        status = 'M';
      }
    }

    entries.push({
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status,
      staged,
      additions: 0,
      deletions: 0,
    });
  }
  return entries;
}

function parseGitNumstatZ(output) {
  const stats = new Map();
  if (!output) return stats;
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const firstTab = token.indexOf('\t');
    if (firstTab === -1) continue;
    const secondTab = token.indexOf('\t', firstTab + 1);
    if (secondTab === -1) continue;

    const addStr = token.slice(0, firstTab);
    const delStr = token.slice(firstTab + 1, secondTab);
    const additions = addStr === '-' ? 0 : Number.parseInt(addStr, 10) || 0;
    const deletions = delStr === '-' ? 0 : Number.parseInt(delStr, 10) || 0;

    let filePath = token.slice(secondTab + 1);
    if (filePath === '') {
      // Rename entry: next two NUL-separated tokens are oldPath and newPath
      const oldPath = tokens[i + 1] || '';
      const newPath = tokens[i + 2] || '';
      i += 2;
      filePath = newPath || oldPath;
    }
    if (filePath) {
      stats.set(filePath, { additions, deletions });
    }
  }
  return stats;
}

function parseGitNameStatusZ(output) {
  const entries = [];
  if (!output) return entries;
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rawStatus = tokens[i];
    if (!rawStatus) continue;
    const code = rawStatus[0];
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath) {
        entries.push({
          path: newPath,
          ...(oldPath ? { oldPath } : {}),
          status: code === 'R' ? 'R' : 'A',
          staged: false,
          additions: 0,
          deletions: 0,
        });
      }
    } else {
      const filePath = tokens[i + 1];
      i += 1;
      if (filePath) {
        const mapped = ['M', 'A', 'D', 'R', 'U'].includes(code) ? code : 'M';
        entries.push({
          path: filePath,
          status: mapped,
          staged: false,
          additions: 0,
          deletions: 0,
        });
      }
    }
  }
  return entries;
}

async function countUntrackedFileLines(repoRoot, relPosix) {
  try {
    const absPath = path.resolve(repoRoot, relPosix);
    const realRoot = await fs.realpath(repoRoot);
    const realTarget = await fs.realpath(absPath);
    const relCheck = path.relative(realRoot, realTarget);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return 0;
    }
    const st = await fs.stat(realTarget);
    if (!st.isFile() || st.size === 0 || st.size > DEFAULT_MAX_FILE_BYTES) {
      return 0;
    }
    const buf = await fs.readFile(realTarget);
    if (isBinaryBuffer(buf)) return 0;
    return countTextLines(buf.toString('utf8'));
  } catch {
    return 0;
  }
}

async function getGitHasHead(repoRoot) {
  try {
    const { stdout } = await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function getGitBranch(repoRoot, headSha) {
  try {
    const { stdout } = await runGit(repoRoot, ['symbolic-ref', '--short', 'HEAD']);
    const name = stdout.trim();
    if (name) return name;
  } catch {
    // Detached HEAD (common in colocated jj+git repos)
  }

  if (headSha) {
    try {
      const { stdout } = await runGit(repoRoot, [
        'branch',
        '--points-at',
        'HEAD',
        '--format=%(refname:short)',
      ]);
      const firstBranch = stdout
        .split('\n')
        .map((s) => s.trim())
        .find((s) => s && !s.startsWith('('));
      if (firstBranch) return firstBranch;
    } catch {
      // ignore
    }
    return headSha.slice(0, 7);
  }

  return null;
}

async function getGitCommits(repoRoot, limit, hasHead) {
  if (!hasHead) return [];
  try {
    const { stdout } = await runGit(repoRoot, [
      'log',
      '-n',
      String(limit),
      '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI',
    ]);
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [id, shortId, message, author, date] = line.split('\x1f');
        return {
          id: id || '',
          shortId: shortId || (id ? id.slice(0, 7) : ''),
          message: message || '',
          author: author || '',
          date: date || '',
        };
      });
  } catch {
    return [];
  }
}

async function getGitDiffSummary(repoRoot, { ref, limit }) {
  const headSha = await getGitHasHead(repoRoot);
  const branch = await getGitBranch(repoRoot, headSha);
  const commits = await getGitCommits(repoRoot, limit, Boolean(headSha));

  if (ref) {
    let resolvedRef;
    try {
      const { stdout } = await runGit(repoRoot, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${ref}^{commit}`,
      ]);
      resolvedRef = stdout.trim();
    } catch {
      throw createHttpError(404, `Commit or revision not found: ${ref}`);
    }

    const [nsResult, numResult] = await Promise.all([
      runGit(repoRoot, [
        'diff-tree',
        '--no-commit-id',
        '--name-status',
        '-r',
        '-M',
        '--root',
        '-m',
        '--first-parent',
        '-z',
        resolvedRef,
      ]),
      runGit(repoRoot, [
        'diff-tree',
        '--no-commit-id',
        '--numstat',
        '-r',
        '-M',
        '--root',
        '-m',
        '--first-parent',
        '-z',
        resolvedRef,
      ]),
    ]);

    const files = parseGitNameStatusZ(nsResult.stdout);
    const numstats = parseGitNumstatZ(numResult.stdout);
    for (const f of files) {
      const st = numstats.get(f.path);
      if (st) {
        f.additions = st.additions;
        f.deletions = st.deletions;
      }
    }

    return {
      repoRoot,
      vcs: 'git',
      branch,
      currentRef: resolvedRef,
      mode: 'commit',
      files,
      commits,
    };
  }

  // Working tree mode
  const { stdout: statusOut } = await runGit(repoRoot, ['status', '--porcelain=v1', '-z', '-uall']);
  const files = parseGitStatusPorcelainZ(statusOut);

  let numstats = new Map();
  try {
    const numArgs = headSha
      ? ['diff', 'HEAD', '-M', '--numstat', '-z']
      : ['diff', '--cached', '-M', '--numstat', '-z'];
    const { stdout: numOut } = await runGit(repoRoot, numArgs);
    numstats = parseGitNumstatZ(numOut);
  } catch {
    // ignore
  }

  for (const f of files) {
    if (f.status === '?') {
      f.additions = await countUntrackedFileLines(repoRoot, f.path);
      f.deletions = 0;
    } else {
      const st = numstats.get(f.path);
      if (st) {
        f.additions = st.additions;
        f.deletions = st.deletions;
      }
    }
  }

  return {
    repoRoot,
    vcs: 'git',
    branch,
    currentRef: headSha,
    mode: 'working',
    files,
    commits,
  };
}

function parseJjSummaryLines(output) {
  const files = [];
  if (!output) return files;
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.length < 3) continue;
    const code = line[0];
    const rest = line.slice(2).trim();
    if (!rest) continue;

    let filePath = rest;
    let oldPath;
    if (code === 'R') {
      // Formats: "dir/{old => new}" or "{old => new}" or "old => new"
      const braceMatch = rest.match(/^(.*)\{(.+?) => (.+?)\}(.*)$/);
      if (braceMatch) {
        oldPath = `${braceMatch[1]}${braceMatch[2]}${braceMatch[4]}`;
        filePath = `${braceMatch[1]}${braceMatch[3]}${braceMatch[4]}`;
      } else if (rest.includes(' => ')) {
        const [a, b] = rest.split(' => ');
        oldPath = a.trim();
        filePath = b.trim();
      }
    }

    const mapped = ['M', 'A', 'D', 'R'].includes(code) ? code : 'M';
    files.push({
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status: mapped,
      staged: false,
      additions: 0,
      deletions: 0,
    });
  }
  return files;
}

function parsePerFileStatsFromGitDiff(rawDiff) {
  const map = new Map();
  if (!rawDiff) return map;

  let currentFile = null;
  let oldFile = null;
  let inHunk = false;
  for (const line of rawDiff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      oldFile = null;
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      currentFile = m ? m[2] : null;
      if (currentFile && !map.has(currentFile)) {
        map.set(currentFile, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (line.startsWith('--- a/')) {
      oldFile = line.slice(6);
      continue;
    }
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6);
      if (currentFile && !map.has(currentFile)) {
        map.set(currentFile, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (line === '+++ /dev/null' && oldFile) {
      currentFile = oldFile;
      if (!map.has(currentFile)) {
        map.set(currentFile, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (line.startsWith('@@ ')) {
      inHunk = true;
      continue;
    }
    if (!inHunk || !currentFile) continue;
    if (line.startsWith('+')) {
      map.get(currentFile).additions += 1;
    } else if (line.startsWith('-')) {
      map.get(currentFile).deletions += 1;
    }
  }
  return map;
}

async function getJjDiffSummary(repoRoot, { ref, limit }) {
  let commits = [];
  try {
    const { stdout } = await runJj(repoRoot, [
      'log',
      '-n',
      String(limit),
      '-r',
      'ancestors(@) ~ root()',
      '--no-graph',
      '-T',
      'commit_id ++ "\\x1f" ++ change_id.short(8) ++ "\\x1f" ++ description.first_line() ++ "\\x1f" ++ author.name() ++ "\\x1f" ++ committer.timestamp().format("%Y-%m-%dT%H:%M:%S%:z") ++ "\\x1f" ++ if(current_working_copy, "1", "0") ++ "\\n"',
    ]);
    commits = stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [id, shortId, message, author, date, isWc] = line.split('\x1f');
        return {
          id: id || '',
          shortId: shortId || (id ? id.slice(0, 8) : ''),
          message: message || '',
          author: author || '',
          date: date || '',
          isWorkingCopy: isWc === '1',
        };
      });
  } catch {
    commits = [];
  }

  let branch = null;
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
      .find(Boolean);
    branch = found || (commits[0]?.shortId ?? null);
  } catch {
    branch = commits[0]?.shortId ?? null;
  }

  const targetRev = ref || '@';
  let currentRef = commits[0]?.id ?? null;
  if (ref) {
    try {
      const { stdout } = await runJj(repoRoot, [
        'log',
        '-n',
        '1',
        '-r',
        ref,
        '--no-graph',
        '-T',
        'commit_id',
      ]);
      currentRef = stdout.trim() || ref;
    } catch {
      throw createHttpError(404, `Revision not found: ${ref}`);
    }
  }

  const { stdout: summaryOut } = await runJj(repoRoot, ['diff', '-r', targetRev, '--summary']);
  const files = parseJjSummaryLines(summaryOut);

  if (files.length > 0) {
    try {
      const { stdout: gitDiffOut } = await runJj(repoRoot, ['diff', '-r', targetRev, '--git']);
      const statsMap = parsePerFileStatsFromGitDiff(gitDiffOut);
      for (const f of files) {
        const st = statsMap.get(f.path);
        if (st) {
          f.additions = st.additions;
          f.deletions = st.deletions;
        }
      }
    } catch {
      // Fallback: leave additions/deletions as 0 if diff exceeds maxBuffer
    }
  }

  return {
    repoRoot,
    vcs: 'jj',
    branch,
    currentRef,
    mode: ref ? 'commit' : 'working',
    files,
    commits,
  };
}

export async function getDiffSummary(
  requestedPath,
  { ref = '', limit = 25, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: true });
  const validatedRef = validateRef(ref);
  const clampedLimit = Math.max(
    1,
    Math.min(100, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 25)
  );

  let st;
  try {
    st = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `Path not found: ${resolved}`);
  }
  const startDir = st.isDirectory() ? resolved : path.dirname(resolved);
  const { repoRoot, vcs } = await detectVcsRepo(startDir, { rootJail });

  if (!repoRoot || !vcs) {
    return {
      repoRoot: null,
      vcs: null,
      branch: null,
      currentRef: null,
      mode: 'working',
      files: [],
      commits: [],
    };
  }

  if (vcs === 'git') {
    return getGitDiffSummary(repoRoot, { ref: validatedRef, limit: clampedLimit });
  }
  return getJjDiffSummary(repoRoot, { ref: validatedRef, limit: clampedLimit });
}

async function synthesizeUntrackedFileDiff(repoRoot, relPosix, absPath) {
  const realRoot = await fs.realpath(repoRoot);
  let realTarget;
  try {
    realTarget = await fs.realpath(absPath);
  } catch (err) {
    throw mapFsError(err, `File not found: ${relPosix}`);
  }
  const relCheck = path.relative(realRoot, realTarget);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw createHttpError(400, 'Invalid file path: symlink target escapes repository root');
  }

  const st = await fs.stat(realTarget);
  if (!st.isFile()) {
    return {
      status: '?',
      isBinary: false,
      truncated: false,
      additions: 0,
      deletions: 0,
      rawDiff: '',
      hunks: [],
    };
  }

  const bytesToRead = Math.min(st.size, MAX_DIFF_BYTES);
  let buf = Buffer.alloc(0);
  if (bytesToRead > 0) {
    const fh = await fs.open(realTarget, 'r');
    try {
      const target = Buffer.allocUnsafe(bytesToRead);
      let totalRead = 0;
      while (totalRead < bytesToRead) {
        const { bytesRead } = await fh.read(target, totalRead, bytesToRead - totalRead, totalRead);
        if (bytesRead === 0) break;
        totalRead += bytesRead;
      }
      buf = totalRead === bytesToRead ? target : target.subarray(0, totalRead);
    } finally {
      await fh.close().catch(() => {});
    }
  }

  if (isBinaryBuffer(buf)) {
    return {
      status: '?',
      isBinary: true,
      truncated: false,
      additions: 0,
      deletions: 0,
      rawDiff: `diff --git a/${relPosix} b/${relPosix}\nnew file mode 100644\nBinary files /dev/null and b/${relPosix} differ\n`,
      hunks: [],
    };
  }

  const truncated = st.size > MAX_DIFF_BYTES;
  const content = buf.toString('utf8');
  if (!content) {
    return {
      status: '?',
      isBinary: false,
      truncated,
      additions: 0,
      deletions: 0,
      rawDiff: `diff --git a/${relPosix} b/${relPosix}\nnew file mode 100644\n`,
      hunks: [],
    };
  }

  const hasTrailingNewline = content.endsWith('\n');
  const textLines = content.split('\n');
  if (hasTrailingNewline) {
    textLines.pop();
  }

  const headerLines = [
    `diff --git a/${relPosix} b/${relPosix}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPosix}`,
    `@@ -0,0 +1,${textLines.length} @@`,
  ];
  const bodyLines = textLines.map((l) => `+${l}`);
  if (!hasTrailingNewline) {
    bodyLines.push('\\ No newline at end of file');
  }
  const rawDiff = `${headerLines.join('\n')}\n${bodyLines.join('\n')}\n`;
  const parsed = parseUnifiedDiff(rawDiff);

  return {
    status: '?',
    isBinary: false,
    truncated,
    additions: parsed.additions,
    deletions: 0,
    rawDiff,
    hunks: parsed.hunks,
  };
}

export async function getFileDiff(
  requestedPath,
  { file, ref = '', context = 3, scope = 'all', rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: true });
  const validatedRef = validateRef(ref);
  const clampedContext = Math.max(
    0,
    Math.min(20, Number.isFinite(Number(context)) ? Math.floor(Number(context)) : 3)
  );
  const normalizedScope =
    scope === undefined || scope === null || scope === '' ? 'all' : String(scope).trim().toLowerCase();
  if (!['all', 'staged', 'unstaged'].includes(normalizedScope)) {
    throw createHttpError(400, `Invalid diff scope: ${scope}`);
  }

  let st;
  try {
    st = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `Path not found: ${resolved}`);
  }
  const startDir = st.isDirectory() ? resolved : path.dirname(resolved);
  const { repoRoot, vcs } = await detectVcsRepo(startDir, { rootJail });

  if (!repoRoot || !vcs) {
    throw createHttpError(400, 'Directory is not inside a git or jj repository');
  }

  const { absPath, relPosix } = resolveRepoFile(repoRoot, file);

  if (vcs === 'git') {
    if (validatedRef) {
      let resolvedRef;
      try {
        const { stdout } = await runGit(repoRoot, [
          'rev-parse',
          '--verify',
          '--end-of-options',
          `${validatedRef}^{commit}`,
        ]);
        resolvedRef = stdout.trim();
      } catch {
        throw createHttpError(404, `Commit or revision not found: ${validatedRef}`);
      }

      // Check if this file was renamed in the commit so git -M produces a clean rename diff
      let pathSpecs = [relPosix];
      let knownStatus = null;
      try {
        const { stdout: nsOut } = await runGit(repoRoot, [
          'diff-tree',
          '--no-commit-id',
          '--name-status',
          '-r',
          '-M',
          '--root',
          '-m',
          '--first-parent',
          '-z',
          resolvedRef,
        ]);
        const match = parseGitNameStatusZ(nsOut).find((entry) => entry.path === relPosix);
        if (match) {
          knownStatus = match.status;
          if (match.oldPath) {
            pathSpecs = [match.oldPath, relPosix];
          }
        }
      } catch {
        // ignore
      }

      let rawDiff = '';
      let truncated = false;
      try {
        const { stdout } = await runGit(repoRoot, [
          'show',
          '--format=',
          '-m',
          '--first-parent',
          '-M',
          `-U${clampedContext}`,
          resolvedRef,
          '--',
          ...pathSpecs,
        ]);
        const capped = truncateDiffOutput(stdout);
        rawDiff = capped.text;
        truncated = capped.truncated;
      } catch (err) {
        if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return {
            repoRoot,
            vcs: 'git',
            file: relPosix,
            ref: resolvedRef,
            status: knownStatus || 'M',
            isBinary: false,
            truncated: true,
            additions: 0,
            deletions: 0,
            rawDiff: '',
            hunks: [],
          };
        }
        throw err;
      }

      const parsed = parseUnifiedDiff(rawDiff);
      return {
        repoRoot,
        vcs: 'git',
        file: relPosix,
        ref: resolvedRef,
        status: knownStatus || parsed.detectedStatus || 'M',
        isBinary: parsed.isBinary,
        truncated,
        additions: parsed.additions,
        deletions: parsed.deletions,
        rawDiff,
        hunks: parsed.hunks,
      };
    }

    // Working tree mode (git)
    // Run full status (without pathspec) so renamed files retain their R status and oldPath
    const { stdout: statusOut } = await runGit(repoRoot, [
      'status',
      '--porcelain=v1',
      '-z',
      '-uall',
    ]);
    const statusEntries = parseGitStatusPorcelainZ(statusOut);
    const statusEntry = statusEntries.find((e) => e.path === relPosix) || null;

    if (statusEntry?.status === '?') {
      if (normalizedScope === 'staged') {
        return {
          repoRoot,
          vcs: 'git',
          file: relPosix,
          ref: null,
          status: '?',
          isBinary: false,
          truncated: false,
          additions: 0,
          deletions: 0,
          rawDiff: '',
          hunks: [],
        };
      }
      const synth = await synthesizeUntrackedFileDiff(repoRoot, relPosix, absPath);
      return {
        repoRoot,
        vcs: 'git',
        file: relPosix,
        ref: null,
        ...synth,
      };
    }

    const headSha = await getGitHasHead(repoRoot);
    let pathSpecs = [relPosix];
    if (statusEntry?.oldPath) {
      pathSpecs = [statusEntry.oldPath, relPosix];
    }

    let diffArgs;
    if (normalizedScope === 'staged') {
      diffArgs = ['diff', '--cached', '-M', `-U${clampedContext}`, '--', ...pathSpecs];
    } else if (normalizedScope === 'unstaged') {
      diffArgs = ['diff', '-M', `-U${clampedContext}`, '--', ...pathSpecs];
    } else {
      diffArgs = headSha
        ? ['diff', 'HEAD', '-M', `-U${clampedContext}`, '--', ...pathSpecs]
        : ['diff', '--cached', '-M', `-U${clampedContext}`, '--', ...pathSpecs];
    }

    let rawDiff = '';
    let truncated = false;
    try {
      const { stdout } = await runGit(repoRoot, diffArgs);
      const capped = truncateDiffOutput(stdout);
      rawDiff = capped.text;
      truncated = capped.truncated;
    } catch (err) {
      if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return {
          repoRoot,
          vcs: 'git',
          file: relPosix,
          ref: null,
          status: statusEntry?.status || 'M',
          isBinary: false,
          truncated: true,
          additions: 0,
          deletions: 0,
          rawDiff: '',
          hunks: [],
        };
      }
      throw err;
    }

    const parsed = parseUnifiedDiff(rawDiff);
    return {
      repoRoot,
      vcs: 'git',
      file: relPosix,
      ref: null,
      status: statusEntry?.status || parsed.detectedStatus || 'M',
      isBinary: parsed.isBinary,
      truncated,
      additions: parsed.additions,
      deletions: parsed.deletions,
      rawDiff,
      hunks: parsed.hunks,
    };
  }

  // Jujutsu mode
  const targetRev = validatedRef || '@';
  let resolvedRef = null;
  if (validatedRef) {
    try {
      const { stdout } = await runJj(repoRoot, [
        'log',
        '-n',
        '1',
        '-r',
        validatedRef,
        '--no-graph',
        '-T',
        'commit_id',
      ]);
      resolvedRef = stdout.trim() || validatedRef;
    } catch {
      throw createHttpError(404, `Revision not found: ${validatedRef}`);
    }
  }

  let rawDiff = '';
  let truncated = false;
  try {
    const { stdout } = await runJj(repoRoot, [
      'diff',
      '-r',
      targetRev,
      '--git',
      `--context=${clampedContext}`,
      '--',
      escapeJjFilesetPath(relPosix),
    ]);
    const capped = truncateDiffOutput(stdout);
    rawDiff = capped.text;
    truncated = capped.truncated;
  } catch (err) {
    if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return {
        repoRoot,
        vcs: 'jj',
        file: relPosix,
        ref: resolvedRef,
        status: 'M',
        isBinary: false,
        truncated: true,
        additions: 0,
        deletions: 0,
        rawDiff: '',
        hunks: [],
      };
    }
    throw err;
  }

  const parsed = parseUnifiedDiff(rawDiff);
  return {
    repoRoot,
    vcs: 'jj',
    file: relPosix,
    ref: resolvedRef,
    status: parsed.detectedStatus || 'M',
    isBinary: parsed.isBinary,
    truncated,
    additions: parsed.additions,
    deletions: parsed.deletions,
    rawDiff,
    hunks: parsed.hunks,
  };
}
