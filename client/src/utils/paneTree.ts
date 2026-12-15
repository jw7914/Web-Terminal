export const MAX_PANES = 8;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;

export type SplitDirection = 'horizontal' | 'vertical';
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type PanePreset = 'single' | 'cols-2' | 'rows-2' | 'cols-3' | 'main-left' | 'grid-2x2';

export interface PaneLeaf {
  type: 'leaf';
  paneId: string;
  sessionId: string;
}

export interface PaneSplit {
  type: 'split';
  id: string;
  direction: SplitDirection;
  ratio: number;
  first: PaneNode;
  second: PaneNode;
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface PaneRect {
  paneId: string;
  sessionId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

let idCounter = 0;

function generateId(prefix: 'pane' | 'split'): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
}

export function createLeaf(sessionId: string, paneId?: string): PaneLeaf {
  return {
    type: 'leaf',
    paneId: paneId && paneId.trim() ? paneId : generateId('pane'),
    sessionId,
  };
}

function createSplit(
  direction: SplitDirection,
  first: PaneNode,
  second: PaneNode,
  ratio = 0.5,
  id?: string
): PaneSplit {
  return {
    type: 'split',
    id: id && id.trim() ? id : generateId('split'),
    direction,
    ratio: clampRatio(ratio),
    first,
    second,
  };
}

export function listLeaves(node: PaneNode | null): PaneLeaf[] {
  if (!node) return [];
  if (node.type === 'leaf') return [node];
  return [...listLeaves(node.first), ...listLeaves(node.second)];
}

export function countLeaves(node: PaneNode | null): number {
  if (!node) return 0;
  if (node.type === 'leaf') return 1;
  return countLeaves(node.first) + countLeaves(node.second);
}

export function findLeaf(node: PaneNode | null, paneId: string): PaneLeaf | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    return node.paneId === paneId ? node : null;
  }
  return findLeaf(node.first, paneId) ?? findLeaf(node.second, paneId);
}

export function findLeafBySession(node: PaneNode | null, sessionId: string): PaneLeaf | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    return node.sessionId === sessionId ? node : null;
  }
  return findLeafBySession(node.first, sessionId) ?? findLeafBySession(node.second, sessionId);
}

export function splitLeaf(
  root: PaneNode,
  targetPaneId: string,
  direction: SplitDirection,
  newSessionId: string,
  placement: 'before' | 'after' = 'after'
): { root: PaneNode; newPaneId: string } | null {
  if (!newSessionId) return null;
  if (countLeaves(root) >= MAX_PANES) return null;
  if (findLeafBySession(root, newSessionId) !== null) return null;
  if (findLeaf(root, targetPaneId) === null) return null;

  const newLeaf = createLeaf(newSessionId);

  const replace = (node: PaneNode): PaneNode => {
    if (node.type === 'leaf') {
      if (node.paneId !== targetPaneId) return node;
      return placement === 'before'
        ? createSplit(direction, newLeaf, node, 0.5)
        : createSplit(direction, node, newLeaf, 0.5);
    }
    const nextFirst = replace(node.first);
    const nextSecond = replace(node.second);
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return {
      ...node,
      first: nextFirst,
      second: nextSecond,
    };
  };

  return {
    root: replace(root),
    newPaneId: newLeaf.paneId,
  };
}

function firstLeafId(node: PaneNode): string {
  if (node.type === 'leaf') return node.paneId;
  return firstLeafId(node.first);
}

function lastLeafId(node: PaneNode): string {
  if (node.type === 'leaf') return node.paneId;
  return lastLeafId(node.second);
}

