import React from 'react';
import {
  Folder,
  File,
  FileCode2,
  FileJson,
  FileText,
  FileTerminal,
  Image,
  Film,
  Music,
  Link2,
  Database,
  Settings,
} from 'lucide-react';
import type { DiffFileStatus, FileEntryType } from '../../types';

export function getStatusBadgeMeta(status: DiffFileStatus): {
  label: string;
  title: string;
  className: string;
} {
  const normalized = (status || 'M').toUpperCase();
  switch (normalized) {
    case 'A':
      return {
        label: 'A',
        title: 'Added',
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
      };
    case 'D':
      return {
        label: 'D',
        title: 'Deleted',
        className: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
      };
    case 'R':
      return {
        label: 'R',
        title: 'Renamed',
        className: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
      };
    case '?':
      return {
        label: '?',
        title: 'Untracked',
        className: 'bg-violet-500/15 text-violet-300 border-violet-500/35',
      };
    case 'U':
      return {
        label: 'U',
        title: 'Unmerged / Conflict',
        className: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
      };
    case 'M':
    default:
      return {
        label: normalized.slice(0, 2) || 'M',
        title: 'Modified',
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
      };
  }
}

export function renderFileIcon(
  type: FileEntryType,
  ext: string,
  name: string,
  className = 'w-4 h-4 shrink-0'
): React.ReactNode {
  if (type === 'dir') {
    return <Folder className={`${className} text-[#3b9eff]`} />;
  }
  if (type === 'symlink') {
    return <Link2 className={`${className} text-violet-400`} />;
  }

  const lowerExt = (ext || '').toLowerCase().replace(/^\./, '');
  const lowerName = (name || '').toLowerCase();

  if (lowerExt === 'json' || lowerExt === 'jsonc') {
    return <FileJson className={`${className} text-amber-300`} />;
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].includes(lowerExt)) {
    return <Image className={`${className} text-pink-400`} />;
  }
  if (['mp4', 'm4v', 'webm', 'mov', 'ogv'].includes(lowerExt)) {
    return <Film className={`${className} text-sky-400`} />;
  }
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'].includes(lowerExt)) {
    return <Music className={`${className} text-emerald-400`} />;
  }
  if (['sh', 'bash', 'zsh', 'fish'].includes(lowerExt)) {
    return <FileTerminal className={`${className} text-emerald-400`} />;
  }
  if (['sql', 'db', 'sqlite'].includes(lowerExt)) {
    return <Database className={`${className} text-cyan-400`} />;
  }
  if (
    ['yaml', 'yml', 'toml', 'ini', 'env', 'conf', 'cfg'].includes(lowerExt) ||
    lowerName.startsWith('.env') ||
    lowerName === 'dockerfile' ||
    lowerName === 'makefile'
  ) {
    return <Settings className={`${className} text-slate-300`} />;
  }
  if (
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'mjs',
      'cjs',
      'py',
      'rs',
      'go',
      'c',
      'cpp',
      'h',
      'hpp',
      'java',
      'rb',
      'php',
      'html',
      'css',
      'scss',
      'vue',
      'svelte',
    ].includes(lowerExt)
  ) {
    return <FileCode2 className={`${className} text-sky-400`} />;
  }
  if (['md', 'mdx', 'txt', 'log', 'csv', 'rst'].includes(lowerExt)) {
    return <FileText className={`${className} text-slate-400`} />;
  }
  return <File className={`${className} text-slate-400`} />;
}

export function splitRelPath(relPath: string): { dir: string; base: string } {
  const idx = relPath.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: relPath };
  return {
    dir: relPath.slice(0, idx),
    base: relPath.slice(idx + 1),
  };
}

export function joinPaths(root: string, rel: string): string {
  const cleanRoot = root.replace(/\/+$/, '');
  const cleanRel = rel.replace(/^\/+/, '');
  if (!cleanRoot) return `/${cleanRel}`;
  if (!cleanRel) return cleanRoot;
  return `${cleanRoot}/${cleanRel}`;
}

export function relativeFromRoot(absPath: string, repoRoot: string | null): string | null {
  if (!repoRoot) return null;
  const normalizedRoot = repoRoot.replace(/\/+$/, '');
  if (absPath === normalizedRoot) return '';
  if (absPath.startsWith(`${normalizedRoot}/`)) {
    return absPath.slice(normalizedRoot.length + 1);
  }
  return null;
}

