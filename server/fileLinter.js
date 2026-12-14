import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inferLanguage } from './filesService.js';

const execFile = promisify(execFileCb);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const LINT_TIMEOUT_MS = 5_000;
const LINT_MAX_BUFFER = 2 * 1024 * 1024;

const DISALLOWED_BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.avif',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.wasm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.o',
  '.a',
  '.class',
  '.pyc',
  '.sqlite',
  '.db',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
]);

let cachedTypeScript = undefined;
function loadTypeScript() {
  if (cachedTypeScript !== undefined) return cachedTypeScript;
  const candidates = [
    'typescript',
    path.resolve(__dirname, '../client/node_modules/typescript/lib/typescript.js'),
  ];
  for (const candidate of candidates) {
    try {
      cachedTypeScript = require(candidate);
      return cachedTypeScript;
    } catch {
      // try next candidate
    }
  }
  cachedTypeScript = null;
  return null;
}

function lineColFromOffset(text, offset) {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl };
}

async function withTempFile(ext, content, fn) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tgui-lint-'));
  const safeExt = ext && /^\.[a-z0-9]+$/i.test(ext) ? ext : '.txt';
  const tmpFile = path.join(tmpDir, `check${safeExt}`);
  try {
    await fs.writeFile(tmpFile, content, 'utf8');
    return await fn(tmpFile);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runLinterExec(cmd, args) {
  return execFile(cmd, args, {
    encoding: 'utf8',
    timeout: LINT_TIMEOUT_MS,
    maxBuffer: LINT_MAX_BUFFER,
    env: {
      ...process.env,
      LC_ALL: 'C',
    },
  });
}

function lintJson(content, language) {
  try {
    JSON.parse(content);
    return {
      ok: true,
      allowedFormat: true,
      validator: 'json',
      language,
      errors: [],
      warnings: [],
    };
  } catch (err) {
    const rawMsg = String(err?.message || 'Invalid JSON');
    let line = null;
    let column = null;

    const lineColMatch = rawMsg.match(/\(line\s+(\d+)\s+column\s+(\d+)\)/i);
    if (lineColMatch) {
      line = Number(lineColMatch[1]);
      column = Number(lineColMatch[2]);
    } else {
      const posMatch = rawMsg.match(/position\s+(\d+)/i);
      if (posMatch) {
        const lc = lineColFromOffset(content, Number(posMatch[1]));
        line = lc.line;
        column = lc.column;
      }
    }

    return {
      ok: false,
      allowedFormat: true,
      validator: 'json',
      language,
      errors: [{ line, column, message: rawMsg, severity: 'error' }],
      warnings: [],
    };
  }
}

async function lintJsWithNode(ext, content, language) {
  const runCheck = async (targetExt) =>
    withTempFile(targetExt, content, async (tmpFile) => {
      try {
        await runLinterExec(process.execPath, ['--check', tmpFile]);
        return { ok: true, stderr: '' };
      } catch (err) {
        const stderr = String(err?.stderr || err?.message || '');
        return { ok: false, stderr };
      }
    });

  let result = await runCheck(ext);
  // Fallback to .mjs if an older Node runtime rejected ESM import/export in a .js temp file
  if (
    !result.ok &&
    ext === '.js' &&
    /Cannot use import statement outside a module|Unexpected token 'export'/i.test(result.stderr)
  ) {
    result = await runCheck('.mjs');
  }

  if (result.ok) {
    return {
      ok: true,
      allowedFormat: true,
      validator: 'node-check',
      language,
      errors: [],
      warnings: [],
    };
  }

  const lines = result.stderr.split('\n');
  let line = null;
  let column = null;
  let message = 'JavaScript syntax error';

  const firstLineMatch = lines[0]?.match(/:(\d+)\s*$/);
  if (firstLineMatch) {
    line = Number(firstLineMatch[1]);
  }
  const caretLine = lines.find((l) => /^\s*\^+\s*$/.test(l));
  if (caretLine) {
    column = caretLine.indexOf('^') + 1;
  }
  const syntaxLine = lines.find((l) => /^\w*Error:/.test(l.trim()));
  if (syntaxLine) {
    message = syntaxLine.trim();
  } else if (lines[0]?.trim()) {
    message = lines[0].trim();
  }

  return {
    ok: false,
    allowedFormat: true,
    validator: 'node-check',
    language,
    errors: [{ line, column, message, severity: 'error' }],
    warnings: [],
  };
}

function lintTypeScript(filePath, ext, content, language) {
  const ts = loadTypeScript();
  if (!ts) {
    return {
      ok: true,
      allowedFormat: true,
      validator: 'text',
      language,
      errors: [],
      warnings: [
        {
          line: null,
          column: null,
          message: 'TypeScript parser unavailable; skipped syntax check',
          severity: 'warning',
        },
      ],
    };
  }

  let scriptKind = ts.ScriptKind.TS;
  if (ext === '.tsx') scriptKind = ts.ScriptKind.TSX;
  else if (ext === '.jsx') scriptKind = ts.ScriptKind.JSX;

  const sf = ts.createSourceFile(
    path.basename(filePath) || `file${ext}`,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  const diagnostics = Array.isArray(sf.parseDiagnostics) ? sf.parseDiagnostics : [];

  if (diagnostics.length === 0) {
    return {
      ok: true,
      allowedFormat: true,
      validator: 'typescript',
      language,
      errors: [],
      warnings: [],
    };
  }

  const errors = diagnostics.slice(0, 20).map((d) => {
    const pos = typeof d.start === 'number' ? d.start : 0;
    const lc = sf.getLineAndCharacterOfPosition(pos);
    return {
      line: lc.line + 1,
      column: lc.character + 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
      severity: 'error',
    };
  });

  return {
    ok: false,
    allowedFormat: true,
    validator: 'typescript',
    language,
    errors,
    warnings: [],
  };
}

async function lintBash(ext, content, language) {
  return withTempFile(ext, content, async (tmpFile) => {
    try {
      await runLinterExec('bash', ['-n', tmpFile]);
      return {
        ok: true,
        allowedFormat: true,
        validator: 'bash',
        language,
        errors: [],
        warnings: [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: true,
          allowedFormat: true,
          validator: 'text',
          language,
          errors: [],
          warnings: [{ line: null, column: null, message: 'bash not available for syntax check', severity: 'warning' }],
        };
      }
      const stderr = String(err?.stderr || err?.message || '').trim();
      const errors = [];
      for (const rawLine of stderr.split('\n')) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        const m = trimmed.match(/line\s+(\d+):\s*(.+)$/);
        if (m) {
          errors.push({ line: Number(m[1]), column: null, message: m[2].trim(), severity: 'error' });
        } else {
          errors.push({
            line: null,
            column: null,
            message: trimmed.replace(tmpFile, path.basename(tmpFile)),
            severity: 'error',
          });
        }
      }
      if (errors.length === 0) {
        errors.push({ line: null, column: null, message: 'Shell syntax error', severity: 'error' });
      }
      return {
        ok: false,
        allowedFormat: true,
        validator: 'bash',
        language,
        errors: errors.slice(0, 20),
        warnings: [],
      };
    }
  });
}

async function lintPython(content, language) {
  return withTempFile('.py', content, async (tmpFile) => {
    try {
      await runLinterExec('python3', ['-m', 'py_compile', tmpFile]);
      return {
        ok: true,
        allowedFormat: true,
        validator: 'python3',
        language,
        errors: [],
        warnings: [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: true,
          allowedFormat: true,
          validator: 'text',
          language,
          errors: [],
          warnings: [{ line: null, column: null, message: 'python3 not available for syntax check', severity: 'warning' }],
        };
      }
      const stderr = String(err?.stderr || err?.message || '').trim();
      let line = null;
      let column = null;
      const lineMatch = stderr.match(/line\s+(\d+)/i);
      if (lineMatch) line = Number(lineMatch[1]);
      const caretLine = stderr.split('\n').find((l) => /^\s*\^+\s*$/.test(l));
      if (caretLine) column = caretLine.indexOf('^') + 1;
      const errLine =
        stderr
          .split('\n')
          .map((l) => l.trim())
          .reverse()
          .find((l) => /Error:|Sorry:/i.test(l)) || stderr.split('\n')[0] || 'Python syntax error';
      return {
        ok: false,
        allowedFormat: true,
        validator: 'python3',
        language,
        errors: [{ line, column, message: errLine.replaceAll(tmpFile, 'file.py'), severity: 'error' }],
        warnings: [],
      };
    }
  });
}

async function lintToml(content, language) {
  return withTempFile('.toml', content, async (tmpFile) => {
    const script =
      'import tomllib, sys; tomllib.loads(open(sys.argv[1], encoding="utf-8").read())';
    try {
      await runLinterExec('python3', ['-c', script, tmpFile]);
      return {
        ok: true,
        allowedFormat: true,
        validator: 'toml',
        language,
        errors: [],
        warnings: [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: true,
          allowedFormat: true,
          validator: 'text',
          language,
          errors: [],
          warnings: [{ line: null, column: null, message: 'python3 not available for TOML check', severity: 'warning' }],
        };
      }
      const stderr = String(err?.stderr || err?.message || '').trim();
      let line = null;
      let column = null;
      const lcMatch = stderr.match(/at line\s+(\d+),\s*column\s+(\d+)/i);
      if (lcMatch) {
        line = Number(lcMatch[1]);
        column = Number(lcMatch[2]);
      }
      const msgLine =
        stderr
          .split('\n')
          .map((l) => l.trim())
          .reverse()
          .find((l) => /TOMLDecodeError:|Error:/i.test(l)) || 'Invalid TOML syntax';
      return {
        ok: false,
        allowedFormat: true,
        validator: 'toml',
        language,
        errors: [{ line, column, message: msgLine, severity: 'error' }],
        warnings: [],
      };
    }
  });
}

function lintYamlBuiltin(content, language) {
  const lines = content.split('\n');
  const errors = [];
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    if (/^\t+/.test(raw)) {
      errors.push({
        line: lineNum,
        column: 1,
        message: 'YAML indentation must use spaces, not tabs',
        severity: 'error',
      });
    }

    // Track quotes & flow brackets outside comments
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c];
      if (inDouble) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inDouble = false;
        }
        continue;
      }
      if (inSingle) {
        if (ch === "'") {
          if (raw[c + 1] === "'") {
            c += 1;
          } else {
            inSingle = false;
          }
        }
        continue;
      }
      if (ch === '#' && (c === 0 || /\s/.test(raw[c - 1]))) {
        break;
      }
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}') {
        braceDepth -= 1;
        if (braceDepth < 0) {
          errors.push({ line: lineNum, column: c + 1, message: 'Unexpected closing "}" in YAML', severity: 'error' });
          braceDepth = 0;
        }
      } else if (ch === '[') bracketDepth += 1;
      else if (ch === ']') {
        bracketDepth -= 1;
        if (bracketDepth < 0) {
          errors.push({ line: lineNum, column: c + 1, message: 'Unexpected closing "]" in YAML', severity: 'error' });
          bracketDepth = 0;
        }
      }
    }

    if (inSingle || inDouble) {
      errors.push({
        line: lineNum,
        column: raw.length,
        message: `Unclosed ${inDouble ? 'double' : 'single'} quote in YAML`,
        severity: 'error',
      });
    }
  }

  if (braceDepth > 0) {
    errors.push({ line: lines.length, column: null, message: 'Unclosed "{" flow mapping in YAML', severity: 'error' });
  }
  if (bracketDepth > 0) {
    errors.push({ line: lines.length, column: null, message: 'Unclosed "[" flow sequence in YAML', severity: 'error' });
  }

  return {
    ok: errors.length === 0,
    allowedFormat: true,
    validator: 'yaml-structural',
    language,
    errors: errors.slice(0, 20),
    warnings: [],
  };
}