export function removeLeaf(
  root: PaneNode,
  paneId: string
): { root: PaneNode | null; nextFocusedPaneId: string | null } {
  if (root.type === 'leaf') {
    if (root.paneId === paneId) {
      return { root: null, nextFocusedPaneId: null };
    }
    return { root, nextFocusedPaneId: null };
  }

  let nextFocusedPaneId: string | null = null;
  let removed = false;

  const walk = (node: PaneNode): PaneNode | null => {
    if (node.type === 'leaf') {
      if (node.paneId === paneId) {
        removed = true;
        return null;
      }
      return node;
    }

    if (node.first.type === 'leaf' && node.first.paneId === paneId) {
      removed = true;
      nextFocusedPaneId = firstLeafId(node.second);
      return node.second;
    }

    if (node.second.type === 'leaf' && node.second.paneId === paneId) {
      removed = true;
      nextFocusedPaneId = lastLeafId(node.first);
      return node.first;
    }

    const nextFirst = walk(node.first);
    if (removed) {
      if (nextFirst === null) {
        nextFocusedPaneId = nextFocusedPaneId ?? firstLeafId(node.second);
        return node.second;
      }
      return nextFirst === node.first ? node : { ...node, first: nextFirst };
    }

    const nextSecond = walk(node.second);
    if (removed) {
      if (nextSecond === null) {
        nextFocusedPaneId = nextFocusedPaneId ?? lastLeafId(node.first);
        return node.first;
      }
      return nextSecond === node.second ? node : { ...node, second: nextSecond };
    }

    return node;
  };

  const nextRoot = walk(root);
  return { root: nextRoot, nextFocusedPaneId };
}

export function swapLeaves(root: PaneNode, paneIdA: string, paneIdB: string): PaneNode {
  if (paneIdA === paneIdB) return root;
  const leafA = findLeaf(root, paneIdA);
  const leafB = findLeaf(root, paneIdB);
  if (!leafA || !leafB) return root;

  const sessionA = leafA.sessionId;
  const sessionB = leafB.sessionId;

  const walk = (node: PaneNode): PaneNode => {
    if (node.type === 'leaf') {
      if (node.paneId === paneIdA) return { ...node, sessionId: sessionB };
      if (node.paneId === paneIdB) return { ...node, sessionId: sessionA };
      return node;
    }
    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };

  return walk(root);
}

export function replaceLeafSession(root: PaneNode, paneId: string, sessionId: string): PaneNode {
  if (!sessionId) return root;
  const target = findLeaf(root, paneId);
  if (!target) return root;
  if (target.sessionId === sessionId) return root;

  const existing = findLeafBySession(root, sessionId);
  if (existing && existing.paneId !== paneId) {
    return swapLeaves(root, paneId, existing.paneId);
  }

  const walk = (node: PaneNode): PaneNode => {
    if (node.type === 'leaf') {
      return node.paneId === paneId ? { ...node, sessionId } : node;
    }
    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };

  return walk(root);
}

function zoneToSplitParams(
  zone: Exclude<DropZone, 'center'>
): { direction: SplitDirection; placement: 'before' | 'after' } {
  switch (zone) {
    case 'left':
      return { direction: 'horizontal', placement: 'before' };
    case 'right':
      return { direction: 'horizontal', placement: 'after' };
    case 'top':
      return { direction: 'vertical', placement: 'before' };
    case 'bottom':
      return { direction: 'vertical', placement: 'after' };
  }
}

export function moveOrDropSession(
  root: PaneNode,
  draggedSessionId: string,
  targetPaneId: string,
  zone: DropZone
): { root: PaneNode; focusedPaneId: string } | null {
  if (!draggedSessionId) return null;
  const targetLeaf = findLeaf(root, targetPaneId);
  if (!targetLeaf) return null;

  const sourceLeaf = findLeafBySession(root, draggedSessionId);

  if (sourceLeaf) {
    if (sourceLeaf.paneId === targetPaneId) {
      return null;
    }

    if (zone === 'center') {
      return {
        root: swapLeaves(root, sourceLeaf.paneId, targetPaneId),
        focusedPaneId: targetPaneId,
      };
    }

    const removed = removeLeaf(root, sourceLeaf.paneId);
    if (!removed.root || !findLeaf(removed.root, targetPaneId)) {
      return null;
    }

    const { direction, placement } = zoneToSplitParams(zone);
    const splitRes = splitLeaf(removed.root, targetPaneId, direction, draggedSessionId, placement);
    if (!splitRes) return null;

    return {
      root: splitRes.root,
      focusedPaneId: splitRes.newPaneId,
    };
  }

  // External session (not currently mounted in tree)
  if (zone === 'center') {
    return {
      root: replaceLeafSession(root, targetPaneId, draggedSessionId),
      focusedPaneId: targetPaneId,
    };
  }

  const { direction, placement } = zoneToSplitParams(zone);
  const splitRes = splitLeaf(root, targetPaneId, direction, draggedSessionId, placement);
  if (!splitRes) return null;

  return {
    root: splitRes.root,
    focusedPaneId: splitRes.newPaneId,
  };
}

