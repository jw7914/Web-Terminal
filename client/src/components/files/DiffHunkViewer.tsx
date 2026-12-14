import React, { useMemo, useState } from 'react';
import { Plus, Minus, RotateCcw, Loader2, X } from 'lucide-react';
import type { DiffHunk, DiffHunkLine, DiffScope, VcsHunkMode } from '../../types';

export type DiffViewMode = 'unified' | 'split';

export function buildHunkPatch(file: string, hunk: DiffHunk): string {
  const bodyLines = hunk.lines.map((line) => {
    if (line.type === 'add') return `+${line.content}`;
    if (line.type === 'del') return `-${line.content}`;
    if (line.type === 'meta') return line.content;
    return ` ${line.content}`;
  });
  return `--- a/${file}\n+++ b/${file}\n${hunk.header}\n${bodyLines.join('\n')}\n`;
}

interface DiffHunkViewerProps {
  hunks: DiffHunk[];
  viewMode: DiffViewMode;
  activeHunkIndex: number;
  onSelectHunk: (index: number) => void;
  hunkRefs: React.MutableRefObject<Array<HTMLDivElement | null>>;
  canStageHunk?: boolean;
  canDiscardHunk?: boolean;
  diffScope?: DiffScope;
  busyHunkIndex?: number | null;
  onHunkAction?: (hunk: DiffHunk, hunkIndex: number, mode: VcsHunkMode) => void;
}

type SplitRow =
  | { kind: 'meta'; line: DiffHunkLine }
  | { kind: 'pair'; left: DiffHunkLine | null; right: DiffHunkLine | null };

function buildSplitRows(lines: DiffHunkLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.type === 'meta') {
      rows.push({ kind: 'meta', line });
      i += 1;
      continue;
    }

    if (line.type === 'context') {
      rows.push({ kind: 'pair', left: line, right: line });
      i += 1;
      continue;
    }

    if (line.type === 'del') {
      const dels: DiffHunkLine[] = [];
      while (i < lines.length && lines[i].type === 'del') {
        dels.push(lines[i]);
        i += 1;
      }
      const adds: DiffHunkLine[] = [];
      while (i < lines.length && lines[i].type === 'add') {
        adds.push(lines[i]);
        i += 1;
      }
      const count = Math.max(dels.length, adds.length);
      for (let k = 0; k < count; k += 1) {
        rows.push({
          kind: 'pair',
          left: dels[k] ?? null,
          right: adds[k] ?? null,
        });
      }
      continue;
    }

    // Standalone add
    rows.push({ kind: 'pair', left: null, right: line });
    i += 1;
  }

  return rows;
}

