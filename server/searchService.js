import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveUserPath } from './filesService.js';

const execFile = promisify(execFileCb);

const MAX_QUERY_LENGTH = 300;
const MAX_GLOB_LENGTH = 200;
const DEFAULT_MAX_RESULTS = 200;
const MAX_RESULTS_CAP = 1000;
const MAX_MATCHES_PER_FILE = 50;
const MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
const BINARY_SNIFF_BYTES = 8192;
const MAX_LINE_TEXT_CHARS = 500;
const RG_TIMEOUT_MS = 15_000;
const RG_MAX_BUFFER = 16 * 1024 * 1024;
const NODE_SCAN_CONCURRENCY = 16;

const SKIPPED_DIRS = new Set(['.git', '.jj', 'node_modules', 'dist']);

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

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function validateGlob(glob) {
  if (glob === undefined || glob === null) return '';
  if (typeof glob !== 'string') {
    throw createHttpError(400, 'Glob must be a string');
  }
  const trimmed = glob.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_GLOB_LENGTH) {
    throw createHttpError(400, `Glob pattern exceeds maximum length of ${MAX_GLOB_LENGTH} characters`);
  }
  if (trimmed.startsWith('-')) {
    throw createHttpError(400, 'Invalid glob pattern: cannot start with "-"');
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw createHttpError(400, 'Invalid glob pattern');
  }
  return trimmed;
}

/**
 * Convert a glob pattern (compatible with rg -g semantics) to a predicate on POSIX relative paths.
 */
function compileGlobMatcher(glob) {
  if (!glob) return () => true;

  let pattern = glob;
  let negated = false;
  if (pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  }
  if (!pattern) return () => true;

  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  const matchAgainstFull = normalized.includes('/');

  // Expand simple single-level brace groups {a,b,c}
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const closeIdx = normalized.indexOf('}', i + 1);
      if (closeIdx !== -1) {
        const parts = normalized
          .slice(i + 1, closeIdx)
          .split(',')
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        regexStr += `(?:${parts.join('|')})`;
        i = closeIdx + 1;
        continue;
      }
      regexStr += '\\{';
      i += 1;
    } else if ('^$.|+()[]\\'.includes(ch)) {
      regexStr += `\\${ch}`;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';

  const re = new RegExp(regexStr);
  return (relPosix) => {
    const target = matchAgainstFull ? relPosix : path.posix.basename(relPosix);
    const matched = re.test(target);
    return negated ? !matched : matched;
  };
}

/**
 * Convert a UTF-8 byte offset inside a line string to a JS UTF-16 code unit index.
 */
function byteOffsetToCharIndex(lineStr, byteOffset) {
  if (byteOffset <= 0) return 0;
  const buf = Buffer.from(lineStr, 'utf8');
  if (byteOffset >= buf.length) return lineStr.length;
  return buf.subarray(0, byteOffset).toString('utf8').length;
}

/**
 * Clamp very long lines (e.g. minified bundles) to a readable window around the match,
 * adjusting matchStart and matchEnd relative to the returned text snippet.
 */
function formatMatchLine(rawLine, matchStart, matchEnd) {
  const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  const clampedStart = Math.max(0, Math.min(matchStart, cleanLine.length));
  const clampedEnd = Math.max(clampedStart, Math.min(matchEnd, cleanLine.length));
  const column = clampedStart + 1;

  if (cleanLine.length <= MAX_LINE_TEXT_CHARS) {
    return {
      column,
      text: cleanLine,
      matchStart: clampedStart,
      matchEnd: clampedEnd,
    };
  }

  const windowStart = Math.max(0, clampedStart - 120);
  const windowEnd = Math.min(cleanLine.length, windowStart + MAX_LINE_TEXT_CHARS);
  const sliced = cleanLine.slice(windowStart, windowEnd);
  const adjustedStart = clampedStart - windowStart;
  const adjustedEnd = Math.min(sliced.length, clampedEnd - windowStart);

  return {
    column,
    text: sliced,
    matchStart: adjustedStart,
    matchEnd: adjustedEnd,
  };
}

