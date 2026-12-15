import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { lintFileContent } from './fileLinter.js';
import { parseUnifiedDiff, resolveJailedPath } from './filesService.js';

const execFile = promisify(execFileCb);

const MAX_WRITE_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_DIFF_SOURCE_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_RAW_PREVIEW_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_RAW_PREVIEW_LIMIT_BYTES = 25 * 1024 * 1024; // 25 MiB
const DEFAULT_TAIL_MAX_BYTES = 128 * 1024; // 128 KiB
const MAX_TAIL_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_TAIL_LINES = 300;
const MAX_TAIL_LINES = 10_000;
const BINARY_SNIFF_BYTES = 8192;
const DIFF_TIMEOUT_MS = 10_000;
const DIFF_MAX_BUFFER = 8 * 1024 * 1024;

const IMAGE_MIME_MAP = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
]);

const VIDEO_MIME_MAP = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.ogv', 'video/ogg'],
]);

const AUDIO_MIME_MAP = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.m4a', 'audio/mp4'],
  ['.flac', 'audio/flac'],
  ['.aac', 'audio/aac'],
  ['.opus', 'audio/opus'],
]);

function resolveRawMediaDescriptor(ext) {
  const normalized = String(ext || '').toLowerCase();
  if (IMAGE_MIME_MAP.has(normalized)) {
    return {
      kind: 'image',
      mimeType: IMAGE_MIME_MAP.get(normalized),
      isSvg: normalized === '.svg',
    };
  }
  if (VIDEO_MIME_MAP.has(normalized)) {
    return {
      kind: 'video',
      mimeType: VIDEO_MIME_MAP.get(normalized),
      isSvg: false,
    };
  }
  if (AUDIO_MIME_MAP.has(normalized)) {
    return {
      kind: 'audio',
      mimeType: AUDIO_MIME_MAP.get(normalized),
      isSvg: false,
    };
  }
  return null;
}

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
  if (err?.code === 'EISDIR') {
    return createHttpError(400, 'Path is a directory');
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

function countTextLines(content) {
  if (!content) return 0;
  const parts = content.split('\n');
  return content.endsWith('\n') ? parts.length - 1 : parts.length;
}

/**
 * Trim any incomplete trailing UTF-8 multibyte sequence when cutting a buffer at an arbitrary byte limit.
 */
function trimIncompleteTrailingUtf8(buf) {
  if (buf.length === 0) return buf;
  // Walk back at most 3 bytes to find the start of the last UTF-8 character
  let i = buf.length - 1;
  let contCount = 0;
  while (i >= 0 && contCount < 3 && (buf[i] & 0xc0) === 0x80) {
    contCount += 1;
    i -= 1;
  }
  if (i < 0) return buf;

  const lead = buf[i];
  let expectedLen = 1;
  if ((lead & 0x80) === 0x00) {
    expectedLen = 1;
  } else if ((lead & 0xe0) === 0xc0) {
    expectedLen = 2;
  } else if ((lead & 0xf0) === 0xe0) {
    expectedLen = 3;
  } else if ((lead & 0xf8) === 0xf0) {
    expectedLen = 4;
  } else {
    return buf;
  }

  const actualLen = buf.length - i;
  if (actualLen < expectedLen) {
    return buf.subarray(0, i);
  }
  return buf;
}

/**
 * Pure-JS unified diff fallback (Myers shortest edit script on lines).
 */
function buildUnifiedDiffFallback(oldText, newText, oldLabel, newLabel, contextLines = 3) {
  const splitLines = (text) => {
    if (!text) return { lines: [], hasTrailingNewline: true };
    const hasTrailingNewline = text.endsWith('\n');
    const lines = text.split('\n');
    if (hasTrailingNewline) lines.pop();
    return { lines, hasTrailingNewline };
  };

  const oldInfo = splitLines(oldText);
  const newInfo = splitLines(newText);
  const a = oldInfo.lines;
  const b = newInfo.lines;
  const n = a.length;
  const m = b.length;

  // Compute edit ops using Myers O((N+M)D) algorithm with fallback for huge diffs
  const maxD = Math.min(n + m, 4000);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  let ops = [];
  if (foundD !== -1) {
    let x = n;
    let y = m;
    for (let d = foundD; d > 0; d--) {
      const prevV = trace[d];
      const k = x - y;
      let prevK;
      if (k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1])) {
        prevK = k + 1;
      } else {
        prevK = k - 1;
      }
      const prevX = prevV[offset + prevK];
      const prevY = prevX - prevK;

      while (x > prevX && y > prevY) {
        ops.push({ type: 'eq', oldIdx: x - 1, newIdx: y - 1, text: a[x - 1] });
        x -= 1;
        y -= 1;
      }
      if (x === prevX) {
        ops.push({ type: 'add', oldIdx: x, newIdx: y - 1, text: b[y - 1] });
        y -= 1;
      } else {
        ops.push({ type: 'del', oldIdx: x - 1, newIdx: y, text: a[x - 1] });
        x -= 1;
      }
    }
    while (x > 0 && y > 0) {
      ops.push({ type: 'eq', oldIdx: x - 1, newIdx: y - 1, text: a[x - 1] });
      x -= 1;
      y -= 1;
    }
    ops.reverse();
  } else {
    // Simple full replacement when edit distance exceeds Myers cap
    ops = [
      ...a.map((text, idx) => ({ type: 'del', oldIdx: idx, newIdx: 0, text })),
      ...b.map((text, idx) => ({ type: 'add', oldIdx: n, newIdx: idx, text })),
    ];
  }

  // Check if there are any actual changes or trailing-newline changes
  const hasLineChanges = ops.some((op) => op.type !== 'eq');
  const newlineDiffers =
    n > 0 && m > 0 && oldInfo.hasTrailingNewline !== newInfo.hasTrailingNewline;
  if (!hasLineChanges && !newlineDiffers) {
    return '';
  }

  if (!hasLineChanges && newlineDiffers && ops.length > 0) {
    const last = ops.pop();
    ops.push({ type: 'del', oldIdx: last.oldIdx, newIdx: last.newIdx, text: last.text });
    ops.push({ type: 'add', oldIdx: last.oldIdx, newIdx: last.newIdx, text: last.text });
  }

  // Group change indices into hunks with contextLines
  const changeIndices = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== 'eq') changeIndices.push(i);
  }
  if (changeIndices.length === 0) return '';

  const ranges = [];
  let start = Math.max(0, changeIndices[0] - contextLines);
  let end = Math.min(ops.length - 1, changeIndices[0] + contextLines);
  for (let i = 1; i < changeIndices.length; i++) {
    const nextStart = Math.max(0, changeIndices[i] - contextLines);
    const nextEnd = Math.min(ops.length - 1, changeIndices[i] + contextLines);
    if (nextStart <= end + 1) {
      end = nextEnd;
    } else {
      ranges.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  ranges.push([start, end]);

  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];
  for (const [rStart, rEnd] of ranges) {
    let oldCount = 0;
    let newCount = 0;
    let oldStart = null;
    let newStart = null;
    const hunkBody = [];

    for (let i = rStart; i <= rEnd; i++) {
      const op = ops[i];
      if (op.type === 'eq') {
        if (oldStart === null) oldStart = op.oldIdx + 1;
        if (newStart === null) newStart = op.newIdx + 1;
        oldCount += 1;
        newCount += 1;
        hunkBody.push(` ${op.text}`);
        if (op.oldIdx === n - 1 && !oldInfo.hasTrailingNewline && !newInfo.hasTrailingNewline) {
          hunkBody.push('\\ No newline at end of file');
        }
      } else if (op.type === 'del') {
        if (oldStart === null) oldStart = op.oldIdx + 1;
        if (newStart === null) newStart = op.newIdx + 1;
        oldCount += 1;
        hunkBody.push(`-${op.text}`);
        if (op.oldIdx === n - 1 && !oldInfo.hasTrailingNewline) {
          hunkBody.push('\\ No newline at end of file');
        }
      } else if (op.type === 'add') {
        if (oldStart === null) oldStart = op.oldIdx + 1;
        if (newStart === null) newStart = op.newIdx + 1;
        newCount += 1;
        hunkBody.push(`+${op.text}`);
        if (op.newIdx === m - 1 && !newInfo.hasTrailingNewline) {
          hunkBody.push('\\ No newline at end of file');
        }
      }
    }

    const finalOldStart = oldCount === 0 ? Math.max(0, (oldStart ?? 1) - 1) : (oldStart ?? 1);
    const finalNewStart = newCount === 0 ? Math.max(0, (newStart ?? 1) - 1) : (newStart ?? 1);
    out.push(`@@ -${finalOldStart},${oldCount} +${finalNewStart},${newCount} @@`);
    out.push(...hunkBody);
  }

  return `${out.join('\n')}\n`;
}