export function formatShortDate(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return String(raw).slice(0, 16);
  }
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function buildBreadcrumbs(dirPath: string): Array<{ label: string; path: string }> {
  if (!dirPath) return [];
  const isAbs = dirPath.startsWith('/');
  const parts = dirPath.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [];
  if (isAbs) {
    crumbs.push({ label: '/', path: '/' });
  }
  let acc = isAbs ? '' : '';
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

const CODE_KEYWORDS = new Set([
  'import',
  'export',
  'from',
  'default',
  'const',
  'let',
  'var',
  'function',
  'return',
  'async',
  'await',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'new',
  'class',
  'extends',
  'implements',
  'interface',
  'type',
  'enum',
  'public',
  'private',
  'protected',
  'readonly',
  'def',
  'elif',
  'pass',
  'with',
  'as',
  'in',
  'not',
  'and',
  'or',
  'fn',
  'pub',
  'struct',
  'impl',
  'match',
  'use',
  'mod',
  'func',
  'package',
  'defer',
  'go',
  'chan',
  'select',
  'true',
  'false',
  'null',
  'undefined',
  'None',
  'True',
  'False',
]);

const HIGHLIGHTABLE_LANGS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'py',
  'rs',
  'go',
  'sh',
  'css',
  'yaml',
  'toml',
  'sql',
]);

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  py: 'py',
  python: 'py',
  pyw: 'py',
  pyi: 'py',
  rs: 'rs',
  rust: 'rs',
  go: 'go',
  golang: 'go',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  fish: 'sh',
  shell: 'sh',
  env: 'sh',
  css: 'css',
  scss: 'css',
  less: 'css',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  sql: 'sql',
};

export function resolveHighlightLanguage(language?: string, filePath?: string): string {
  const normLang = (language || '').trim().toLowerCase().replace(/^\./, '');
  if (normLang && LANGUAGE_ALIASES[normLang]) {
    return LANGUAGE_ALIASES[normLang];
  }
  if (filePath) {
    const cleanPath = filePath.replace(/\\/g, '/');
    const base = (cleanPath.slice(cleanPath.lastIndexOf('/') + 1) || '').toLowerCase();
    if (base.startsWith('.env') || base === 'dockerfile' || base === 'makefile') {
      return 'sh';
    }
    const dotIdx = base.lastIndexOf('.');
    if (dotIdx > 0) {
      const ext = base.slice(dotIdx + 1);
      if (LANGUAGE_ALIASES[ext]) {
        return LANGUAGE_ALIASES[ext];
      }
    }
  }
  return normLang;
}

export function isHighlightableLanguage(language: string): boolean {
  const resolved = resolveHighlightLanguage(language);
  return HIGHLIGHTABLE_LANGS.has(resolved);
}

const TOKEN_REGEX =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

export function renderHighlightedLine(
  line: string,
  language: string,
  options?: { emptyFallback?: string }
): React.ReactNode {
  const emptyFallback = options?.emptyFallback ?? ' ';
  const lang = resolveHighlightLanguage(language);
  if (!line || !HIGHLIGHTABLE_LANGS.has(lang)) {
    return line || emptyFallback;
  }

  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  TOKEN_REGEX.lastIndex = 0;

  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    const start = match.index;
    const token = match[0];

    if (start > lastIdx) {
      nodes.push(line.slice(lastIdx, start));
    }

    let cls: string | null = null;
    if (token.startsWith('//')) {
      cls = 'text-[#64748b] italic';
    } else if (token.startsWith('#')) {
      if (lang === 'py' || lang === 'sh' || lang === 'yaml' || lang === 'toml') {
        cls = 'text-[#64748b] italic';
      }
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      if (lang === 'json' && line.slice(start + token.length).trimStart().startsWith(':')) {
        cls = 'text-[#7dd3fc]';
      } else {
        cls = 'text-[#86efac]';
      }
    } else if (/^\d/.test(token)) {
      cls = 'text-[#fbbf24]';
    } else if (CODE_KEYWORDS.has(token)) {
      cls = 'text-[#c084fc]';
    }

    if (cls) {
      nodes.push(
        <span key={start} className={cls}>
          {token}
        </span>
      );
    } else {
      nodes.push(token);
    }

    lastIdx = start + token.length;
  }

  if (lastIdx < line.length) {
    nodes.push(line.slice(lastIdx));
  }

  return nodes.length > 0 ? nodes : emptyFallback;
}