function parseRgJsonOutput(stdout, rootPath, maxResults) {
  const byFile = new Map();
  let totalMatches = 0;
  let truncated = false;

  if (!stdout) {
    return { totalMatches: 0, truncated: false, results: [] };
  }

  const lines = stdout.split('\n');
  for (const raw of lines) {
    if (!raw) continue;
    let evt;
    try {
      evt = JSON.parse(raw);
    } catch {
      continue;
    }
    if (evt.type !== 'match' || !evt.data) continue;

    const rawRel = evt.data.path?.text;
    const lineNum = evt.data.line_number;
    const lineTextRaw = evt.data.lines?.text;
    if (typeof rawRel !== 'string' || typeof lineNum !== 'number' || typeof lineTextRaw !== 'string') {
      continue;
    }

    if (totalMatches >= maxResults) {
      truncated = true;
      break;
    }

    const relPosix = rawRel.replace(/\\/g, '/').replace(/^\.\//, '');
    const absPath = path.resolve(rootPath, relPosix);
    const lineNoNl = lineTextRaw.replace(/\r?\n$/, '');

    const sub = Array.isArray(evt.data.submatches) && evt.data.submatches.length > 0
      ? evt.data.submatches[0]
      : null;

    const startChar = sub ? byteOffsetToCharIndex(lineNoNl, sub.start) : 0;
    const endChar = sub ? byteOffsetToCharIndex(lineNoNl, sub.end) : startChar;
    const formatted = formatMatchLine(lineNoNl, startChar, endChar);

    let fileEntry = byFile.get(relPosix);
    if (!fileEntry) {
      fileEntry = {
        path: absPath,
        relativePath: relPosix,
        matches: [],
      };
      byFile.set(relPosix, fileEntry);
    }

    if (fileEntry.matches.length >= MAX_MATCHES_PER_FILE) {
      continue;
    }

    fileEntry.matches.push({
      line: lineNum,
      column: formatted.column,
      text: formatted.text,
      matchStart: formatted.matchStart,
      matchEnd: formatted.matchEnd,
    });
    totalMatches += 1;
  }

  const results = Array.from(byFile.values()).sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath)
  );

  return { totalMatches, truncated, results };
}

async function searchWithRipgrep(rootPath, { query, isRegex, caseSensitive, glob, maxResults }) {
  const args = [
    '--json',
    '--line-number',
    '--column',
    '--max-count',
    String(MAX_MATCHES_PER_FILE),
    '--max-filesize',
    '1M',
    '--glob',
    '!.git/**',
    '--glob',
    '!.jj/**',
    '--glob',
    '!node_modules/**',
    '--glob',
    '!dist/**',
  ];

  if (!isRegex) {
    args.push('--fixed-strings');
  }
  if (!caseSensitive) {
    args.push('-i');
  } else {
    args.push('--case-sensitive');
  }
  if (glob) {
    args.push('-g', glob);
  }

  // Always separate options from pattern with `--`
  args.push('--', query, '.');

  try {
    const { stdout } = await execFile('rg', args, {
      cwd: rootPath,
      encoding: 'utf8',
      timeout: RG_TIMEOUT_MS,
      maxBuffer: RG_MAX_BUFFER,
      env: {
        ...process.env,
        LC_ALL: 'C',
      },
    });
    const parsed = parseRgJsonOutput(stdout, rootPath, maxResults);
    return {
      rootPath,
      engine: 'rg',
      query,
      ...parsed,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return null; // Signal caller to fall back to Node scanner
    }
    if (err?.code === 1) {
      // rg exits 1 when there are zero matches
      return {
        rootPath,
        engine: 'rg',
        query,
        totalMatches: 0,
        truncated: false,
        results: [],
      };
    }
    if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && typeof err.stdout === 'string') {
      const parsed = parseRgJsonOutput(err.stdout, rootPath, maxResults);
      return {
        rootPath,
        engine: 'rg',
        query,
        totalMatches: parsed.totalMatches,
        truncated: true,
        results: parsed.results,
      };
    }
    if (err?.code === 2) {
      if (typeof err.stdout === 'string' && err.stdout.trim()) {
        // Partial permission errors in subdirectories while other matches succeeded
        const parsed = parseRgJsonOutput(err.stdout, rootPath, maxResults);
        return {
          rootPath,
          engine: 'rg',
          query,
          ...parsed,
        };
      }
      const stderrMsg = typeof err.stderr === 'string' ? err.stderr.trim() : '';
      if (isRegex && /regex parse error/i.test(stderrMsg)) {
        throw createHttpError(400, `Invalid regular expression: ${stderrMsg}`);
      }
      if (stderrMsg) {
        throw createHttpError(400, stderrMsg);
      }
    }
    throw err;
  }
}

