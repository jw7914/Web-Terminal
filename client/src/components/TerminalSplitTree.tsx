import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PanelLeft,
  PanelRight,
  PanelTop,
  PanelBottom,
  ArrowLeftRight,
  Maximize2,
  Ban,
} from 'lucide-react';
import {
  MAX_PANES,
  clampRatio,
  findLeaf,
  findLeafBySession,
  listLeaves,
  type DropZone,
  type PaneLeaf,
  type PaneNode,
  type PaneSplit,
} from '../utils/paneTree';

export interface TerminalSplitTreeLeafRenderInfo {
  paneId: string;
  sessionId: string;
  paneIndex: number;
  totalPanes: number;
  isFocused: boolean;
  isZoomed: boolean;
}

export interface TerminalSplitTreeProps {
  root: PaneNode;
  focusedPaneId: string | null;
  zoomedPaneId: string | null;
  draggingSessionId: string | null;
  sessionNamesById: Record<string, string>;
  onUpdateRatio: (splitId: string, ratio: number) => void;
  onDropOnPane: (draggedSessionId: string, targetPaneId: string, zone: DropZone) => void;
  onLayoutResize: () => void;
  renderLeaf: (info: TerminalSplitTreeLeafRenderInfo) => React.ReactNode;
}

const EDGE_X_THRESHOLD = 0.28;
const EDGE_Y_THRESHOLD = 0.25;
const KEYBOARD_STEP = 0.05;

function computeDropZone(clientX: number, clientY: number, rect: DOMRect): DropZone {
  const width = Math.max(rect.width, 1);
  const height = Math.max(rect.height, 1);
  const rx = Math.max(0, Math.min(1, (clientX - rect.left) / width));
  const ry = Math.max(0, Math.min(1, (clientY - rect.top) / height));

  const candidates: Array<{ zone: Exclude<DropZone, 'center'>; score: number }> = [];
  if (rx < EDGE_X_THRESHOLD) candidates.push({ zone: 'left', score: rx / EDGE_X_THRESHOLD });
  if (rx > 1 - EDGE_X_THRESHOLD) {
    candidates.push({ zone: 'right', score: (1 - rx) / EDGE_X_THRESHOLD });
  }
  if (ry < EDGE_Y_THRESHOLD) candidates.push({ zone: 'top', score: ry / EDGE_Y_THRESHOLD });
  if (ry > 1 - EDGE_Y_THRESHOLD) {
    candidates.push({ zone: 'bottom', score: (1 - ry) / EDGE_Y_THRESHOLD });
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.score - b.score);
    return candidates[0].zone;
  }

  return 'center';
}

function getPreviewBoxStyle(zone: DropZone): React.CSSProperties {
  switch (zone) {
    case 'left':
      return { top: 6, bottom: 6, left: 6, width: 'calc(50% - 9px)' };
    case 'right':
      return { top: 6, bottom: 6, right: 6, width: 'calc(50% - 9px)' };
    case 'top':
      return { left: 6, right: 6, top: 6, height: 'calc(50% - 9px)' };
    case 'bottom':
      return { left: 6, right: 6, bottom: 6, height: 'calc(50% - 9px)' };
    case 'center':
    default:
      return { top: 6, bottom: 6, left: 6, right: 6 };
  }
}

function collectZoomPathIds(root: PaneNode, targetPaneId: string): Set<string> | null {
  const path = new Set<string>();

  const walk = (node: PaneNode): boolean => {
    if (node.type === 'leaf') {
      if (node.paneId === targetPaneId) {
        path.add(node.paneId);
        return true;
      }
      return false;
    }
    if (walk(node.first) || walk(node.second)) {
      path.add(node.id);
      return true;
    }
    return false;
  };

  return walk(root) ? path : null;
}

interface PaneDropCaptureProps {
  leaf: PaneLeaf;
  draggingSessionId: string;
  draggingSessionName?: string;
  isDraggedInTree: boolean;
  totalPanes: number;
  onDropOnPane: (draggedSessionId: string, targetPaneId: string, zone: DropZone) => void;
}