async function lintYaml(content, language) {
  return withTempFile('.yaml', content, async (tmpFile) => {
    const script = [
      'import json, sys',
      'try:',
      '    import yaml',
      'except ImportError:',
      '    print(json.dumps({"missing": True}))',
      '    sys.exit(0)',
      'try:',
      '    list(yaml.safe_load_all(open(sys.argv[1], encoding="utf-8").read()))',
      '    print(json.dumps({"ok": True}))',
      'except yaml.YAMLError as e:',
      '    mark = getattr(e, "problem_mark", None)',
      '    print(json.dumps({"ok": False, "line": (mark.line + 1) if mark else None, "column": (mark.column + 1) if mark else None, "message": getattr(e, "problem", None) or str(e)}))',
    ].join('\n');

    try {
      const { stdout } = await runLinterExec('python3', ['-c', script, tmpFile]);
      const parsed = JSON.parse(stdout.trim());
      if (parsed.missing) {
        return lintYamlBuiltin(content, language);
      }
      if (parsed.ok) {
        return {
          ok: true,
          allowedFormat: true,
          validator: 'yaml',
          language,
          errors: [],
          warnings: [],
        };
      }
      return {
        ok: false,
        allowedFormat: true,
        validator: 'yaml',
        language,
        errors: [
          {
            line: parsed.line ?? null,
            column: parsed.column ?? null,
            message: parsed.message || 'Invalid YAML syntax',
            severity: 'error',
          },
        ],
        warnings: [],
      };
    } catch {
      return lintYamlBuiltin(content, language);
    }
  });
}

