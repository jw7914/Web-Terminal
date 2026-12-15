import React, { useCallback, useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  CornerDownLeft,
  Keyboard,
} from 'lucide-react';

export interface MobileKeybarProps {
  open: boolean;
  onSendInput: (sequence: string) => void;
  onToggleOpen: () => void;
}

const REPEAT_DELAY_MS = 380;
const REPEAT_INTERVAL_MS = 85;

const AGY_CONTROL_KEYS: ReadonlyArray<{
  id: string;
  label: string;
  seq: string;
  title: string;
  testId?: string;
}> = [
  { id: 'agy-swarm', label: 'Alt+S', seq: '\x1bs', title: 'Swarm Board (Alt+S)' },
  {
    id: 'ctrl-k',
    label: '^K',
    seq: '\x0b',
    title: 'Quick actions / confirm (Ctrl+K)',
    testId: 'mobile-key-ctrl-k',
  },
  { id: 'ctrl-o', label: '^O', seq: '\x0f', title: 'Toggle output details (Ctrl+O)' },
  { id: 'ctrl-r', label: '^R', seq: '\x12', title: 'History search (Ctrl+R)' },
  { id: 'ctrl-l', label: '^L', seq: '\x0c', title: 'Redraw / clear (Ctrl+L)' },
  { id: 'ctrl-d', label: '^D', seq: '\x04', title: 'EOF / exit (Ctrl+D)' },
  { id: 'ctrl-z', label: '^Z', seq: '\x1a', title: 'Suspend (Ctrl+Z)' },
];

const AGY_SLASH_COMMANDS = [
  { id: 'cmd-swarm', label: '/swarm', seq: '/swarm ', title: 'Insert /swarm command' },
  { id: 'cmd-plan', label: '/plan', seq: '/plan ', title: 'Insert /plan command' },
  { id: 'cmd-compact', label: '/compact', seq: '/compact ', title: 'Insert /compact command' },
  { id: 'cmd-model', label: '/model', seq: '/model ', title: 'Insert /model command' },
  { id: 'cmd-artifact', label: '/artifact', seq: '/artifact ', title: 'Insert /artifact command' },
] as const;

const ARROW_KEYS = [
  {
    id: 'arrow-left',
    label: 'Left arrow',
    seq: '\x1b[D',
    Icon: ArrowLeft,
  },
  {
    id: 'arrow-down',
    label: 'Down arrow',
    seq: '\x1b[B',
    Icon: ArrowDown,
  },
  {
    id: 'arrow-up',
    label: 'Up arrow',
    seq: '\x1b[A',
    Icon: ArrowUp,
  },
  {
    id: 'arrow-right',
    label: 'Right arrow',
    seq: '\x1b[C',
    Icon: ArrowRight,
  },
] as const;

