import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
const DRAG_CANCEL_PX = 8;

const AGY_CONTROL_KEYS: ReadonlyArray<{
  id: string;
  label: string;
  seq: string;
  title: string;
  testId?: string;
  accent?: boolean;
}> = [
  {
    id: 'shift-tab',
    label: '⇧Tab',
    seq: '\x1b[Z',
    title: 'Shift+Tab — Cycle agy mode',
    accent: true,
  },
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
  { id: 'arrow-left', label: 'Left arrow', seq: '\x1b[D', Icon: ArrowLeft },
  { id: 'arrow-down', label: 'Down arrow', seq: '\x1b[B', Icon: ArrowDown },
  { id: 'arrow-up', label: 'Up arrow', seq: '\x1b[A', Icon: ArrowUp },
  { id: 'arrow-right', label: 'Right arrow', seq: '\x1b[C', Icon: ArrowRight },
] as const;

interface ScrollableKeyStripProps {
  testId: string;
  children: React.ReactNode;
}

const ScrollableKeyStrip: React.FC<ScrollableKeyStripProps> = ({ testId, children }) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollAffordance = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScroll - el.scrollLeft > 2);
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    updateScrollAffordance();
    const raf = window.requestAnimationFrame(updateScrollAffordance);

    const onScroll = () => updateScrollAffordance();
    el.addEventListener('scroll', onScroll, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateScrollAffordance);
      ro.observe(el);
    }
    window.addEventListener('resize', updateScrollAffordance);

    return () => {
      window.cancelAnimationFrame(raf);
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      window.removeEventListener('resize', updateScrollAffordance);
    };
  }, [updateScrollAffordance]);

  const nudge = (delta: number) => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <div className="relative flex-1 min-w-0 overflow-hidden">
      <div
        ref={scrollerRef}
        data-testid={testId}
        style={{ WebkitOverflowScrolling: 'touch' }}
        className="w-full min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar touch-pan-x overscroll-x-contain pr-1"
      >
        {children}
      </div>

      {canScrollLeft && (
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center bg-gradient-to-r from-[#161b22] via-[#161b22]/90 to-transparent pr-3">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => nudge(-140)}
            data-testid={`${testId}-scroll-left`}
            aria-label="Scroll keys left"
            title="Scroll keys left"
            className="pointer-events-auto h-6 w-5 inline-flex items-center justify-center rounded bg-[#1b2028]/95 hover:bg-[#262d38] border border-[#384252] text-[#93c5fd] hover:text-white shadow-sm transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {canScrollRight && (
        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center justify-end bg-gradient-to-l from-[#161b22] via-[#161b22]/90 to-transparent pl-3">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => nudge(140)}
            data-testid={`${testId}-scroll-right`}
            aria-label="Scroll keys right"
            title="Scroll keys right"
            className="pointer-events-auto h-6 w-5 inline-flex items-center justify-center rounded bg-[#1b2028]/95 hover:bg-[#262d38] border border-[#384252] text-[#93c5fd] hover:text-white shadow-sm transition-colors"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};

export const MobileKeybar: React.FC<MobileKeybarProps> = ({
  open,
  onSendInput,
  onToggleOpen,
}) => {
  const onSendInputRef = useRef(onSendInput);
  onSendInputRef.current = onSendInput;

  const repeatDelayRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const arrowPressRef = useRef<{
    pointerId: number;
    seq: string;
    startX: number;
    startY: number;
    moved: boolean;
    repeated: boolean;
  } | null>(null);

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

  const cancelArrowPress = useCallback(() => {
    arrowPressRef.current = null;
    stopRepeat();
  }, [stopRepeat]);

  const handleArrowPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, seq: string) => {
      // Do NOT call e.preventDefault() here so native horizontal touch panning still works
      stopRepeat();
      arrowPressRef.current = {
        pointerId: e.pointerId,
        seq,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        repeated: false,
      };
      repeatDelayRef.current = window.setTimeout(() => {
        repeatDelayRef.current = null;
        const active = arrowPressRef.current;
        if (!active || active.moved) return;
        active.repeated = true;
        onSendInputRef.current(active.seq);
        repeatIntervalRef.current = window.setInterval(() => {
          const cur = arrowPressRef.current;
          if (!cur || cur.moved) {
            stopRepeat();
            return;
          }
          onSendInputRef.current(cur.seq);
        }, REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
    },
    [stopRepeat]
  );

  const handleArrowPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const active = arrowPressRef.current;
      if (!active || active.pointerId !== e.pointerId || active.moved) return;
      const dist = Math.hypot(e.clientX - active.startX, e.clientY - active.startY);
      if (dist > DRAG_CANCEL_PX) {
        active.moved = true;
        stopRepeat();
      }
    },
    [stopRepeat]
  );

  const handleArrowPointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const active = arrowPressRef.current;
      arrowPressRef.current = null;
      stopRepeat();
      if (active && active.pointerId === e.pointerId && !active.moved && !active.repeated) {
        onSendInputRef.current(active.seq);
      }
    },
    [stopRepeat]
  );

  useEffect(() => {
    const handleBlur = () => cancelArrowPress();
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('blur', handleBlur);
      cancelArrowPress();
    };
  }, [cancelArrowPress]);

  useEffect(() => {
    if (!open) {
      cancelArrowPress();
    }
  }, [open, cancelArrowPress]);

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
        className="md:hidden absolute bottom-[calc(0.625rem+env(safe-area-inset-bottom,0px))] left-2.5 z-10 h-8 px-2.5 rounded-full bg-[#1b2028]/90 hover:bg-[#262d38] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] text-[11px] font-medium shadow-md shadow-black/40 backdrop-blur-sm inline-flex items-center gap-1.5 touch-manipulation select-none transition-colors"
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
      style={{ paddingBottom: 'calc(0.375rem + env(safe-area-inset-bottom, 0px))' }}
      className="w-full max-w-full min-w-0 shrink-0 overflow-hidden bg-[#161b22] border-t border-[#2d3540] px-1.5 pt-1.5 select-none z-20"
    >
      {/* Single Compact Horizontally Scrollable Row: Core TUI + Arrows + Enter/LF | agy keys & commands */}
      <div className="flex items-center gap-1.5 min-w-0 w-full">
        <ScrollableKeyStrip testId="mobile-keybar-primary-row">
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
            onClick={() => onSendInput('\x03')}
            data-testid="mkey-ctrl-c"
            title="Ctrl+C — Interrupt"
            className="h-8 px-2.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-600 border border-rose-500/35 font-mono text-[11.5px] font-semibold text-rose-200 active:text-white shrink-0 transition-colors"
          >
            ^C
          </button>

          <div className="h-4 w-px bg-[#2d3540] mx-0.5 shrink-0" />

          {/* 4 Arrow Keys: swipeable horizontally OR tap/hold to auto-repeat */}
          <div className="flex items-center gap-1 shrink-0">
            {ARROW_KEYS.map(({ id, label, seq, Icon }) => (
              <button
                key={id}
                type="button"
                data-testid={`mkey-${id}`}
                aria-label={label}
                title={`${label} (hold to repeat)`}
                onMouseDown={keepFocus}
                onPointerDown={(e) => handleArrowPointerDown(e, seq)}
                onPointerMove={handleArrowPointerMove}
                onPointerUp={handleArrowPointerUp}
                onPointerCancel={cancelArrowPress}
                onPointerLeave={cancelArrowPress}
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
            className="h-8 px-2.5 inline-flex items-center justify-center rounded-md bg-[#1b2028] hover:bg-[#262d38] active:bg-[#0069ff] border border-[#2d3540] font-mono text-[11px] font-semibold text-[#cbd5e1] active:text-white shrink-0 transition-colors"
          >
            LF
          </button>

          {/* Crisp | break denoting the agy section */}
          <div
            data-testid="mobile-keybar-agy-divider"
            aria-hidden="true"
            title="agy shortcuts"
            className="h-5 w-[2px] rounded-full bg-[#3b9eff]/50 mx-1.5 shrink-0"
          />

          {AGY_CONTROL_KEYS.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={keepFocus}
              onClick={() => onSendInput(item.seq)}
              data-testid={item.testId ?? `mkey-${item.id}`}
              title={item.title}
              className={`h-8 px-2.5 rounded-md border font-mono text-[11.5px] font-semibold active:bg-[#0069ff] active:text-white shrink-0 transition-colors ${
                item.accent
                  ? 'bg-[#0069ff]/20 hover:bg-[#0069ff]/30 border-[#0080ff]/45 text-[#bfdbfe]'
                  : 'bg-[#1b2028] hover:bg-[#262d38] border-[#2d3540] text-[#cbd5e1]'
              }`}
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
              className="h-8 px-2.5 rounded-md bg-[#0f172a] hover:bg-[#0069ff]/25 active:bg-[#0069ff] border border-[#0080ff]/35 font-mono text-[11.5px] font-medium text-[#93c5fd] hover:text-white active:text-white shrink-0 transition-colors"
            >
              {cmd.label}
            </button>
          ))}
        </ScrollableKeyStrip>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onToggleOpen}
          data-testid="mobile-keybar-collapse-btn"
          title="Hide touch keybar"
          aria-label="Hide touch keybar"
          className="h-8 w-7 inline-flex items-center justify-center rounded-md bg-[#1b2028] hover:bg-[#262d38] border border-[#2d3540] text-[#94a3b8] hover:text-[#f1f5f9] shrink-0 transition-colors"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