export function updateSplitRatio(root: PaneNode, splitId: string, ratio: number): PaneNode {
  const clamped = clampRatio(ratio);

  const walk = (node: PaneNode): PaneNode => {
    if (node.type === 'leaf') return node;
    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (node.id === splitId) {
      if (node.ratio === clamped && nextFirst === node.first && nextSecond === node.second) {
        return node;
      }
      return { ...node, ratio: clamped, first: nextFirst, second: nextSecond };
    }
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };

  return walk(root);
}

function countDirectionSpan(node: PaneNode, direction: SplitDirection): number {
  if (node.type === 'leaf') return 1;
  if (node.direction === direction) {
    return countDirectionSpan(node.first, direction) + countDirectionSpan(node.second, direction);
  }
  return 1;
}

export function equalizeSplits(root: PaneNode): PaneNode {
  if (root.type === 'leaf') return root;
  const firstSpan = countDirectionSpan(root.first, root.direction);
  const secondSpan = countDirectionSpan(root.second, root.direction);
  const balancedRatio = clampRatio(firstSpan / (firstSpan + secondSpan));

  return {
    ...root,
    ratio: balancedRatio,
    first: equalizeSplits(root.first),
    second: equalizeSplits(root.second),
  };
}

export function rotateSplitDirection(root: PaneNode, splitId: string): PaneNode {
  const walk = (node: PaneNode): PaneNode => {
    if (node.type === 'leaf') return node;
    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (node.id === splitId) {
      return {
        ...node,
        direction: node.direction === 'horizontal' ? 'vertical' : 'horizontal',
        first: nextFirst,
        second: nextSecond,
      };
    }
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };

  return walk(root);
}

export function applyPresetLayout(sessionIds: string[], preset: PanePreset): PaneNode | null {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of sessionIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      unique.push(id);
      if (unique.length >= MAX_PANES) break;
    }
  }

  if (unique.length === 0) return null;
  if (preset === 'single' || unique.length === 1) {
    return createLeaf(unique[0]);
  }

  if (preset === 'cols-2') {
    return createSplit('horizontal', createLeaf(unique[0]), createLeaf(unique[1]), 0.5);
  }

  if (preset === 'rows-2') {
    return createSplit('vertical', createLeaf(unique[0]), createLeaf(unique[1]), 0.5);
  }

  if (preset === 'cols-3') {
    if (unique.length === 2) {
      return createSplit('horizontal', createLeaf(unique[0]), createLeaf(unique[1]), 0.5);
    }
    return createSplit(
      'horizontal',
      createLeaf(unique[0]),
      createSplit('horizontal', createLeaf(unique[1]), createLeaf(unique[2]), 0.5),
      1 / 3
    );
  }

  if (preset === 'main-left') {
    if (unique.length === 2) {
      return createSplit('horizontal', createLeaf(unique[0]), createLeaf(unique[1]), 0.55);
    }
    return createSplit(
      'horizontal',
      createLeaf(unique[0]),
      createSplit('vertical', createLeaf(unique[1]), createLeaf(unique[2]), 0.5),
      0.55
    );
  }

  // grid-2x2: horizontal 0.5 of two vertical 0.5 splits
  if (unique.length === 2) {
    return createSplit('horizontal', createLeaf(unique[0]), createLeaf(unique[1]), 0.5);
  }
  if (unique.length === 3) {
    return createSplit(
      'horizontal',
      createSplit('vertical', createLeaf(unique[0]), createLeaf(unique[1]), 0.5),
      createLeaf(unique[2]),
      0.5
    );
  }
  return createSplit(
    'horizontal',
    createSplit('vertical', createLeaf(unique[0]), createLeaf(unique[1]), 0.5),
    createSplit('vertical', createLeaf(unique[2]), createLeaf(unique[3]), 0.5),
    0.5
  );
}