export const MobileKeybar: React.FC<MobileKeybarProps> = ({
  open,
  onSendInput,
  onToggleOpen,
}) => {
  const onSendInputRef = useRef(onSendInput);
  onSendInputRef.current = onSendInput;

  const repeatDelayRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);

  const stopRepeat = useCallback(() => {
    if (repeatDelayRef.current !== null) {
      window.clearTimeout(repeatDelayRef.current);
      repeatDelayRef.current = null;
    }
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  const startArrowRepeat = useCallback(
    (seq: string) => {
      stopRepeat();
      onSendInputRef.current(seq);
      repeatDelayRef.current = window.setTimeout(() => {
        repeatDelayRef.current = null;
        repeatIntervalRef.current = window.setInterval(() => {
          onSendInputRef.current(seq);
        }, REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
    },
    [stopRepeat]
  );

  useEffect(() => {
    const handleBlur = () => stopRepeat();
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('blur', handleBlur);
      stopRepeat();
    };
  }, [stopRepeat]);

  useEffect(() => {
    if (!open) {
      stopRepeat();
    }
  }, [open, stopRepeat]);

  const keepFocus = (e: React.SyntheticEvent) => {
    e.preventDefault();
  };

  if (!open) {
    return (
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={onToggleOpen}
        data-testid="mobile-keybar-expand-btn"
        aria-label="Show touch keybar"
        title="Show touch keybar (Arrows & agy)"
        className="md:hidden absolute bottom-2.5 left-2.5 z-10 h-8 px-2.5 rounded-full bg-[#1b2028]/90 hover:bg-[#262d38] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] text-[11px] font-medium shadow-md shadow-black/40 backdrop-blur-sm inline-flex items-center gap-1.5 touch-manipulation select-none transition-colors"
      >
        <Keyboard className="w-3.5 h-3.5 text-[#3b9eff]" />
        <span>Keys</span>
      </button>
    );
  }

  return (
    <div
      data-testid="mobile-keybar"
      role="toolbar"
      aria-label="Touch terminal and agy keybar"
      className="shrink-0 bg-[#161b22] border-t border-[#2d3540] px-1.5 py-1.5 space-y-1.5 select-none touch-manipulation z-20"
    >
      {/* Row 1: Core TUI & Arrow Keys (hold arrows to auto-repeat) */}
      <div
        data-testid="mobile-keybar-primary-row"
        className="flex items-center gap-1 overflow-x-auto no-scrollbar"
      >
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => onSendInput('\x1b')}
          data-testid="mkey-esc"
          title="Escape"
          className="h-8 px-2.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] font-mono text-[11.5px] font-semibold text-[#e2e8f0] active:text-white shrink-0 transition-colors"
        >
          Esc
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => onSendInput('\t')}
          data-testid="mkey-tab"
          title="Tab"
          className="h-8 px-2.5 rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] font-mono text-[11.5px] font-semibold text-[#e2e8f0] active:text-white shrink-0 transition-colors"
        >
          Tab
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => onSendInput('\x1b[Z')}
          data-testid="mkey-shift-tab"
          title="Shift+Tab — Cycle agy mode"
          className="h-8 px-2.5 rounded-md bg-[#0069ff]/20 hover:bg-[#0069ff]/30 active:bg-[#0069ff] border border-[#0080ff]/45 font-mono text-[11.5px] font-semibold text-[#bfdbfe] active:text-white shrink-0 transition-colors"
        >
          ⇧Tab
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => onSendInput('\x03')}
          data-testid="mkey-ctrl-c"
          title="Ctrl+C — Interrupt"
          className="h-8 px-2.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-600 border border-rose-500/35 font-mono text-[11.5px] font-semibold text-rose-200 active:text-white shrink-0 transition-colors"
        >
          ^C
        </button>

        <div className="h-4 w-px bg-[#2d3540] mx-0.5 shrink-0" />

        {/* 4 Arrow Keys with Press-and-Hold Auto-Repeat */}
        <div className="flex items-center gap-1 shrink-0">
          {ARROW_KEYS.map(({ id, label, seq, Icon }) => (
            <button
              key={id}
              type="button"
              data-testid={`mkey-${id}`}
              aria-label={label}
              title={`${label} (hold to repeat)`}
              onMouseDown={keepFocus}
              onPointerDown={(e) => {
                e.preventDefault();
                startArrowRepeat(seq);
              }}
              onPointerUp={stopRepeat}
              onPointerCancel={stopRepeat}
              onPointerLeave={stopRepeat}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSendInput(seq);
                }
              }}
              className="h-8 w-9 inline-flex items-center justify-center rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] text-[#e2e8f0] active:text-white shrink-0 transition-colors"
            >
              <Icon className="w-4 h-4" />
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 ml-auto shrink-0">
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => onSendInput('\r')}
            data-testid="mkey-enter"
            title="Enter / Submit (CR)"
            aria-label="Enter"
            className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md bg-[#0069ff]/20 hover:bg-[#0069ff]/30 active:bg-[#0069ff] border border-[#0080ff]/45 font-mono text-[11px] font-semibold text-[#bfdbfe] active:text-white shrink-0 transition-colors"
          >
            <CornerDownLeft className="w-3.5 h-3.5" />
            <span>Enter</span>
          </button>

          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => onSendInput('\n')}
            data-testid="mkey-newline"
            title="Newline without submit (LF)"
            aria-label="Insert newline without submit"
            className="h-8 px-2 inline-flex items-center justify-center rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] font-mono text-[11px] font-semibold text-[#cbd5e1] active:text-white shrink-0 transition-colors"
          >
            LF
          </button>
        </div>
      </div>

      {/* Row 2: agy Quick Keys, Controls & Slash Commands + Collapse */}
      <div
        data-testid="mobile-keybar-agy-row"
        className="flex items-center gap-1.5 min-w-0"
      >
        <span className="px-1.5 py-0.5 rounded bg-[#0069ff]/20 border border-[#0080ff]/40 font-mono text-[10px] font-bold uppercase tracking-wider text-[#93c5fd] shrink-0">
          agy
        </span>

        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {AGY_CONTROL_KEYS.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => onSendInput(item.seq)}
              data-testid={item.testId ?? `mkey-${item.id}`}
              title={item.title}
              className="h-7 px-2 rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] font-mono text-[11px] font-semibold text-[#cbd5e1] active:text-white shrink-0 transition-colors"
            >
              {item.label}
            </button>
          ))}

          <div className="h-4 w-px bg-[#2d3540] mx-0.5 shrink-0" />

          {AGY_SLASH_COMMANDS.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => onSendInput(cmd.seq)}
              data-testid={`mkey-${cmd.id}`}
              title={cmd.title}
              className="h-7 px-2 rounded-md bg-[#0f172a] hover:bg-[#0069ff]/25 active:bg-[#0069ff] border border-[#0080ff]/35 font-mono text-[11px] font-medium text-[#93c5fd] hover:text-white active:text-white shrink-0 transition-colors"
            >
              {cmd.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onToggleOpen}
          data-testid="mobile-keybar-collapse-btn"
          title="Hide touch keybar"
          aria-label="Hide touch keybar"
          className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] shrink-0 transition-colors"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