const PaneDropCapture: React.FC<PaneDropCaptureProps> = ({
  leaf,
  draggingSessionId,
  draggingSessionName,
  isDraggedInTree,
  totalPanes,
  onDropOnPane,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [hoverZone, setHoverZone] = useState<DropZone | null>(null);

  const isSelfPane = draggingSessionId === leaf.sessionId;
  const edgeBlockedByMax = !isDraggedInTree && totalPanes >= MAX_PANES;

  const isZoneAllowed = useCallback(
    (zone: DropZone | null): boolean => {
      if (!zone || isSelfPane) return false;
      if (zone !== 'center' && edgeBlockedByMax) return false;
      return true;
    },
    [edgeBlockedByMax, isSelfPane]
  );

  const resolveZoneFromEvent = (e: React.DragEvent<HTMLDivElement>): DropZone | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return computeDropZone(e.clientX, e.clientY, rect);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const nextZone = resolveZoneFromEvent(e);
    e.dataTransfer.dropEffect = isZoneAllowed(nextZone) ? 'move' : 'none';
    setHoverZone((prev) => (prev === nextZone ? prev : nextZone));
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setHoverZone(null);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();

    const sessionId =
      draggingSessionId ||
      e.dataTransfer.getData('application/x-web-terminal-session') ||
      e.dataTransfer.getData('text/plain');

    const zone = resolveZoneFromEvent(e) ?? hoverZone;
    setHoverZone(null);

    if (!sessionId || !zone) return;
    if (sessionId === leaf.sessionId) return;
    if (zone !== 'center' && edgeBlockedByMax) return;

    onDropOnPane(sessionId, leaf.paneId, zone);
  };

  const showDisabledMaxHint =
    hoverZone !== null && !isSelfPane && hoverZone !== 'center' && edgeBlockedByMax;
  const showActivePreview = hoverZone !== null && isZoneAllowed(hoverZone);

  const renderBadgeMeta = (zone: DropZone) => {
    switch (zone) {
      case 'left':
        return { label: 'Split Left', icon: <PanelLeft className="w-4 h-4 text-[#60a5fa]" /> };
      case 'right':
        return { label: 'Split Right', icon: <PanelRight className="w-4 h-4 text-[#60a5fa]" /> };
      case 'top':
        return { label: 'Split Top', icon: <PanelTop className="w-4 h-4 text-[#60a5fa]" /> };
      case 'bottom':
        return { label: 'Split Bottom', icon: <PanelBottom className="w-4 h-4 text-[#60a5fa]" /> };
      case 'center':
      default:
        return isDraggedInTree
          ? { label: 'Swap Panes', icon: <ArrowLeftRight className="w-4 h-4 text-[#60a5fa]" /> }
          : { label: 'Open Here', icon: <Maximize2 className="w-4 h-4 text-[#60a5fa]" /> };
    }
  };

  const badge = hoverZone ? renderBadgeMeta(hoverZone) : null;

  return (
    <div
      ref={overlayRef}
      data-testid={`pane-drop-capture-${leaf.paneId}`}
      data-drop-zone={showActivePreview && hoverZone ? hoverZone : ''}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="absolute inset-0 z-30 bg-transparent"
    >
      {showActivePreview && hoverZone && badge && (
        <div
          data-testid={`pane-drop-preview-${leaf.paneId}`}
          style={getPreviewBoxStyle(hoverZone)}
          className="pointer-events-none absolute rounded-lg bg-[#0069ff]/20 border-2 border-dashed border-[#3b9eff] shadow-[0_0_24px_rgba(0,105,255,0.22)] flex items-center justify-center transition-all duration-100"
        >
          <div className="px-3 py-1.5 rounded-lg bg-[#0f172a]/90 border border-[#3b9eff]/50 shadow-xl backdrop-blur-sm flex items-center gap-2 text-[#f1f5f9]">
            {badge.icon}
            <div className="flex flex-col min-w-0">
              <span className="text-[12px] font-semibold leading-tight whitespace-nowrap">
                {badge.label}
              </span>
              {draggingSessionName && (
                <span className="text-[10.5px] font-mono text-[#93c5fd] leading-tight mt-0.5 max-w-[140px] truncate">
                  {draggingSessionName}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {showDisabledMaxHint && (
        <div
          data-testid={`pane-drop-max-hint-${leaf.paneId}`}
          style={{ top: 6, bottom: 6, left: 6, right: 6 }}
          className="pointer-events-none absolute rounded-lg bg-[#0b1220]/45 border border-dashed border-amber-400/50 flex items-center justify-center"
        >
          <div className="px-3 py-1.5 rounded-lg bg-[#0f172a]/95 border border-amber-400/45 shadow-lg flex items-center gap-2 text-amber-200 text-[11.5px] font-medium">
            <Ban className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Max {MAX_PANES} panes — drop center to replace</span>
          </div>
        </div>
      )}
    </div>
  );
};

interface SplitBranchProps {
  node: PaneSplit;
  focusedPaneId: string | null;
  zoomedPaneId: string | null;
  zoomPathIds: Set<string> | null;
  draggingSessionId: string | null;
  isDraggedInTree: boolean;
  sessionNamesById: Record<string, string>;
  leafIndexMap: Map<string, number>;
  totalPanes: number;
  onUpdateRatio: (splitId: string, ratio: number) => void;
  onDropOnPane: (draggedSessionId: string, targetPaneId: string, zone: DropZone) => void;
  onLayoutResize: () => void;
  renderLeaf: (info: TerminalSplitTreeLeafRenderInfo) => React.ReactNode;
}

const SplitBranch: React.FC<SplitBranchProps> = ({
  node,
  focusedPaneId,
  zoomedPaneId,
  zoomPathIds,
  draggingSessionId,
  isDraggedInTree,
  sessionNamesById,
  leafIndexMap,
  totalPanes,
  onUpdateRatio,
  onDropOnPane,
  onLayoutResize,
  renderLeaf,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const rafRef = useRef<number | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  const onUpdateRatioRef = useRef(onUpdateRatio);
  const onLayoutResizeRef = useRef(onLayoutResize);
  onUpdateRatioRef.current = onUpdateRatio;
  onLayoutResizeRef.current = onLayoutResize;

  const scheduleResizeFit = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      onLayoutResizeRef.current();
    });
  }, []);

  useEffect(() => {
    return () => {
      if (cleanupDragRef.current) {
        cleanupDragRef.current();
        cleanupDragRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const isHorizontal = node.direction === 'horizontal';
  const ratio = clampRatio(node.ratio);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    if (cleanupDragRef.current) {
      cleanupDragRef.current();
      cleanupDragRef.current = null;
    }

    setIsDragging(true);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = isHorizontal ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const onPointerMove = (ev: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const raw = isHorizontal
        ? (ev.clientX - rect.left) / Math.max(rect.width, 1)
        : (ev.clientY - rect.top) / Math.max(rect.height, 1);
      onUpdateRatioRef.current(node.id, clampRatio(raw));
      scheduleResizeFit();
    };

    const finishDrag = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupDragRef.current = null;
      setIsDragging(false);
      scheduleResizeFit();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    cleanupDragRef.current = finishDrag;
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    onUpdateRatio(node.id, 0.5);
    scheduleResizeFit();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let nextRatio: number | null = null;
    if (isHorizontal) {
      if (e.key === 'ArrowLeft') nextRatio = clampRatio(ratio - KEYBOARD_STEP);
      else if (e.key === 'ArrowRight') nextRatio = clampRatio(ratio + KEYBOARD_STEP);
    } else {
      if (e.key === 'ArrowUp') nextRatio = clampRatio(ratio - KEYBOARD_STEP);
      else if (e.key === 'ArrowDown') nextRatio = clampRatio(ratio + KEYBOARD_STEP);
    }
    if (e.key === 'Home' || e.key === '0') {
      nextRatio = 0.5;
    }

    if (nextRatio !== null) {
      e.preventDefault();
      onUpdateRatio(node.id, nextRatio);
      scheduleResizeFit();
    }
  };

  const isZoomActive = zoomPathIds !== null;
  const isSelfHidden = isZoomActive && !zoomPathIds.has(node.id);
  const firstKey = node.first.type === 'leaf' ? node.first.paneId : node.first.id;
  const secondKey = node.second.type === 'leaf' ? node.second.paneId : node.second.id;
  const firstInZoomPath = isZoomActive && zoomPathIds.has(firstKey);
  const secondInZoomPath = isZoomActive && zoomPathIds.has(secondKey);

  const firstWrapperClass = isZoomActive
    ? firstInZoomPath
      ? 'flex flex-1 min-w-0 min-h-0'
      : 'hidden'
    : 'flex shrink-0 grow-0 min-w-0 min-h-0';

  const firstWrapperStyle: React.CSSProperties | undefined = isZoomActive
    ? undefined
    : { flexBasis: `${ratio * 100}%` };

  const secondWrapperClass = isZoomActive
    ? secondInZoomPath
      ? 'flex flex-1 min-w-0 min-h-0'
      : 'hidden'
    : 'flex flex-1 min-w-0 min-h-0';

  return (
    <div
      ref={containerRef}
      data-testid={`pane-split-${node.id}`}
      data-split-direction={node.direction}
      className={
        isSelfHidden
          ? 'hidden'
          : `flex flex-1 min-w-0 min-h-0 w-full bg-[#0b1220] ${isHorizontal ? 'flex-row' : 'flex-col'}`
      }
    >
      {/* First Child */}
      <div key="first" style={firstWrapperStyle} className={firstWrapperClass}>
        <SplitTreeNode
          node={node.first}
          focusedPaneId={focusedPaneId}
          zoomedPaneId={zoomedPaneId}
          zoomPathIds={zoomPathIds}
          draggingSessionId={draggingSessionId}
          isDraggedInTree={isDraggedInTree}
          sessionNamesById={sessionNamesById}
          leafIndexMap={leafIndexMap}
          totalPanes={totalPanes}
          onUpdateRatio={onUpdateRatio}
          onDropOnPane={onDropOnPane}
          onLayoutResize={onLayoutResize}
          renderLeaf={renderLeaf}
        />
      </div>

      {/* Resize Divider (CSS hidden while a pane is zoomed so sibling DOM tree never shifts) */}
      <div
        key="divider"
        role="separator"
        tabIndex={isZoomActive ? -1 : 0}
        aria-hidden={isZoomActive ? 'true' : undefined}
        data-testid={`pane-split-divider-${node.id}`}
        aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={15}
        aria-valuemax={85}
        aria-label={`Resize ${isHorizontal ? 'side-by-side' : 'stacked'} terminal split (double-click to reset)`}
        title="Drag to resize • Double-click to reset 50/50"
        onPointerDown={handlePointerDown}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        className={
          isZoomActive
            ? 'hidden'
            : `group relative shrink-0 select-none touch-none flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#3b9eff] ${
                isHorizontal
                  ? 'w-[6px] cursor-col-resize border-x border-[#1e2c45]/70'
                  : 'h-[6px] cursor-row-resize border-y border-[#1e2c45]/70'
              } ${
                isDragging
                  ? 'bg-[#0069ff]/55 border-[#3b9eff]'
                  : 'bg-[#111927] hover:bg-[#0069ff]/35 hover:border-[#3b9eff]/70'
              }`
        }
      >
        <span
          className={`rounded-full transition-colors ${
            isHorizontal ? 'w-[2px] h-7' : 'h-[2px] w-7'
          } ${
            isDragging
              ? 'bg-[#3b9eff]'
              : 'bg-[#334155] group-hover:bg-[#60a5fa] group-focus-visible:bg-[#60a5fa]'
          }`}
        />
      </div>

      {/* Second Child */}
      <div key="second" className={secondWrapperClass}>
        <SplitTreeNode
          node={node.second}
          focusedPaneId={focusedPaneId}
          zoomedPaneId={zoomedPaneId}
          zoomPathIds={zoomPathIds}
          draggingSessionId={draggingSessionId}
          isDraggedInTree={isDraggedInTree}
          sessionNamesById={sessionNamesById}
          leafIndexMap={leafIndexMap}
          totalPanes={totalPanes}
          onUpdateRatio={onUpdateRatio}
          onDropOnPane={onDropOnPane}
          onLayoutResize={onLayoutResize}
          renderLeaf={renderLeaf}
        />
      </div>
    </div>
  );
};

interface SplitTreeNodeProps {
  node: PaneNode;
  focusedPaneId: string | null;
  zoomedPaneId: string | null;
  zoomPathIds: Set<string> | null;
  draggingSessionId: string | null;
  isDraggedInTree: boolean;
  sessionNamesById: Record<string, string>;
  leafIndexMap: Map<string, number>;
  totalPanes: number;
  onUpdateRatio: (splitId: string, ratio: number) => void;
  onDropOnPane: (draggedSessionId: string, targetPaneId: string, zone: DropZone) => void;
  onLayoutResize: () => void;
  renderLeaf: (info: TerminalSplitTreeLeafRenderInfo) => React.ReactNode;
}

const SplitTreeNode: React.FC<SplitTreeNodeProps> = ({
  node,
  focusedPaneId,
  zoomedPaneId,
  zoomPathIds,
  draggingSessionId,
  isDraggedInTree,
  sessionNamesById,
  leafIndexMap,
  totalPanes,
  onUpdateRatio,
  onDropOnPane,
  onLayoutResize,
  renderLeaf,
}) => {
  if (node.type === 'split') {
    return (
      <SplitBranch
        key={node.id}
        node={node}
        focusedPaneId={focusedPaneId}
        zoomedPaneId={zoomedPaneId}
        zoomPathIds={zoomPathIds}
        draggingSessionId={draggingSessionId}
        isDraggedInTree={isDraggedInTree}
        sessionNamesById={sessionNamesById}
        leafIndexMap={leafIndexMap}
        totalPanes={totalPanes}
        onUpdateRatio={onUpdateRatio}
        onDropOnPane={onDropOnPane}
        onLayoutResize={onLayoutResize}
        renderLeaf={renderLeaf}
      />
    );
  }

  const isZoomActive = zoomPathIds !== null;
  const isZoomed = zoomedPaneId === node.paneId && isZoomActive;
  const isHidden = isZoomActive && !isZoomed;
  const paneIndex = leafIndexMap.get(node.paneId) ?? 0;
  const isFocused = focusedPaneId === node.paneId;

  return (
    <div
      key={node.paneId}
      data-testid={`pane-leaf-${node.paneId}`}
      data-session-id={node.sessionId}
      data-focused={isFocused ? 'true' : 'false'}
      data-zoomed={isZoomed ? 'true' : 'false'}
      className={
        isHidden
          ? 'hidden'
          : 'relative flex flex-1 min-w-0 min-h-0 w-full overflow-hidden bg-[#0b1220]'
      }
    >
      {renderLeaf({
        paneId: node.paneId,
        sessionId: node.sessionId,
        paneIndex,
        totalPanes,
        isFocused,
        isZoomed,
      })}

      {draggingSessionId !== null && !isHidden && (
        <PaneDropCapture
          leaf={node}
          draggingSessionId={draggingSessionId}
          draggingSessionName={sessionNamesById[draggingSessionId]}
          isDraggedInTree={isDraggedInTree}
          totalPanes={totalPanes}
          onDropOnPane={onDropOnPane}
        />
      )}
    </div>
  );
};

export const TerminalSplitTree: React.FC<TerminalSplitTreeProps> = ({
  root,
  focusedPaneId,
  zoomedPaneId,
  draggingSessionId,
  sessionNamesById,
  onUpdateRatio,
  onDropOnPane,
  onLayoutResize,
  renderLeaf,
}) => {
  const leaves = useMemo(() => listLeaves(root), [root]);

  const leafIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    leaves.forEach((leaf, idx) => {
      map.set(leaf.paneId, idx);
    });
    return map;
  }, [leaves]);

  const zoomPathIds = useMemo(() => {
    if (!zoomedPaneId) return null;
    if (!findLeaf(root, zoomedPaneId)) return null;
    return collectZoomPathIds(root, zoomedPaneId);
  }, [root, zoomedPaneId]);

  const isDraggedInTree = useMemo(() => {
    if (!draggingSessionId) return false;
    return findLeafBySession(root, draggingSessionId) !== null;
  }, [draggingSessionId, root]);

  const onLayoutResizeRef = useRef(onLayoutResize);
  onLayoutResizeRef.current = onLayoutResize;

  // Trigger terminal re-fit whenever zoom toggles cleanly
  const prevZoomRef = useRef<string | null>(zoomedPaneId);
  useEffect(() => {
    if (prevZoomRef.current !== zoomedPaneId) {
      prevZoomRef.current = zoomedPaneId;
      const raf = window.requestAnimationFrame(() => {
        onLayoutResizeRef.current();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [zoomedPaneId]);

  return (
    <div
      data-testid="terminal-split-tree"
      data-pane-count={leaves.length}
      data-zoomed-pane={zoomPathIds ? zoomedPaneId ?? '' : ''}
      className="flex flex-1 min-w-0 min-h-0 w-full h-full overflow-hidden bg-[#0b1220]"
    >
      <SplitTreeNode
        node={root}
        focusedPaneId={focusedPaneId}
        zoomedPaneId={zoomedPaneId}
        zoomPathIds={zoomPathIds}
        draggingSessionId={draggingSessionId}
        isDraggedInTree={isDraggedInTree}
        sessionNamesById={sessionNamesById}
        leafIndexMap={leafIndexMap}
        totalPanes={leaves.length}
        onUpdateRatio={onUpdateRatio}
        onDropOnPane={onDropOnPane}
        onLayoutResize={onLayoutResize}
        renderLeaf={renderLeaf}
      />
    </div>
  );
};