const UnifiedHunk: React.FC<{ hunk: DiffHunk }> = ({ hunk }) => {
  return (
    <div className="overflow-x-auto dark-scroll">
      <table className="w-full min-w-full border-collapse font-mono text-[12px] leading-[1.55]">
        <tbody>
          {hunk.lines.map((line, idx) => {
            if (line.type === 'meta') {
              return (
                <tr key={idx} className="bg-[#131a24] text-[#94a3b8]">
                  <td
                    colSpan={4}
                    className="px-3 py-0.5 text-[11px] italic select-none border-y border-[#1f2937]"
                  >
                    {line.content}
                  </td>
                </tr>
              );
            }

            const isAdd = line.type === 'add';
            const isDel = line.type === 'del';

            const rowBg = isAdd
              ? 'bg-[#102c22]/85'
              : isDel
                ? 'bg-[#33161d]/85'
                : 'hover:bg-white/[0.025]';

            const gutterBg = isAdd
              ? 'bg-[#153e2f] text-[#4ade80]'
              : isDel
                ? 'bg-[#461c26] text-[#fb7185]'
                : 'bg-[#0e141d] text-[#4b586e]';

            const textCls = isAdd
              ? 'text-[#dcfce7]'
              : isDel
                ? 'text-[#ffe4e6]'
                : 'text-[#cbd5e1]';

            const prefix = isAdd ? '+' : isDel ? '-' : ' ';

            return (
              <tr key={idx} className={rowBg}>
                <td
                  className={`w-[46px] min-w-[46px] select-none text-right pr-2 pl-1.5 text-[11px] tabular-nums border-r border-[#1c2432] ${gutterBg}`}
                >
                  {line.oldLine ?? ''}
                </td>
                <td
                  className={`w-[46px] min-w-[46px] select-none text-right pr-2 pl-1.5 text-[11px] tabular-nums border-r border-[#1c2432] ${gutterBg}`}
                >
                  {line.newLine ?? ''}
                </td>
                <td
                  className={`w-[22px] min-w-[22px] select-none text-center font-semibold ${
                    isAdd ? 'text-[#4ade80]' : isDel ? 'text-[#fb7185]' : 'text-[#475569]'
                  }`}
                >
                  {prefix}
                </td>
                <td className={`w-full pr-4 pl-1 whitespace-pre ${textCls}`}>
                  {line.content || ' '}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const SplitHunk: React.FC<{ hunk: DiffHunk }> = ({ hunk }) => {
  const rows = useMemo(() => buildSplitRows(hunk.lines), [hunk.lines]);

  return (
    <div className="overflow-x-auto dark-scroll">
      <table className="w-full border-collapse font-mono text-[12px] leading-[1.55] table-fixed min-w-[760px]">
        <colgroup>
          <col className="w-[46px]" />
          <col className="w-[20px]" />
          <col className="w-[calc(50%-66px)]" />
          <col className="w-[46px]" />
          <col className="w-[20px]" />
          <col className="w-[calc(50%-66px)]" />
        </colgroup>
        <tbody>
          {rows.map((row, idx) => {
            if (row.kind === 'meta') {
              return (
                <tr key={idx} className="bg-[#131a24] text-[#94a3b8]">
                  <td
                    colSpan={6}
                    className="px-3 py-0.5 text-[11px] italic select-none border-y border-[#1f2937]"
                  >
                    {row.line.content}
                  </td>
                </tr>
              );
            }

            const { left, right } = row;
            const leftIsDel = left?.type === 'del';
            const rightIsAdd = right?.type === 'add';

            const leftCellBg = !left
              ? 'bg-[#0e131b]'
              : leftIsDel
                ? 'bg-[#33161d]/85'
                : 'bg-transparent';

            const leftGutterBg = !left
              ? 'bg-[#0c1118] text-[#334155]'
              : leftIsDel
                ? 'bg-[#461c26] text-[#fb7185]'
                : 'bg-[#0e141d] text-[#4b586e]';

            const rightCellBg = !right
              ? 'bg-[#0e131b]'
              : rightIsAdd
                ? 'bg-[#102c22]/85'
                : 'bg-transparent';

            const rightGutterBg = !right
              ? 'bg-[#0c1118] text-[#334155]'
              : rightIsAdd
                ? 'bg-[#153e2f] text-[#4ade80]'
                : 'bg-[#0e141d] text-[#4b586e]';

            return (
              <tr key={idx} className="hover:bg-white/[0.015]">
                {/* Left (Old) */}
                <td
                  className={`select-none text-right pr-2 pl-1 text-[11px] tabular-nums border-r border-[#1c2432] ${leftGutterBg}`}
                >
                  {left?.oldLine ?? ''}
                </td>
                <td
                  className={`select-none text-center font-semibold ${leftCellBg} ${
                    leftIsDel ? 'text-[#fb7185]' : 'text-[#475569]'
                  }`}
                >
                  {left ? (leftIsDel ? '-' : ' ') : ''}
                </td>
                <td
                  className={`p-0 overflow-hidden border-r border-[#263042] ${leftCellBg} ${
                    leftIsDel ? 'text-[#ffe4e6]' : 'text-[#cbd5e1]'
                  }`}
                >
                  <div className="pr-3 pl-1 whitespace-pre overflow-x-auto no-scrollbar">
                    {left ? left.content || ' ' : ''}
                  </div>
                </td>

                {/* Right (New) */}
                <td
                  className={`select-none text-right pr-2 pl-1 text-[11px] tabular-nums border-r border-[#1c2432] ${rightGutterBg}`}
                >
                  {right?.newLine ?? ''}
                </td>
                <td
                  className={`select-none text-center font-semibold ${rightCellBg} ${
                    rightIsAdd ? 'text-[#4ade80]' : 'text-[#475569]'
                  }`}
                >
                  {right ? (rightIsAdd ? '+' : ' ') : ''}
                </td>
                <td
                  className={`p-0 overflow-hidden ${rightCellBg} ${
                    rightIsAdd ? 'text-[#dcfce7]' : 'text-[#cbd5e1]'
                  }`}
                >
                  <div className="pr-3 pl-1 whitespace-pre overflow-x-auto no-scrollbar">
                    {right ? right.content || ' ' : ''}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export const DiffHunkViewer: React.FC<DiffHunkViewerProps> = ({
  hunks,
  viewMode,
  activeHunkIndex,
  onSelectHunk,
  hunkRefs,
  canStageHunk = false,
  canDiscardHunk = false,
  diffScope = 'all',
  busyHunkIndex = null,
  onHunkAction,
}) => {
  const [confirmDiscardIdx, setConfirmDiscardIdx] = useState<number | null>(null);

  return (
    <div className="p-3 space-y-3" data-testid="diff-hunks-container">
      {hunks.map((hunk, idx) => {
        const isActive = idx === activeHunkIndex;
        const isBusy = busyHunkIndex === idx;
        const isConfirmingDiscard = confirmDiscardIdx === idx;
        const showStage = Boolean(onHunkAction && canStageHunk && diffScope !== 'staged');
        const showUnstage = Boolean(onHunkAction && canStageHunk && diffScope === 'staged');
        const showDiscard = Boolean(onHunkAction && canDiscardHunk && diffScope !== 'staged');

        return (
          <div
            key={`${hunk.header}-${idx}`}
            ref={(el) => {
              hunkRefs.current[idx] = el;
            }}
            data-testid={`diff-hunk-${idx}`}
            data-active={isActive ? 'true' : 'false'}
            onClick={() => onSelectHunk(idx)}
            className={`rounded-lg overflow-hidden border transition-all bg-[#0b1017] ${
              isActive
                ? 'border-[#0080ff]/75 ring-1 ring-[#0080ff]/35 shadow-md shadow-[#0069ff]/10'
                : 'border-[#232c3a] hover:border-[#324055]'
            }`}
          >
            {/* Hunk Header */}
            <div
              className={`px-3 py-1.5 flex items-center justify-between gap-2 font-mono text-[11.5px] border-b ${
                isActive
                  ? 'bg-[#122238] border-[#0080ff]/35 text-[#93c5fd]'
                  : 'bg-[#131a25] border-[#202938] text-[#7aa2d4]'
              }`}
            >
              <span className="truncate" title={hunk.header}>
                {hunk.header}
              </span>

              <div className="flex items-center gap-1.5 shrink-0 font-sans">
                {showStage && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDiscardIdx(null);
                      onHunkAction?.(hunk, idx, 'stage');
                    }}
                    data-testid={`hunk-stage-btn-${idx}`}
                    title="Stage this hunk"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/35 disabled:opacity-45 transition-colors"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Plus className="w-3 h-3" />
                    )}
                    <span>Stage Hunk</span>
                  </button>
                )}

                {showUnstage && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDiscardIdx(null);
                      onHunkAction?.(hunk, idx, 'unstage');
                    }}
                    data-testid={`hunk-unstage-btn-${idx}`}
                    title="Unstage this hunk"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 disabled:opacity-45 transition-colors"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Minus className="w-3 h-3" />
                    )}
                    <span>Unstage Hunk</span>
                  </button>
                )}

                {showDiscard &&
                  (isConfirmingDiscard ? (
                    <span
                      className="inline-flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmDiscardIdx(null);
                          onHunkAction?.(hunk, idx, 'discard');
                        }}
                        data-testid={`hunk-discard-confirm-${idx}`}
                        className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors"
                      >
                        Confirm Discard
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDiscardIdx(null)}
                        aria-label="Cancel discard hunk"
                        className="p-0.5 rounded bg-[#1b2433] hover:bg-[#2a364a] text-[#94a3b8] hover:text-white"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDiscardIdx(idx);
                      }}
                      data-testid={`hunk-discard-btn-${idx}`}
                      title="Discard changes in this hunk"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 disabled:opacity-45 transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span className="hidden sm:inline">Discard</span>
                    </button>
                  ))}

                <span
                  className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                    isActive
                      ? 'bg-[#0069ff]/25 text-[#93c5fd] border-[#0080ff]/45'
                      : 'bg-[#1b2433] text-[#94a3b8] border-[#2b3648]'
                  }`}
                >
                  Hunk {idx + 1} / {hunks.length}
                </span>
              </div>
            </div>

            {viewMode === 'unified' ? <UnifiedHunk hunk={hunk} /> : <SplitHunk hunk={hunk} />}
          </div>
        );
      })}
    </div>
  );
};