function createLineMatcher(query, { isRegex, caseSensitive }) {
  if (isRegex) {
    const flags = caseSensitive ? '' : 'i';
    const regex = new RegExp(query, flags);
    return (line) => {
      const m = regex.exec(line);
      if (!m) return null;
      return {
        start: m.index,
        end: m.index + m[0].length,
      };
    };
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  return (line) => {
    const haystack = caseSensitive ? line : line.toLowerCase();
    const idx = haystack.indexOf(needle);
    if (idx === -1) return null;
    return {
      start: idx,
      end: idx + needle.length,
    };
  };
}

async function collectCandidateFiles(rootPath, globMatcher) {
  const files = [];
  const stack = [{ absDir: rootPath, relDir: '' }];

  while (stack.length > 0) {
    const { absDir, relDir } = stack.pop();
    let dirents;
    try {
      dirents = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // Push in reverse sorted order so LIFO stack traverses deterministically
    dirents.sort((a, b) => b.name.localeCompare(a.name));

    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      const name = dirent.name;
      if (dirent.isDirectory()) {
        if (SKIPPED_DIRS.has(name)) continue;
        stack.push({
          absDir: path.join(absDir, name),
          relDir: relDir ? `${relDir}/${name}` : name,
        });
      } else if (dirent.isFile()) {
        const relPosix = relDir ? `${relDir}/${name}` : name;
        if (!globMatcher(relPosix)) continue;
        files.push({
          absPath: path.join(absDir, name),
          relPosix,
        });
      }
    }
  }

  return files;
}

async function scanSingleFile(fileInfo, matchLine) {
  let st;
  try {
    st = await fs.stat(fileInfo.absPath);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) {
    return null;
  }

  let buf;
  try {
    buf = await fs.readFile(fileInfo.absPath);
  } catch {
    return null;
  }
  if (isBinaryBuffer(buf)) {
    return null;
  }

  const content = buf.toString('utf8');
  const lines = content.split('\n');
  const matches = [];
  let hitFileCap = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const hit = matchLine(cleanLine);
    if (!hit) continue;

    if (matches.length >= MAX_MATCHES_PER_FILE) {
      hitFileCap = true;
      break;
    }

    const formatted = formatMatchLine(cleanLine, hit.start, hit.end);
    matches.push({
      line: i + 1,
      column: formatted.column,
      text: formatted.text,
      matchStart: formatted.matchStart,
      matchEnd: formatted.matchEnd,
    });
  }

  if (matches.length === 0) return null;
  return {
    path: fileInfo.absPath,
    relativePath: fileInfo.relPosix,
    matches,
    hitFileCap,
  };
}

async function searchWithNodeFallback(rootPath, { query, isRegex, caseSensitive, glob, maxResults }) {
  const globMatcher = compileGlobMatcher(glob);
  const matchLine = createLineMatcher(query, { isRegex, caseSensitive });
  const candidateFiles = await collectCandidateFiles(rootPath, globMatcher);

  const results = [];
  let totalMatches = 0;
  let truncated = false;

  for (let i = 0; i < candidateFiles.length; i += NODE_SCAN_CONCURRENCY) {
    if (truncated) break;

    const batch = candidateFiles.slice(i, i + NODE_SCAN_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((fileInfo) => scanSingleFile(fileInfo, matchLine))
    );

    for (const fileRes of batchResults) {
      if (!fileRes) continue;
      if (totalMatches >= maxResults) {
        truncated = true;
        break;
      }

      const remaining = maxResults - totalMatches;
      if (fileRes.matches.length > remaining) {
        results.push({
          path: fileRes.path,
          relativePath: fileRes.relativePath,
          matches: fileRes.matches.slice(0, remaining),
        });
        totalMatches += remaining;
        truncated = true;
        break;
      }

      results.push({
        path: fileRes.path,
        relativePath: fileRes.relativePath,
        matches: fileRes.matches,
      });
      totalMatches += fileRes.matches.length;
    }
  }

  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  return {
    rootPath,
    engine: 'node',
    query,
    totalMatches,
    truncated,
    results,
  };
}

export async function searchWorkspace(
  requestedPath,
  { query, isRegex = false, caseSensitive = false, glob = '', maxResults = DEFAULT_MAX_RESULTS } = {}
) {
  if (typeof query !== 'string' || query.length === 0) {
    throw createHttpError(400, 'Search query is required');
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw createHttpError(400, `Search query exceeds maximum length of ${MAX_QUERY_LENGTH} characters`);
  }
  if (query.includes('\0')) {
    throw createHttpError(400, 'Invalid search query');
  }

  const effectiveIsRegex = Boolean(isRegex);
  const effectiveCaseSensitive = Boolean(caseSensitive);
  if (effectiveIsRegex) {
    try {
      // Validate syntax up front regardless of engine
      new RegExp(query, effectiveCaseSensitive ? 'g' : 'gi');
    } catch (err) {
      throw createHttpError(400, `Invalid regular expression: ${err.message}`);
    }
  }

  const validatedGlob = validateGlob(glob);
  const clampedMaxResults = Math.max(
    1,
    Math.min(
      MAX_RESULTS_CAP,
      Number.isFinite(Number(maxResults)) ? Math.floor(Number(maxResults)) : DEFAULT_MAX_RESULTS
    )
  );

  const rootPath = resolveUserPath(requestedPath, { defaultToHome: true });
  let dirStat;
  try {
    dirStat = await fs.stat(rootPath);
  } catch (err) {
    throw mapFsError(err, `Directory not found: ${rootPath}`);
  }
  if (!dirStat.isDirectory()) {
    throw createHttpError(400, `Path is not a directory: ${rootPath}`);
  }

  const options = {
    query,
    isRegex: effectiveIsRegex,
    caseSensitive: effectiveCaseSensitive,
    glob: validatedGlob,
    maxResults: clampedMaxResults,
  };

  const rgResult = await searchWithRipgrep(rootPath, options);
  if (rgResult !== null) {
    return rgResult;
  }

  return searchWithNodeFallback(rootPath, options);
}
