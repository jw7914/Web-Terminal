import React, { useState, useRef, useMemo } from 'react';
import {
  PanelLeft,
  PanelRight,
  PanelTop,
  PanelBottom,
  ArrowLeftRight,
  ArrowUpDown,
  Maximize2,
} from 'lucide-react';

export type TerminalSplitDirection = 'horizontal' | 'vertical';
export type TerminalDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type TerminalDropTargetPane = 'primary' | 'secondary' | null;

export interface TerminalDropAction {
  zone: TerminalDropZone;
  targetPane: TerminalDropTargetPane;
}

interface TerminalDropOverlayProps {
  draggingSessionId: string;
  draggingSessionName?: string;
  primarySessionId: string | null;
  secondarySessionId: string | null;
  splitMode: boolean;
  splitDirection: TerminalSplitDirection;
  terminalSplitRatio: number;
  onDropSession: (sessionId: string, action: TerminalDropAction) => void;
  onDragEndCleanup: () => void;
}

interface ComputedPreview {
  zone: TerminalDropZone;
  targetPane: TerminalDropTargetPane;
  label: string;
  kind: 'split-left' | 'split-right' | 'split-top' | 'split-bottom' | 'swap' | 'open';
}

function computeZoneFromPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  splitMode: boolean,
  splitDirection: TerminalSplitDirection,
  terminalSplitRatio: number
): TerminalDropAction {
  const width = Math.max(rect.width, 1);
  const height = Math.max(rect.height, 1);
  const rx = Math.max(0, Math.min(1, (clientX - rect.left) / width));
  const ry = Math.max(0, Math.min(1, (clientY - rect.top) / height));

  const edgeX = 0.28;
  const edgeY = 0.25;

  const candidates: Array<{ zone: TerminalDropZone; score: number }> = [];
  if (rx < edgeX) candidates.push({ zone: 'left', score: rx / edgeX });
  if (rx > 1 - edgeX) candidates.push({ zone: 'right', score: (1 - rx) / edgeX });
  if (ry < edgeY) candidates.push({ zone: 'top', score: ry / edgeY });
  if (ry > 1 - edgeY) candidates.push({ zone: 'bottom', score: (1 - ry) / edgeY });

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.score - b.score);
    return { zone: candidates[0].zone, targetPane: null };
  }

  if (!splitMode) {
    return { zone: 'center', targetPane: 'primary' };
  }

  const targetPane: TerminalDropTargetPane =
    splitDirection === 'horizontal'
      ? rx * 100 < terminalSplitRatio
        ? 'primary'
        : 'secondary'
      : ry * 100 < terminalSplitRatio
        ? 'primary'
        : 'secondary';

  return { zone: 'center', targetPane };
}

function resolvePreview(
  draggingSessionId: string,
  primarySessionId: string | null,
  secondarySessionId: string | null,
  splitMode: boolean,
  action: TerminalDropAction | null
): ComputedPreview | null {
  if (!action) return null;

  // Single pane: dragging the only active session onto itself is a no-op (no duplicate split)
  if (!splitMode && draggingSessionId === primarySessionId) {
    return null;
  }

  const { zone, targetPane } = action;

  if (zone === 'left') {
    return { zone, targetPane: null, label: 'Split Left', kind: 'split-left' };
  }
  if (zone === 'right') {
    return { zone, targetPane: null, label: 'Split Right', kind: 'split-right' };
  }
  if (zone === 'top') {
    return { zone, targetPane: null, label: 'Split Top', kind: 'split-top' };
  }
  if (zone === 'bottom') {
    return { zone, targetPane: null, label: 'Split Bottom', kind: 'split-bottom' };
  }

  // Center zone
  if (!splitMode) {
    return { zone: 'center', targetPane: 'primary', label: 'Open Here', kind: 'open' };
  }

  const isDraggingPrimary = draggingSessionId === primarySessionId;
  const isDraggingSecondary = draggingSessionId === secondarySessionId;

  if (isDraggingPrimary && targetPane === 'primary') return null;
  if (isDraggingSecondary && targetPane === 'secondary') return null;

  if (isDraggingPrimary || isDraggingSecondary) {
    return { zone: 'center', targetPane, label: 'Swap Panes', kind: 'swap' };
  }

  return { zone: 'center', targetPane, label: 'Open Here', kind: 'open' };
}