async function lintXmlOrSvg(ext, content, language) {
  return withTempFile(ext, content, async (tmpFile) => {
    const script = 'import xml.etree.ElementTree as ET, sys; ET.parse(sys.argv[1])';
    try {
      await runLinterExec('python3', ['-c', script, tmpFile]);
      return {
        ok: true,
        allowedFormat: true,
        validator: ext === '.svg' ? 'svg-xml' : 'xml',
        language,
        errors: [],
        warnings: [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: true,
          allowedFormat: true,
          validator: 'text',
          language,
          errors: [],
          warnings: [{ line: null, column: null, message: 'python3 not available for XML/SVG check', severity: 'warning' }],
        };
      }
      const stderr = String(err?.stderr || err?.message || '').trim();
      let line = null;
      let column = null;
      const lcMatch = stderr.match(/line\s+(\d+),\s*column\s+(\d+)/i);
      if (lcMatch) {
        line = Number(lcMatch[1]);
        column = Number(lcMatch[2]) + 1;
      }
      const msgLine =
        stderr
          .split('\n')
          .map((l) => l.trim())
          .reverse()
          .find((l) => /ParseError:|Error:/i.test(l)) || 'Invalid XML/SVG syntax';
      return {
        ok: false,
        allowedFormat: true,
        validator: ext === '.svg' ? 'svg-xml' : 'xml',
        language,
        errors: [{ line, column, message: msgLine, severity: 'error' }],
        warnings: [],
      };
    }
  });
}

