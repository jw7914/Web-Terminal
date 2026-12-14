import React, { useMemo, useState } from 'react';
import { Copy, Check, ExternalLink } from 'lucide-react';
import { copyTextToClipboard } from '../../utils/format';
import { renderHighlightedLine } from './fileUiHelpers';

export interface MarkdownPreviewProps {
  content: string;
  filePath?: string;
  className?: string;
}

type TableAlign = 'left' | 'center' | 'right' | null;

type ListItemNode = {
  text: string;
  checked?: boolean | null;
  children?: ListBlock[];
};

type ListBlock = {
  type: 'list';
  ordered: boolean;
  start: number;
  items: ListItemNode[];
};

type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; blocks: MdBlock[] }
  | ListBlock
  | { type: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function isSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !/^:?-{3,}:?$/.test(trimmed)) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;

  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    const c = cell.trim();
    if (!/^:?-{3,}:?$/.test(c)) return null;
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else if (left) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  return /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(trimmed);
}

function matchListLine(line: string): {
  indent: number;
  ordered: boolean;
  start: number;
  checked: boolean | null;
  text: string;
} | null {
  const ulMatch = line.match(/^(\s*)([-*+])\s+(.*)$/);
  if (ulMatch) {
    const indent = ulMatch[1].replace(/\t/g, '  ').length;
    let text = ulMatch[3];
    let checked: boolean | null = null;
    const taskMatch = text.match(/^\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      checked = taskMatch[1].toLowerCase() === 'x';
      text = taskMatch[2];
    }
    return { indent, ordered: false, start: 1, checked, text };
  }

  const olMatch = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
  if (olMatch) {
    const indent = olMatch[1].replace(/\t/g, '  ').length;
    const start = Number.parseInt(olMatch[2], 10) || 1;
    return { indent, ordered: true, start, checked: null, text: olMatch[3] };
  }

  return null;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line || !line.trim()) return true;
  if (/^\s*(```|~~~)/.test(line)) return true;
  if (/^\s{0,3}#{1,6}(?:\s|$)/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (matchListLine(line)) return true;
  if (
    line.includes('|') &&
    index + 1 < lines.length &&
    parseTableSeparator(lines[index + 1]) !== null
  ) {
    return true;
  }
  return false;
}

function parseListAt(
  lines: string[],
  startIndex: number,
  baseIndent: number
): { block: ListBlock; nextIndex: number } {
  const first = matchListLine(lines[startIndex])!;
  const ordered = first.ordered;
  const start = first.start;
  const items: ListItemNode[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // Allow single blank line between list items if followed by same-level item
      if (i + 1 < lines.length) {
        const nextMatch = matchListLine(lines[i + 1]);
        if (nextMatch && nextMatch.indent === baseIndent && nextMatch.ordered === ordered) {
          i += 1;
          continue;
        }
      }
      break;
    }

    const matched = matchListLine(line);
    if (!matched) {
      // Continuation line indented further than current list item
      const leadingSpaces = line.match(/^(\s*)/)?.[1].replace(/\t/g, '  ').length ?? 0;
      if (items.length > 0 && leadingSpaces > baseIndent) {
        items[items.length - 1].text += `\n${line.trim()}`;
        i += 1;
        continue;
      }
      break;
    }

    if (matched.indent < baseIndent) {
      break;
    }

    if (matched.indent > baseIndent) {
      if (items.length === 0) break;
      const nested = parseListAt(lines, i, matched.indent);
      const lastItem = items[items.length - 1];
      lastItem.children = [...(lastItem.children ?? []), nested.block];
      i = nested.nextIndex;
      continue;
    }

    if (matched.ordered !== ordered) {
      break;
    }

    items.push({
      text: matched.text,
      checked: matched.checked,
    });
    i += 1;
  }

  return {
    block: { type: 'list', ordered, start, items },
    nextIndex: i,
  };
}

function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2].trim().split(/\s+/)[0] || '';
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Heading (# - ######)
    const headingMatch = line.match(/^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, text: (headingMatch[2] || '').trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdownBlocks(quoteLines.join('\n')),
      });
      continue;
    }

    // GFM Pipe Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      parseTableSeparator(lines[i + 1]) !== null
    ) {
      const headers = splitTableRow(line);
      const aligns = parseTableSeparator(lines[i + 1])!;
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isHorizontalRule(lines[i])) break;
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, aligns, rows });
      continue;
    }

    // Ordered / Unordered / Task Lists
    const listMatch = matchListLine(line);
    if (listMatch) {
      const parsed = parseListAt(lines, i, listMatch.indent);
      blocks.push(parsed.block);
      i = parsed.nextIndex;
      continue;
    }

    // Paragraph (collect consecutive non-block lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

// Pure React inline formatter (no innerHTML / dangerouslySetInnerHTML)
function renderInline(text: string, keyPrefix: string, depth = 0): React.ReactNode[] {
  if (!text) return [];
  if (depth > 8) return [text];

  const nodes: React.ReactNode[] = [];
  let i = 0;
  let plain = '';
  let nodeIdx = 0;

  const flushPlain = () => {
    if (plain) {
      nodes.push(plain);
      plain = '';
    }
  };

  while (i < text.length) {
    // Hard/soft line break inside paragraph
    if (text[i] === '\n') {
      flushPlain();
      nodes.push(<br key={`${keyPrefix}-br-${nodeIdx++}`} />);
      i += 1;
      continue;
    }

    // Backslash escape for punctuation
    if (text[i] === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code: `code` or ``code``
    if (text[i] === '`') {
      let tickCount = 1;
      while (i + tickCount < text.length && text[i + tickCount] === '`') {
        tickCount += 1;
      }
      const delim = '`'.repeat(tickCount);
      const closeIdx = text.indexOf(delim, i + tickCount);
      if (closeIdx !== -1) {
        flushPlain();
        let codeContent = text.slice(i + tickCount, closeIdx);
        if (
          codeContent.length >= 2 &&
          codeContent.startsWith(' ') &&
          codeContent.endsWith(' ') &&
          codeContent.trim().length > 0
        ) {
          codeContent = codeContent.slice(1, -1);
        }
        nodes.push(
          <code
            key={`${keyPrefix}-code-${nodeIdx++}`}
            className="px-1.5 py-0.5 mx-0.5 rounded bg-[#161e2b] border border-[#1e2c45] font-mono text-[0.88em] text-[#93c5fd]"
          >
            {codeContent}
          </code>
        );
        i = closeIdx + tickCount;
        continue;
      }
    }

    // Link: [label](url) — strictly http/https only!
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        let parenDepth = 1;
        let closeParen = -1;
        for (let j = closeBracket + 2; j < text.length; j += 1) {
          if (text[j] === '(') parenDepth += 1;
          else if (text[j] === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
              closeParen = j;
              break;
            }
          }
        }
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const rawUrl = text.slice(closeBracket + 2, closeParen).trim();
          const urlPart = rawUrl.split(/\s+/)[0] || '';
          const safeUrl = isSafeHttpUrl(urlPart);
          flushPlain();
          if (safeUrl) {
            nodes.push(
              <a
                key={`${keyPrefix}-a-${nodeIdx++}`}
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#3b9eff] hover:text-[#60a5fa] underline decoration-[#3b9eff]/45 hover:decoration-[#60a5fa] underline-offset-2 inline-flex items-baseline gap-0.5 transition-colors"
              >
                <span>{renderInline(label, `${keyPrefix}-al-${nodeIdx}`, depth + 1)}</span>
                <ExternalLink className="w-3 h-3 inline shrink-0 opacity-75 self-center" />
              </a>
            );
          } else {
            // Unsafe protocol (e.g., javascript:, data:) -> safely render label as plain text
            nodes.push(
              <span key={`${keyPrefix}-unsafe-${nodeIdx++}`} className="text-[#94a3b8]">
                {renderInline(label, `${keyPrefix}-ul-${nodeIdx}`, depth + 1)}
              </span>
            );
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold + Italic: ***text***
    if (text.startsWith('***', i) && text[i + 3] && text[i + 3] !== ' ') {
      const closeIdx = text.indexOf('***', i + 3);
      if (closeIdx !== -1) {
        flushPlain();
        const inner = text.slice(i + 3, closeIdx);
        nodes.push(
          <strong key={`${keyPrefix}-bi-${nodeIdx++}`} className="font-semibold text-[#f8fafc]">
            <em className="italic">{renderInline(inner, `${keyPrefix}-bi-${nodeIdx}`, depth + 1)}</em>
          </strong>
        );
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold: **text** or __text__
    if (
      (text.startsWith('**', i) || text.startsWith('__', i)) &&
      text[i + 2] &&
      text[i + 2] !== ' '
    ) {
      const marker = text.slice(i, i + 2);
      const closeIdx = text.indexOf(marker, i + 2);
      if (closeIdx !== -1) {
        flushPlain();
        const inner = text.slice(i + 2, closeIdx);
        nodes.push(
          <strong key={`${keyPrefix}-b-${nodeIdx++}`} className="font-semibold text-[#f8fafc]">
            {renderInline(inner, `${keyPrefix}-b-${nodeIdx}`, depth + 1)}
          </strong>
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (text.startsWith('~~', i) && text[i + 2] && text[i + 2] !== ' ') {
      const closeIdx = text.indexOf('~~', i + 2);
      if (closeIdx !== -1) {
        flushPlain();
        const inner = text.slice(i + 2, closeIdx);
        nodes.push(
          <del key={`${keyPrefix}-del-${nodeIdx++}`} className="line-through text-[#64748b]">
            {renderInline(inner, `${keyPrefix}-del-${nodeIdx}`, depth + 1)}
          </del>
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic: *text* or _text_ (avoid underscore inside identifiers like foo_bar_baz)
    if (text[i] === '*' || text[i] === '_') {
      const marker = text[i];
      const prevChar = i > 0 ? text[i - 1] : '';
      const nextChar = text[i + 1] ?? '';
      const validOpen =
        nextChar !== '' &&
        nextChar !== ' ' &&
        nextChar !== marker &&
        (marker === '*' || !/[A-Za-z0-9]/.test(prevChar));

      if (validOpen) {
        let closeIdx = -1;
        let searchFrom = i + 1;
        while (searchFrom < text.length) {
          const found = text.indexOf(marker, searchFrom);
          if (found === -1) break;
          const beforeClose = text[found - 1];
          const afterClose = text[found + 1] ?? '';
          if (
            beforeClose !== ' ' &&
            beforeClose !== '\\' &&
            (marker === '*' || !/[A-Za-z0-9]/.test(afterClose))
          ) {
            closeIdx = found;
            break;
          }
          searchFrom = found + 1;
        }
        if (closeIdx !== -1) {
          flushPlain();
          const inner = text.slice(i + 1, closeIdx);
          nodes.push(
            <em key={`${keyPrefix}-em-${nodeIdx++}`} className="italic text-[#e2e8f0]">
              {renderInline(inner, `${keyPrefix}-em-${nodeIdx}`, depth + 1)}
            </em>
          );
          i = closeIdx + 1;
          continue;
        }
      }
    }

    plain += text[i];
    i += 1;
  }

  flushPlain();
  return nodes;
}

const FencedCodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => code.split('\n'), [code]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="my-4 rounded-lg overflow-hidden border border-[#1e2c45] bg-[#111722] shadow-sm">
      <div className="px-3 py-1.5 bg-[#161e2b] border-b border-[#1e2c45] flex items-center justify-between gap-2">
        <span className="px-1.5 py-0.5 rounded bg-[#0b1017] border border-[#1e2c45] text-[10.5px] font-mono uppercase text-[#60a5fa]">
          {lang || 'text'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          data-testid="markdown-copy-code-btn"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#111722] hover:bg-[#1e2c45] border border-[#24324a] text-[11px] text-[#cbd5e1] hover:text-white transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[#15cd72]" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3 text-[#94a3b8]" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto dark-scroll p-3.5 font-mono text-[12px] leading-[1.6] text-[#e2e8f0]">
        <pre className="m-0">
          <code>
            {lines.map((line, idx) => (
              <div key={idx} className="whitespace-pre">
                {lang ? renderHighlightedLine(line, lang) : line || ' '}
              </div>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
};

function renderList(block: ListBlock, keyPrefix: string): React.ReactNode {
  const ListTag = block.ordered ? 'ol' : 'ul';
  const hasTasks = block.items.some((item) => item.checked !== null && item.checked !== undefined);

  return (
    <ListTag
      key={keyPrefix}
      start={block.ordered && block.start !== 1 ? block.start : undefined}
      className={`my-3 space-y-1.5 text-[13.5px] leading-[1.65] text-[#cbd5e1] ${
        block.ordered ? 'list-decimal pl-6' : hasTasks ? 'list-none pl-1' : 'list-disc pl-6'
      }`}
    >
      {block.items.map((item, idx) => {
        const isTask = item.checked !== null && item.checked !== undefined;
        return (
          <li
            key={`${keyPrefix}-li-${idx}`}
            className={isTask ? 'flex items-start gap-2' : 'pl-0.5'}
          >
            {isTask ? (
              <>
                <span
                  aria-label={item.checked ? 'Completed task' : 'Incomplete task'}
                  className={`mt-1 w-4 h-4 rounded flex items-center justify-center shrink-0 border text-[10px] ${
                    item.checked
                      ? 'bg-[#0069ff]/25 border-[#0080ff] text-[#60a5fa]'
                      : 'bg-[#111722] border-[#334155] text-transparent'
                  }`}
                >
                  {item.checked ? <Check className="w-3 h-3 stroke-[2.5]" /> : null}
                </span>
                <div className={`min-w-0 flex-1 ${item.checked ? 'text-[#94a3b8] line-through' : ''}`}>
                  <span>{renderInline(item.text, `${keyPrefix}-li-${idx}`)}</span>
                  {item.children?.map((child, cIdx) =>
                    renderList(child, `${keyPrefix}-li-${idx}-c-${cIdx}`)
                  )}
                </div>
              </>
            ) : (
              <>
                <span>{renderInline(item.text, `${keyPrefix}-li-${idx}`)}</span>
                {item.children?.map((child, cIdx) =>
                  renderList(child, `${keyPrefix}-li-${idx}-c-${cIdx}`)
                )}
              </>
            )}
          </li>
        );
      })}
    </ListTag>
  );
}

function alignClass(align: TableAlign | undefined): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

function renderBlocks(blocks: MdBlock[], keyPrefix: string): React.ReactNode {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b-${idx}`;

    switch (block.type) {
      case 'heading': {
        const children = renderInline(block.text, key);
        switch (block.level) {
          case 1:
            return (
              <h1
                key={key}
                className="text-[22px] font-bold text-[#f8fafc] mt-6 first:mt-0 mb-3 pb-2 border-b border-[#1e2c45] tracking-tight"
              >
                {children}
              </h1>
            );
          case 2:
            return (
              <h2
                key={key}
                className="text-[18px] font-semibold text-[#f1f5f9] mt-6 first:mt-0 mb-2.5 pb-1.5 border-b border-[#1e2c45]/80 tracking-tight"
              >
                {children}
              </h2>
            );
          case 3:
            return (
              <h3
                key={key}
                className="text-[15.5px] font-semibold text-[#f1f5f9] mt-5 first:mt-0 mb-2"
              >
                {children}
              </h3>
            );
          case 4:
            return (
              <h4
                key={key}
                className="text-[14px] font-semibold text-[#e2e8f0] mt-4 first:mt-0 mb-1.5"
              >
                {children}
              </h4>
            );
          case 5:
            return (
              <h5
                key={key}
                className="text-[13px] font-semibold text-[#cbd5e1] mt-3.5 first:mt-0 mb-1 uppercase tracking-wide"
              >
                {children}
              </h5>
            );
          case 6:
            return (
              <h6
                key={key}
                className="text-[12px] font-semibold text-[#94a3b8] mt-3 first:mt-0 mb-1 uppercase tracking-wider"
              >
                {children}
              </h6>
            );
        }
        return null;
      }

      case 'code':
        return <FencedCodeBlock key={key} lang={block.lang} code={block.code} />;

      case 'hr':
        return <hr key={key} className="my-5 border-0 border-t border-[#1e2c45]" />;

      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="my-3.5 pl-4 pr-3 py-2 border-l-[3px] border-[#0080ff] bg-[#111722]/90 rounded-r-md text-[#cbd5e1]"
          >
            {renderBlocks(block.blocks, `${key}-q`)}
          </blockquote>
        );

      case 'list':
        return renderList(block, key);

      case 'table':
        return (
          <div
            key={key}
            className="my-4 overflow-x-auto dark-scroll rounded-lg border border-[#1e2c45] bg-[#111722]"
          >
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="bg-[#161e2b] border-b border-[#1e2c45]">
                  {block.headers.map((header, hIdx) => (
                    <th
                      key={`${key}-th-${hIdx}`}
                      className={`px-3.5 py-2 font-semibold text-[#f1f5f9] border-r last:border-r-0 border-[#1e2c45]/75 ${alignClass(
                        block.aligns[hIdx]
                      )}`}
                    >
                      {renderInline(header, `${key}-th-${hIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr
                    key={`${key}-tr-${rIdx}`}
                    className="border-b last:border-b-0 border-[#1e2c45]/60 even:bg-[#0e141f]/70 hover:bg-[#161e2b]/60 transition-colors"
                  >
                    {block.headers.map((_, cIdx) => (
                      <td
                        key={`${key}-td-${rIdx}-${cIdx}`}
                        className={`px-3.5 py-2 text-[#cbd5e1] border-r last:border-r-0 border-[#1e2c45]/50 ${alignClass(
                          block.aligns[cIdx]
                        )}`}
                      >
                        {renderInline(row[cIdx] ?? '', `${key}-td-${rIdx}-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );

      case 'paragraph':
        return (
          <p key={key} className="my-3 first:mt-0 text-[13.5px] leading-[1.7] text-[#cbd5e1]">
            {renderInline(block.text, key)}
          </p>
        );
    }
  });
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  content,
  filePath,
  className = '',
}) => {
  const blocks = useMemo(() => parseMarkdownBlocks(content || ''), [content]);

  if (!content.trim()) {
    return (
      <div
        data-testid="markdown-preview"
        className={`flex-1 flex items-center justify-center p-8 text-[12.5px] text-[#64748b] italic bg-[#0b1017] ${className}`}
      >
        Empty Markdown document
      </div>
    );
  }

  return (
    <div
      data-testid="markdown-preview"
      data-file-path={filePath}
      className={`flex-1 overflow-auto dark-scroll bg-[#0b1017] ${className}`}
    >
      <article className="max-w-4xl mx-auto px-6 py-5 text-[#e2e8f0] break-words">
        {renderBlocks(blocks, 'md')}
      </article>
    </div>
  );
};