export const TerminalDropOverlay: React.FC<TerminalDropOverlayProps> = ({
  draggingSessionId,
  draggingSessionName,
  primarySessionId,
  secondarySessionId,
  splitMode,
  splitDirection,
  terminalSplitRatio,
  onDropSession,
  onDragEndCleanup,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const [hoverAction, setHoverAction] = useState<TerminalDropAction | null>(null);

  const preview = useMemo(
    () =>
      resolvePreview(
        draggingSessionId,
        primarySessionId,
        secondarySessionId,
        splitMode,
        hoverAction
      ),
    [draggingSessionId, primarySessionId, secondarySessionId, splitMode, hoverAction]
  );

  const updateFromEvent = (e: React.DragEvent<HTMLDivElement>): TerminalDropAction | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return computeZoneFromPoint(
      e.clientX,
      e.clientY,
      rect,
      splitMode,
      splitDirection,
      terminalSplitRatio
    );
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const nextAction = updateFromEvent(e);
    const nextPreview = resolvePreview(
      draggingSessionId,
      primarySessionId,
      secondarySessionId,
      splitMode,
      nextAction
    );
    e.dataTransfer.dropEffect = nextPreview ? 'move' : 'none';
    setHoverAction((prev) => {
      if (
        prev &&
        nextAction &&
        prev.zone === nextAction.zone &&
        prev.targetPane === nextAction.targetPane
      ) {
        return prev;
      }
      return nextAction;
    });
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setHoverAction(null);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const sessionId =
      draggingSessionId ||
      e.dataTransfer.getData('application/x-web-terminal-session') ||
      e.dataTransfer.getData('text/plain');

    const action = updateFromEvent(e) ?? hoverAction;
    const resolved = sessionId
      ? resolvePreview(sessionId, primarySessionId, secondarySessionId, splitMode, action)
      : null;

    setHoverAction(null);
    if (sessionId && action && resolved) {
      onDropSession(sessionId, action);
    }
    onDragEndCleanup();
  };

  const getHighlightStyle = (): React.CSSProperties => {
    if (!preview) return {};
    switch (preview.zone) {
      case 'left':
        return { top: 6, bottom: 6, left: 6, width: 'calc(50% - 9px)' };
      case 'right':
        return { top: 6, bottom: 6, right: 6, width: 'calc(50% - 9px)' };
      case 'top':
        return { left: 6, right: 6, top: 6, height: 'calc(50% - 9px)' };
      case 'bottom':
        return { left: 6, right: 6, bottom: 6, height: 'calc(50% - 9px)' };
      case 'center':
      default: {
        if (!splitMode || !preview.targetPane) {
          return { top: 6, bottom: 6, left: 6, right: 6 };
        }
        if (splitDirection === 'horizontal') {
          if (preview.targetPane === 'primary') {
            return {
              top: 6,
              bottom: 6,
              left: 6,
              width: `calc(${terminalSplitRatio}% - 9px)`,
            };
          }
          return {
            top: 6,
            bottom: 6,
            right: 6,
            width: `calc(${100 - terminalSplitRatio}% - 9px)`,
          };
        }
        // Vertical split
        if (preview.targetPane === 'primary') {
          return {
            left: 6,
            right: 6,
            top: 6,
            height: `calc(${terminalSplitRatio}% - 9px)`,
          };
        }
        return {
          left: 6,
          right: 6,
          bottom: 6,
          height: `calc(${100 - terminalSplitRatio}% - 9px)`,
        };
      }
    }
  };

  const renderIcon = () => {
    if (!preview) return null;
    switch (preview.kind) {
      case 'split-left':
        return <PanelLeft className="w-4 h-4 text-[#60a5fa]" />;
      case 'split-right':
        return <PanelRight className="w-4 h-4 text-[#60a5fa]" />;
      case 'split-top':
        return <PanelTop className="w-4 h-4 text-[#60a5fa]" />;
      case 'split-bottom':
        return <PanelBottom className="w-4 h-4 text-[#60a5fa]" />;
      case 'swap':
        return splitDirection === 'vertical' ? (
          <ArrowUpDown className="w-4 h-4 text-[#60a5fa]" />
        ) : (
          <ArrowLeftRight className="w-4 h-4 text-[#60a5fa]" />
        );
      case 'open':
      default:
        return <Maximize2 className="w-4 h-4 text-[#60a5fa]" />;
    }
  };

  return (
    <div
      ref={overlayRef}
      data-testid="terminal-drop-capture"
      data-drop-zone={preview?.zone ?? ''}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="absolute inset-0 z-30 bg-transparent"
    >
      {preview && (
        <div
          data-testid="terminal-drop-preview"
          style={getHighlightStyle()}
          className="pointer-events-none absolute rounded-lg bg-[#0069ff]/20 border-2 border-dashed border-[#3b9eff] shadow-[0_0_24px_rgba(0,105,255,0.22)] flex items-center justify-center transition-all duration-100"
        >
          <div className="px-3.5 py-2 rounded-lg bg-[#0f172a]/90 border border-[#3b9eff]/50 shadow-xl backdrop-blur-sm flex items-center gap-2 text-[#f1f5f9]">
            {renderIcon()}
            <div className="flex flex-col">
              <span className="text-[12.5px] font-semibold leading-tight">{preview.label}</span>
              {draggingSessionName && (
                <span className="text-[10.5px] font-mono text-[#93c5fd] leading-tight mt-0.5 max-w-[160px] truncate">
                  {draggingSessionName}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