export function reconcilePaneTree(
  root: PaneNode | null,
  validSessionIds: string[] | Set<string>
): PaneNode | null {
  if (!root) return null;
  const validSet = validSessionIds instanceof Set ? validSessionIds : new Set(validSessionIds);
  const seenSessions = new Set<string>();

  const walk = (node: PaneNode): PaneNode | null => {
    if (node.type === 'leaf') {
      if (!validSet.has(node.sessionId) || seenSessions.has(node.sessionId)) {
        return null;
      }
      seenSessions.add(node.sessionId);
      return node;
    }

    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (!nextFirst && !nextSecond) return null;
    if (!nextFirst) return nextSecond;
    if (!nextSecond) return nextFirst;
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };

  return walk(root);
}

export function computeLeafRects(root: PaneNode): PaneRect[] {
  const rects: PaneRect[] = [];

  const walk = (node: PaneNode, x: number, y: number, w: number, h: number) => {
    if (node.type === 'leaf') {
      rects.push({
        paneId: node.paneId,
        sessionId: node.sessionId,
        x,
        y,
        w,
        h,
      });
      return;
    }

    const ratio = clampRatio(node.ratio);
    if (node.direction === 'horizontal') {
      const firstW = w * ratio;
      walk(node.first, x, y, firstW, h);
      walk(node.second, x + firstW, y, w - firstW, h);
    } else {
      const firstH = h * ratio;
      walk(node.first, x, y, w, firstH);
      walk(node.second, x, y + firstH, w, h - firstH);
    }
  };

  walk(root, 0, 0, 1, 1);
  return rects;
}