export async function writeFileAtomic(
  requestedPath,
  content,
  { expectedMtimeMs, skipLint = false, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });

  if (typeof content !== 'string') {
    throw createHttpError(400, 'File content must be a string');
  }
  const contentBuf = Buffer.from(content, 'utf8');
  if (contentBuf.length > MAX_WRITE_BYTES) {
    throw createHttpError(413, `File content exceeds maximum size of ${MAX_WRITE_BYTES} bytes`);
  }

  const lint = await lintFileContent(resolved, content);
  if (!lint.allowedFormat) {
    const firstMsg = lint.errors[0]?.message || 'File format is not allowed for text editing';
    throw createHttpError(400, firstMsg, { lint });
  }
  if (!lint.ok && !skipLint) {
    const firstErr = lint.errors[0];
    const loc =
      firstErr?.line != null
        ? ` (line ${firstErr.line}${firstErr.column != null ? `:${firstErr.column}` : ''})`
        : '';
    const msg = firstErr?.message
      ? `Lint failed (${lint.validator})${loc}: ${firstErr.message}`
      : `Lint failed (${lint.validator})`;
    throw createHttpError(422, msg, { lint });
  }

  let parsedExpectedMtimeMs = null;
  if (expectedMtimeMs !== undefined && expectedMtimeMs !== null && expectedMtimeMs !== '') {
    const num = Number(expectedMtimeMs);
    if (!Number.isFinite(num) || num < 0) {
      throw createHttpError(400, 'Invalid expectedMtimeMs');
    }
    parsedExpectedMtimeMs = Math.floor(num);
  }

  const parentDir = path.dirname(resolved);
  let parentStat;
  try {
    parentStat = await fs.stat(parentDir);
  } catch (err) {
    throw mapFsError(err, `Parent directory not found: ${parentDir}`);
  }
  if (!parentStat.isDirectory()) {
    throw createHttpError(404, `Parent directory not found: ${parentDir}`);
  }

  let existingStat = null;
  try {
    existingStat = await fs.stat(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw mapFsError(err, `File not found: ${resolved}`);
    }
  }

  if (existingStat) {
    if (existingStat.isDirectory()) {
      throw createHttpError(400, `Path is a directory, not a file: ${resolved}`);
    }
    if (!existingStat.isFile()) {
      throw createHttpError(400, `Path is not a regular file: ${resolved}`);
    }
    if (parsedExpectedMtimeMs !== null) {
      const currentMtimeMs = Math.floor(existingStat.mtimeMs);
      if (Math.abs(currentMtimeMs - parsedExpectedMtimeMs) > 1) {
        throw createHttpError(409, 'File was modified on disk since it was loaded', {
          currentMtimeMs,
        });
      }
    }
  }

  const baseName = path.basename(resolved);
  const tempName = `.${baseName}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tempPath = path.join(parentDir, tempName);

  try {
    const mode = existingStat ? existingStat.mode & 0o7777 : 0o644;
    await fs.writeFile(tempPath, contentBuf, { mode });
    if (existingStat) {
      await fs.chmod(tempPath, mode);
    }
    await fs.rename(tempPath, resolved);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw mapFsError(err, `Failed to write file: ${resolved}`);
  }

  let newStat;
  try {
    newStat = await fs.stat(resolved);
  } catch (err) {
    throw mapFsError(err, `File not found after write: ${resolved}`);
  }

  return {
    path: resolved,
    size: newStat.size,
    mtime: newStat.mtime.toISOString(),
    mtimeMs: Math.floor(newStat.mtimeMs),
    lineCount: countTextLines(content),
    lint,
  };
}

export async function previewUnsavedDiff(requestedPath, newContent, { rootJail = null } = {}) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });

  if (typeof newContent !== 'string') {
    throw createHttpError(400, 'New content must be a string');
  }
  if (Buffer.byteLength(newContent, 'utf8') > MAX_WRITE_BYTES) {
    throw createHttpError(413, `Content exceeds maximum size of ${MAX_WRITE_BYTES} bytes`);
  }

  let currentContent = '';
  let existed = false;
  try {
    const st = await fs.stat(resolved);
    if (st.isDirectory()) {
      throw createHttpError(400, `Path is a directory, not a file: ${resolved}`);
    }
    if (!st.isFile()) {
      throw createHttpError(400, `Path is not a regular file: ${resolved}`);
    }
    if (st.size > MAX_DIFF_SOURCE_BYTES) {
      throw createHttpError(413, `Existing file exceeds diff size limit of ${MAX_DIFF_SOURCE_BYTES} bytes`);
    }
    const buf = await fs.readFile(resolved);
    if (isBinaryBuffer(buf)) {
      throw createHttpError(400, 'Cannot generate text diff for binary file');
    }
    currentContent = buf.toString('utf8');
    existed = true;
  } catch (err) {
    if (err?.statusCode) throw err;
    if (err?.code !== 'ENOENT') {
      throw mapFsError(err, `File not found: ${resolved}`);
    }
  }

  if (currentContent === newContent) {
    return {
      additions: 0,
      deletions: 0,
      rawDiff: '',
      hunks: [],
    };
  }

  const baseName = path.basename(resolved);
  const oldLabel = existed ? `a/${baseName}` : '/dev/null';
  const newLabel = `b/${baseName}`;

  let rawDiff = '';
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tgui-unsaved-diff-'));
  try {
    const oldPath = path.join(tmpDir, 'old');
    const newPath = path.join(tmpDir, 'new');
    await Promise.all([
      fs.writeFile(oldPath, currentContent, 'utf8'),
      fs.writeFile(newPath, newContent, 'utf8'),
    ]);

    try {
      const { stdout } = await execFile(
        'diff',
        ['-u', '--label', oldLabel, '--label', newLabel, '--', oldPath, newPath],
        {
          encoding: 'utf8',
          timeout: DIFF_TIMEOUT_MS,
          maxBuffer: DIFF_MAX_BUFFER,
          env: {
            ...process.env,
            LC_ALL: 'C',
          },
        }
      );
      rawDiff = stdout || '';
    } catch (err) {
      if (err?.code === 1 && typeof err.stdout === 'string') {
        // diff exits with status 1 when files differ
        rawDiff = err.stdout;
      } else if (err?.code === 'ENOENT') {
        rawDiff = buildUnifiedDiffFallback(currentContent, newContent, oldLabel, newLabel);
      } else {
        rawDiff = buildUnifiedDiffFallback(currentContent, newContent, oldLabel, newLabel);
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  const parsed = parseUnifiedDiff(rawDiff);
  return {
    additions: parsed.additions,
    deletions: parsed.deletions,
    rawDiff,
    hunks: parsed.hunks,
  };
}

export function parseHttpRange(rangeHeader, fileSize) {
  if (rangeHeader === undefined || rangeHeader === null) {
    return null;
  }
  const raw = Array.isArray(rangeHeader) ? rangeHeader[0] : String(rangeHeader);
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return { ok: false };
  }

  const unitMatch = /^bytes=(.+)$/i.exec(trimmed);
  if (!unitMatch) {
    return { ok: false };
  }

  const rangeSpec = unitMatch[1].trim();
  // Single byte-range only (multipart/byteranges is not supported)
  if (!rangeSpec || rangeSpec.includes(',')) {
    return { ok: false };
  }

  const partsMatch = /^(\d*)-(\d*)$/.exec(rangeSpec);
  if (!partsMatch) {
    return { ok: false };
  }

  const [, startStr, endStr] = partsMatch;
  if (!startStr && !endStr) {
    return { ok: false };
  }

  // Suffix range: bytes=-<suffixLength>
  if (!startStr) {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { ok: false };
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { ok: true, start, end: fileSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) {
    return { ok: false };
  }

  // Open-ended range: bytes=<start>-
  if (!endStr) {
    return { ok: true, start, end: fileSize - 1 };
  }

  // Explicit range: bytes=<start>-<end> (RFC 9110 clamps end to fileSize - 1)
  const requestedEnd = Number(endStr);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { ok: false };
  }

  return { ok: true, start, end: Math.min(requestedEnd, fileSize - 1) };
}

export async function getRawPreviewStreamInfo(
  requestedPath,
  { rootJail = null, maxImageBytes = DEFAULT_RAW_PREVIEW_MAX_BYTES, allowAnyFile = false } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });
  const ext = path.extname(resolved).toLowerCase();
  let descriptor = resolveRawMediaDescriptor(ext);
  if (!descriptor) {
    if (!allowAnyFile) {
      throw createHttpError(400, `Unsupported preview file extension: ${ext || '(none)'}`);
    }
    descriptor = {
      kind: 'download',
      mimeType: 'application/octet-stream',
      isSvg: false,
    };
  }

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

  if (descriptor.kind === 'image' && !allowAnyFile) {
    const effectiveMax = Math.max(
      1,
      Math.min(
        MAX_RAW_PREVIEW_LIMIT_BYTES,
        Number.isFinite(Number(maxImageBytes))
          ? Math.floor(Number(maxImageBytes))
          : DEFAULT_RAW_PREVIEW_MAX_BYTES
      )
    );
    if (st.size > effectiveMax) {
      throw createHttpError(413, `File exceeds preview size limit of ${effectiveMax} bytes`);
    }
  }

  let realPath = resolved;
  try {
    realPath = await fs.realpath(resolved);
  } catch (err) {
    throw mapFsError(err, `File not found: ${resolved}`);
  }

  return {
    path: realPath,
    name: path.basename(resolved),
    mimeType: descriptor.mimeType,
    kind: descriptor.kind,
    size: st.size,
    mtime: st.mtime.toISOString(),
    isSvg: descriptor.isSvg,
  };
}

export async function getRawPreviewFile(
  requestedPath,
  { maxBytes = DEFAULT_RAW_PREVIEW_MAX_BYTES, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });
  const ext = path.extname(resolved).toLowerCase();
  const mimeType = IMAGE_MIME_MAP.get(ext);
  if (!mimeType) {
    throw createHttpError(400, `Unsupported preview file extension: ${ext || '(none)'}`);
  }

  const effectiveMax = Math.max(
    1,
    Math.min(
      MAX_RAW_PREVIEW_LIMIT_BYTES,
      Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : DEFAULT_RAW_PREVIEW_MAX_BYTES
    )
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
  if (st.size > effectiveMax) {
    throw createHttpError(413, `File exceeds preview size limit of ${effectiveMax} bytes`);
  }

  let buffer;
  try {
    buffer = await fs.readFile(resolved);
  } catch (err) {
    throw mapFsError(err, `File not found: ${resolved}`);
  }

  return {
    path: resolved,
    mimeType,
    size: st.size,
    mtime: st.mtime.toISOString(),
    isSvg: ext === '.svg',
    buffer,
  };
}

async function readRange(filePath, startPos, length) {
  if (length <= 0) return Buffer.alloc(0);
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
    const target = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await fh.read(
        target,
        totalRead,
        length - totalRead,
        startPos + totalRead
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return totalRead === length ? target : target.subarray(0, totalRead);
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function trimToLastLines(text, maxLines) {
  if (!text) return { chunk: '', trimmed: false };
  const hasTrailingNewline = text.endsWith('\n');
  const rawParts = text.split('\n');
  if (hasTrailingNewline) rawParts.pop();

  if (rawParts.length <= maxLines) {
    return { chunk: text, trimmed: false };
  }
  const kept = rawParts.slice(rawParts.length - maxLines);
  return {
    chunk: kept.join('\n') + (hasTrailingNewline ? '\n' : ''),
    trimmed: true,
  };
}

export async function tailFile(
  requestedPath,
  { offset = null, maxBytes = DEFAULT_TAIL_MAX_BYTES, lines = DEFAULT_TAIL_LINES, rootJail = null } = {}
) {
  const resolved = await resolveJailedPath(requestedPath, rootJail, { defaultToHome: false });

  const effectiveMaxBytes = Math.max(
    1,
    Math.min(
      MAX_TAIL_BYTES,
      Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : DEFAULT_TAIL_MAX_BYTES
    )
  );
  const effectiveLines = Math.max(
    1,
    Math.min(
      MAX_TAIL_LINES,
      Number.isFinite(Number(lines)) ? Math.floor(Number(lines)) : DEFAULT_TAIL_LINES
    )
  );

  let parsedOffset = null;
  if (offset !== null && offset !== undefined && offset !== '') {
    const num = Number(offset);
    if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
      throw createHttpError(400, 'Invalid tail offset');
    }
    parsedOffset = num;
  }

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

  const size = st.size;
  const mtime = st.mtime.toISOString();

  // Sniff header for binary files when file is non-empty
  if (size > 0) {
    let headBuf;
    try {
      headBuf = await readRange(resolved, 0, Math.min(size, BINARY_SNIFF_BYTES));
    } catch (err) {
      throw mapFsError(err, `File not found: ${resolved}`);
    }
    if (isBinaryBuffer(headBuf)) {
      throw createHttpError(400, 'Cannot tail binary file', { isBinary: true });
    }
  }

  // Initial load or file truncated/rotated (size < offset)
  if (parsedOffset === null || size < parsedOffset) {
    const startPos = Math.max(0, size - effectiveMaxBytes);
    let buf;
    try {
      buf = await readRange(resolved, startPos, size - startPos);
    } catch (err) {
      throw mapFsError(err, `File not found: ${resolved}`);
    }
    if (isBinaryBuffer(buf)) {
      throw createHttpError(400, 'Cannot tail binary file', { isBinary: true });
    }

    let truncated = startPos > 0;
    let text = buf.toString('utf8');

    // If we started mid-file, drop the likely partial first line (up to first newline)
    if (startPos > 0) {
      const firstNl = text.indexOf('\n');
      if (firstNl !== -1 && firstNl + 1 < text.length) {
        text = text.slice(firstNl + 1);
      }
    }

    const trimmedRes = trimToLastLines(text, effectiveLines);
    if (trimmedRes.trimmed) {
      truncated = true;
    }

    return {
      path: resolved,
      size,
      mtime,
      offset: size,
      reset: true,
      truncated,
      chunk: trimmedRes.chunk,
    };
  }

  // Incremental load: unchanged
  if (size === parsedOffset) {
    return {
      path: resolved,
      size,
      mtime,
      offset: parsedOffset,
      reset: false,
      truncated: false,
      chunk: '',
    };
  }

  // Incremental load: appended bytes
  const remaining = size - parsedOffset;
  const bytesToRead = Math.min(remaining, effectiveMaxBytes);
  let buf;
  try {
    buf = await readRange(resolved, parsedOffset, bytesToRead);
  } catch (err) {
    throw mapFsError(err, `File not found: ${resolved}`);
  }
  if (isBinaryBuffer(buf)) {
    throw createHttpError(400, 'Cannot tail binary file', { isBinary: true });
  }

  const safeBuf = remaining > bytesToRead ? trimIncompleteTrailingUtf8(buf) : buf;
  const nextOffset = parsedOffset + safeBuf.length;
  const truncated = nextOffset < size;

  return {
    path: resolved,
    size,
    mtime,
    offset: nextOffset,
    reset: false,
    truncated,
    chunk: safeBuf.toString('utf8'),
  };
}