function lintCss(content, language) {
  const errors = [];
  let line = 1;
  let column = 1;
  let inComment = false;
  let commentStart = null;
  let inString = null;
  let stringStart = null;
  const braceStack = [];

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];

    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        commentStart = null;
        i += 1;
        column += 2;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      continue;
    }

    if (inString) {
      if (ch === '\\') {
        if (next === '\n') {
          line += 1;
          column = 1;
        } else {
          column += 2;
        }
        i += 1;
        continue;
      }
      if (ch === '\n') {
        errors.push({
          line: stringStart.line,
          column: stringStart.column,
          message: `Unclosed CSS string (${inString})`,
          severity: 'error',
        });
        inString = null;
        stringStart = null;
        line += 1;
        column = 1;
        continue;
      }
      if (ch === inString) {
        inString = null;
        stringStart = null;
      }
      column += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inComment = true;
      commentStart = { line, column };
      i += 1;
      column += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
      stringStart = { line, column };
      column += 1;
      continue;
    }

    if (ch === '{') {
      braceStack.push({ line, column });
    } else if (ch === '}') {
      if (braceStack.length === 0) {
        errors.push({
          line,
          column,
          message: 'Unexpected closing "}" in CSS',
          severity: 'error',
        });
      } else {
        braceStack.pop();
      }
    }

    if (ch === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }

  if (inComment && commentStart) {
    errors.push({
      line: commentStart.line,
      column: commentStart.column,
      message: 'Unclosed CSS comment (missing "*/")',
      severity: 'error',
    });
  }
  if (inString && stringStart) {
    errors.push({
      line: stringStart.line,
      column: stringStart.column,
      message: `Unclosed CSS string (${inString})`,
      severity: 'error',
    });
  }
  for (const unclosed of braceStack) {
    errors.push({
      line: unclosed.line,
      column: unclosed.column,
      message: 'Unclosed CSS block "{" (missing "}")',
      severity: 'error',
    });
  }

  return {
    ok: errors.length === 0,
    allowedFormat: true,
    validator: 'css',
    language,
    errors: errors.slice(0, 20),
    warnings: [],
  };
}

export async function lintFileContent(filePath, content) {
  const safePath = typeof filePath === 'string' ? filePath.trim() : '';
  const baseName = path.basename(safePath);
  const ext = path.extname(baseName).toLowerCase();
  const language = inferLanguage(baseName || 'file.txt');

  if (ext && DISALLOWED_BINARY_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      allowedFormat: false,
      validator: 'format-check',
      language,
      errors: [
        {
          line: null,
          column: null,
          message: `File format (${ext}) is not allowed for text editing`,
          severity: 'error',
        },
      ],
      warnings: [],
    };
  }

  if (typeof content !== 'string') {
    return {
      ok: false,
      allowedFormat: false,
      validator: 'format-check',
      language,
      errors: [
        {
          line: null,
          column: null,
          message: 'File content must be a text string',
          severity: 'error',
        },
      ],
      warnings: [],
    };
  }

  if (content.includes('\0')) {
    return {
      ok: false,
      allowedFormat: false,
      validator: 'binary-check',
      language,
      errors: [
        {
          line: null,
          column: null,
          message: 'Binary content (NUL bytes) is not allowed for text editing',
          severity: 'error',
        },
      ],
      warnings: [],
    };
  }

  switch (ext) {
    case '.json':
      return lintJson(content, language);
    case '.js':
    case '.mjs':
    case '.cjs':
      return lintJsWithNode(ext, content, language);
    case '.ts':
    case '.mts':
    case '.cts':
    case '.tsx':
    case '.jsx':
      return lintTypeScript(safePath, ext, content, language);
    case '.sh':
    case '.bash':
      return lintBash(ext, content, language);
    case '.py':
      return lintPython(content, language);
    case '.toml':
      return lintToml(content, language);
    case '.yaml':
    case '.yml':
      return lintYaml(content, language);
    case '.xml':
    case '.svg':
      return lintXmlOrSvg(ext, content, language);
    case '.css':
      return lintCss(content, language);
    default:
      return {
        ok: true,
        allowedFormat: true,
        validator: 'text',
        language,
        errors: [],
        warnings: [],
      };
  }
}