export function findAdjacentLeaf(
  root: PaneNode,
  focusedPaneId: string,
  direction: 'left' | 'right' | 'up' | 'down'
): string | null {
  const rects = computeLeafRects(root);
  const current = rects.find((r) => r.paneId === focusedPaneId);
  if (!current) return null;

  const eps = 1e-6;
  const curCx = current.x + current.w / 2;
  const curCy = current.y + current.h / 2;

  interface Candidate {
    paneId: string;
    hasOverlap: boolean;
    gap: number;
    perpDistance: number;
    overlap: number;
    coordOrder: number;
  }

  const candidates: Candidate[] = [];

  for (const other of rects) {
    if (other.paneId === current.paneId) continue;

    const otherCx = other.x + other.w / 2;
    const otherCy = other.y + other.h / 2;

    if (direction === 'right') {
      const gap = other.x - (current.x + current.w);
      if (gap < -eps) continue;
      const overlap = Math.min(current.y + current.h, other.y + other.h) - Math.max(current.y, other.y);
      candidates.push({
        paneId: other.paneId,
        hasOverlap: overlap > eps,
        gap: Math.max(0, gap),
        perpDistance: Math.abs(otherCy - curCy),
        overlap: Math.max(0, overlap),
        coordOrder: other.y,
      });
    } else if (direction === 'left') {
      const gap = current.x - (other.x + other.w);
      if (gap < -eps) continue;
      const overlap = Math.min(current.y + current.h, other.y + other.h) - Math.max(current.y, other.y);
      candidates.push({
        paneId: other.paneId,
        hasOverlap: overlap > eps,
        gap: Math.max(0, gap),
        perpDistance: Math.abs(otherCy - curCy),
        overlap: Math.max(0, overlap),
        coordOrder: other.y,
      });
    } else if (direction === 'down') {
      const gap = other.y - (current.y + current.h);
      if (gap < -eps) continue;
      const overlap = Math.min(current.x + current.w, other.x + other.w) - Math.max(current.x, other.x);
      candidates.push({
        paneId: other.paneId,
        hasOverlap: overlap > eps,
        gap: Math.max(0, gap),
        perpDistance: Math.abs(otherCx - curCx),
        overlap: Math.max(0, overlap),
        coordOrder: other.x,
      });
    } else {
      const gap = current.y - (other.y + other.h);
      if (gap < -eps) continue;
      const overlap = Math.min(current.x + current.w, other.x + other.w) - Math.max(current.x, other.x);
      candidates.push({
        paneId: other.paneId,
        hasOverlap: overlap > eps,
        gap: Math.max(0, gap),
        perpDistance: Math.abs(otherCx - curCx),
        overlap: Math.max(0, overlap),
        coordOrder: other.x,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    // 1. Prefer candidates that actually overlap along the perpendicular axis
    if (a.hasOverlap !== b.hasOverlap) return a.hasOverlap ? -1 : 1;
    // 2. Prefer directly adjacent panes (smallest gap along travel axis)
    if (Math.abs(a.gap - b.gap) > 1e-5) return a.gap - b.gap;
    // 3. Prefer closest center alignment on the perpendicular axis
    if (Math.abs(a.perpDistance - b.perpDistance) > 1e-5) return a.perpDistance - b.perpDistance;
    // 4. Prefer larger overlap
    if (Math.abs(a.overlap - b.overlap) > 1e-5) return b.overlap - a.overlap;
    // 5. Deterministic tie-breaker (top-most / left-most)
    return a.coordOrder - b.coordOrder;
  });

  return candidates[0].paneId;
}

export function serializePaneTree(root: PaneNode | null): string {
  if (!root) return '';
  return JSON.stringify(root);
}

const MAX_TREE_DEPTH = 32;

export function deserializePaneTree(raw: string | null): PaneNode | null {
  if (!raw || typeof raw !== 'string') return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const seenPaneIds = new Set<string>();
  const seenSplitIds = new Set<string>();
  const seenSessionIds = new Set<string>();
  let leafTotal = 0;

  const validate = (node: unknown, depth: number): PaneNode | null => {
    if (depth > MAX_TREE_DEPTH || !node || typeof node !== 'object' || Array.isArray(node)) {
      return null;
    }
    const rec = node as Record<string, unknown>;

    if (rec.type === 'leaf') {
      if (
        typeof rec.paneId !== 'string' ||
        rec.paneId.trim() === '' ||
        typeof rec.sessionId !== 'string' ||
        rec.sessionId.trim() === ''
      ) {
        return null;
      }
      if (seenPaneIds.has(rec.paneId) || seenSessionIds.has(rec.sessionId)) {
        return null;
      }
      leafTotal += 1;
      if (leafTotal > MAX_PANES) return null;

      seenPaneIds.add(rec.paneId);
      seenSessionIds.add(rec.sessionId);
      return {
        type: 'leaf',
        paneId: rec.paneId,
        sessionId: rec.sessionId,
      };
    }

    if (rec.type === 'split') {
      if (
        typeof rec.id !== 'string' ||
        rec.id.trim() === '' ||
        seenSplitIds.has(rec.id) ||
        (rec.direction !== 'horizontal' && rec.direction !== 'vertical') ||
        typeof rec.ratio !== 'number' ||
        !Number.isFinite(rec.ratio)
      ) {
        return null;
      }
      seenSplitIds.add(rec.id);

      const first = validate(rec.first, depth + 1);
      if (!first) return null;
      const second = validate(rec.second, depth + 1);
      if (!second) return null;

      return {
        type: 'split',
        id: rec.id,
        direction: rec.direction,
        ratio: clampRatio(rec.ratio),
        first,
        second,
      };
    }

    return null;
  };

  return validate(parsed, 0);
}
