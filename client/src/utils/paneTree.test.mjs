import assert from 'node:assert/strict';
import {
  MAX_PANES,
  MIN_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  createLeaf,
  listLeaves,
  countLeaves,
  findLeaf,
  findLeafBySession,
  splitLeaf,
  removeLeaf,
  replaceLeafSession,
  swapLeaves,
  moveOrDropSession,
  updateSplitRatio,
  equalizeSplits,
  rotateSplitDirection,
  applyPresetLayout,
  reconcilePaneTree,
  computeLeafRects,
  findAdjacentLeaf,
  serializePaneTree,
  deserializePaneTree,
} from './paneTree.ts';

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(err);
  }
}

function assertApprox(actual, expected, tolerance = 1e-4, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${msg ? `${msg}: ` : ''}expected ~${expected}, got ${actual}`
  );
}

console.log('Running paneTree.ts unit tests...');

runTest('createLeaf, listLeaves, countLeaves, findLeaf, findLeafBySession', () => {
  const leaf = createLeaf('s1', 'p1');
  assert.deepEqual(leaf, { type: 'leaf', paneId: 'p1', sessionId: 's1' });
  assert.equal(countLeaves(null), 0);
  assert.deepEqual(listLeaves(null), []);
  assert.equal(countLeaves(leaf), 1);
  assert.deepEqual(listLeaves(leaf), [leaf]);
  assert.deepEqual(findLeaf(leaf, 'p1'), leaf);
  assert.equal(findLeaf(leaf, 'missing'), null);
  assert.deepEqual(findLeafBySession(leaf, 's1'), leaf);
  assert.equal(findLeafBySession(leaf, 'missing'), null);
});

runTest('splitLeaf nested splits, placement before/after, and immutability', () => {
  const leaf1 = createLeaf('s1', 'p1');
  const step1 = splitLeaf(leaf1, 'p1', 'horizontal', 's2', 'after');
  assert.ok(step1);
  assert.equal(countLeaves(step1.root), 2);
  assert.deepEqual(
    listLeaves(step1.root).map((l) => l.sessionId),
    ['s1', 's2']
  );
  // Original untouched
  assert.equal(countLeaves(leaf1), 1);

  const step2 = splitLeaf(step1.root, step1.newPaneId, 'vertical', 's3', 'before');
  assert.ok(step2);
  assert.equal(countLeaves(step2.root), 3);
  assert.deepEqual(
    listLeaves(step2.root).map((l) => l.sessionId),
    ['s1', 's3', 's2']
  );

  // Rejects duplicate session or unknown target pane
  assert.equal(splitLeaf(step2.root, 'p1', 'horizontal', 's2'), null);
  assert.equal(splitLeaf(step2.root, 'unknown-pane', 'horizontal', 's4'), null);
});

runTest('splitLeaf enforces MAX_PANES = 8 cap', () => {
  assert.equal(MAX_PANES, 8);
  let tree = createLeaf('s1', 'p1');
  let lastPaneId = 'p1';
  for (let i = 2; i <= MAX_PANES; i += 1) {
    const res = splitLeaf(tree, lastPaneId, i % 2 === 0 ? 'horizontal' : 'vertical', `s${i}`);
    assert.ok(res, `split ${i} should succeed`);
    tree = res.root;
    lastPaneId = res.newPaneId;
  }
  assert.equal(countLeaves(tree), MAX_PANES);

  // 9th pane must be rejected
  const blocked = splitLeaf(tree, lastPaneId, 'horizontal', 's9');
  assert.equal(blocked, null);
  assert.equal(countLeaves(tree), MAX_PANES);
});

runTest('removeLeaf collapses parent splits and picks nearest sibling focus', () => {
  const leaf1 = createLeaf('s1', 'p1');
  assert.deepEqual(removeLeaf(leaf1, 'p1'), { root: null, nextFocusedPaneId: null });

  const s12 = splitLeaf(leaf1, 'p1', 'horizontal', 's2', 'after');
  const s123 = splitLeaf(s12.root, s12.newPaneId, 'vertical', 's3', 'after');
  assert.ok(s123);
  const pane2Id = s12.newPaneId;
  const pane3Id = s123.newPaneId;

  // Removing pane3 should collapse inner split -> sibling is pane2
  const afterRemove3 = removeLeaf(s123.root, pane3Id);
  assert.ok(afterRemove3.root);
  assert.equal(afterRemove3.nextFocusedPaneId, pane2Id);
  assert.deepEqual(
    listLeaves(afterRemove3.root).map((l) => l.sessionId),
    ['s1', 's2']
  );

  // Removing pane1 from 3-pane tree -> sibling subtree starts with pane2
  const afterRemove1 = removeLeaf(s123.root, 'p1');
  assert.ok(afterRemove1.root);
  assert.equal(afterRemove1.nextFocusedPaneId, pane2Id);
  assert.equal(afterRemove1.root.type, 'split');
  assert.deepEqual(
    listLeaves(afterRemove1.root).map((l) => l.sessionId),
    ['s2', 's3']
  );
});

runTest('replaceLeafSession and swapLeaves never create duplicate sessions', () => {
  const base = applyPresetLayout(['s1', 's2', 's3'], 'cols-3');
  assert.ok(base);
  const [p1, p2, p3] = listLeaves(base);

  // Replacing with external session
  const replaced = replaceLeafSession(base, p2.paneId, 's99');
  assert.deepEqual(
    listLeaves(replaced).map((l) => l.sessionId),
    ['s1', 's99', 's3']
  );

  // Replacing with already-open session swaps cleanly
  const swappedViaReplace = replaceLeafSession(base, p1.paneId, 's3');
  assert.deepEqual(
    listLeaves(swappedViaReplace).map((l) => l.sessionId),
    ['s3', 's2', 's1']
  );

  // Direct swapLeaves
  const swappedDirect = swapLeaves(base, p1.paneId, p3.paneId);
  assert.deepEqual(
    listLeaves(swappedDirect).map((l) => l.sessionId),
    ['s3', 's2', 's1']
  );
});

runTest('moveOrDropSession handles self no-op, swap, re-split existing pane, and external drops', () => {
  const base = applyPresetLayout(['s1', 's2', 's3'], 'cols-3');
  assert.ok(base);
  const [p1, p2, p3] = listLeaves(base);

  // Dropping pane onto itself is a no-op
  assert.equal(moveOrDropSession(base, 's1', p1.paneId, 'center'), null);
  assert.equal(moveOrDropSession(base, 's1', p1.paneId, 'right'), null);

  // Dropping existing pane on center swaps
  const centerSwap = moveOrDropSession(base, 's1', p3.paneId, 'center');
  assert.ok(centerSwap);
  assert.equal(centerSwap.focusedPaneId, p3.paneId);
  assert.deepEqual(
    listLeaves(centerSwap.root).map((l) => l.sessionId),
    ['s3', 's2', 's1']
  );

  // Dropping existing pane on edge moves it cleanly (count remains 3!)
  const edgeMove = moveOrDropSession(base, 's1', p3.paneId, 'bottom');
  assert.ok(edgeMove);
  assert.equal(countLeaves(edgeMove.root), 3);
  assert.deepEqual(
    listLeaves(edgeMove.root).map((l) => l.sessionId),
    ['s2', 's3', 's1']
  );
  assert.equal(findLeaf(edgeMove.root, edgeMove.focusedPaneId)?.sessionId, 's1');

  // Dropping external session on center replaces target
  const extCenter = moveOrDropSession(base, 's9', p2.paneId, 'center');
  assert.ok(extCenter);
  assert.equal(extCenter.focusedPaneId, p2.paneId);
  assert.deepEqual(
    listLeaves(extCenter.root).map((l) => l.sessionId),
    ['s1', 's9', 's3']
  );

  // Dropping external session on left splits before target
  const extLeft = moveOrDropSession(base, 's9', p2.paneId, 'left');
  assert.ok(extLeft);
  assert.equal(countLeaves(extLeft.root), 4);
  assert.deepEqual(
    listLeaves(extLeft.root).map((l) => l.sessionId),
    ['s1', 's9', 's2', 's3']
  );

  // At MAX_PANES = 8: external edge drop is rejected, but internal move & external center replace succeed!
  let full = createLeaf('s1', 'p1');
  let lastId = 'p1';
  for (let i = 2; i <= MAX_PANES; i += 1) {
    const res = splitLeaf(full, lastId, 'horizontal', `s${i}`);
    full = res.root;
    lastId = res.newPaneId;
  }
  const fullLeaves = listLeaves(full);
  assert.equal(moveOrDropSession(full, 's99', fullLeaves[0].paneId, 'right'), null);
  const fullCenterReplace = moveOrDropSession(full, 's99', fullLeaves[0].paneId, 'center');
  assert.ok(fullCenterReplace);
  assert.equal(countLeaves(fullCenterReplace.root), MAX_PANES);
  const fullInternalMove = moveOrDropSession(full, 's1', fullLeaves[7].paneId, 'top');
  assert.ok(fullInternalMove);
  assert.equal(countLeaves(fullInternalMove.root), MAX_PANES);
});

runTest('updateSplitRatio clamps 0.15..0.85 and rotateSplitDirection flips axis', () => {
  const base = applyPresetLayout(['s1', 's2'], 'cols-2');
  assert.ok(base && base.type === 'split');

  const low = updateSplitRatio(base, base.id, 0.02);
  assert.equal(low.type, 'split');
  assert.equal(low.ratio, MIN_SPLIT_RATIO);

  const high = updateSplitRatio(base, base.id, 0.99);
  assert.equal(high.type, 'split');
  assert.equal(high.ratio, MAX_SPLIT_RATIO);

  const rotated = rotateSplitDirection(base, base.id);
  assert.equal(rotated.type, 'split');
  assert.equal(rotated.direction, 'vertical');
});

runTest('equalizeSplits produces true 33/33/33 on 3-column chain and balanced mixed splits', () => {
  // Build unbalanced 3-column horizontal tree (50% / 25% / 25%)
  const l1 = createLeaf('s1', 'p1');
  const s12 = splitLeaf(l1, 'p1', 'horizontal', 's2', 'after');
  const s123 = splitLeaf(s12.root, s12.newPaneId, 'horizontal', 's3', 'after');
  assert.ok(s123);

  const equalized3 = equalizeSplits(s123.root);
  const rects3 = computeLeafRects(equalized3);
  assert.equal(rects3.length, 3);
  for (const r of rects3) {
    assertApprox(r.w, 1 / 3, 1e-4, `pane ${r.sessionId} width`);
    assertApprox(r.h, 1, 1e-4, `pane ${r.sessionId} height`);
  }

  // Equalize main-left (0.55 left + 2 stacked right) -> 0.5 left + 0.5 right (each right 0.5 tall)
  const mainLeft = applyPresetLayout(['s1', 's2', 's3'], 'main-left');
  assert.ok(mainLeft);
  const eqMain = equalizeSplits(mainLeft);
  const rectsMain = computeLeafRects(eqMain);
  assertApprox(rectsMain[0].w, 0.5, 1e-4);
  assertApprox(rectsMain[0].h, 1, 1e-4);
  assertApprox(rectsMain[1].w, 0.5, 1e-4);
  assertApprox(rectsMain[1].h, 0.5, 1e-4);
  assertApprox(rectsMain[2].w, 0.5, 1e-4);
  assertApprox(rectsMain[2].h, 0.5, 1e-4);
});

runTest('applyPresetLayout covers single, cols-2, rows-2, cols-3, main-left, grid-2x2', () => {
  assert.equal(applyPresetLayout([], 'cols-2'), null);

  const single = applyPresetLayout(['s1', 's2'], 'single');
  assert.equal(countLeaves(single), 1);

  const cols2 = applyPresetLayout(['s1', 's2'], 'cols-2');
  assert.equal(cols2?.type, 'split');
  assert.equal(cols2.direction, 'horizontal');

  const rows2 = applyPresetLayout(['s1', 's2'], 'rows-2');
  assert.equal(rows2?.type, 'split');
  assert.equal(rows2.direction, 'vertical');

  const cols3 = applyPresetLayout(['s1', 's2', 's3'], 'cols-3');
  const cols3Rects = computeLeafRects(cols3);
  assert.equal(cols3Rects.length, 3);
  for (const r of cols3Rects) {
    assertApprox(r.w, 1 / 3, 1e-4);
  }

  const mainLeft = applyPresetLayout(['s1', 's2', 's3'], 'main-left');
  const mlRects = computeLeafRects(mainLeft);
  assertApprox(mlRects[0].w, 0.55, 1e-4);
  assertApprox(mlRects[0].h, 1, 1e-4);
  assertApprox(mlRects[1].w, 0.45, 1e-4);
  assertApprox(mlRects[1].h, 0.5, 1e-4);
  assertApprox(mlRects[2].w, 0.45, 1e-4);
  assertApprox(mlRects[2].h, 0.5, 1e-4);

  const grid = applyPresetLayout(['s1', 's2', 's3', 's4'], 'grid-2x2');
  const gridRects = computeLeafRects(grid);
  assert.equal(gridRects.length, 4);
  for (const r of gridRects) {
    assertApprox(r.w, 0.5, 1e-4);
    assertApprox(r.h, 0.5, 1e-4);
  }
});

runTest('findAdjacentLeaf navigates accurately in 2x2 grid and 1+2 main-left layouts', () => {
  // 2x2 grid: s1=top-left, s2=bottom-left, s3=top-right, s4=bottom-right
  const grid = applyPresetLayout(['s1', 's2', 's3', 's4'], 'grid-2x2');
  const [tl, bl, tr, br] = listLeaves(grid);

  assert.equal(findAdjacentLeaf(grid, tl.paneId, 'right'), tr.paneId);
  assert.equal(findAdjacentLeaf(grid, tl.paneId, 'down'), bl.paneId);
  assert.equal(findAdjacentLeaf(grid, tl.paneId, 'left'), null);
  assert.equal(findAdjacentLeaf(grid, tl.paneId, 'up'), null);

  assert.equal(findAdjacentLeaf(grid, br.paneId, 'left'), bl.paneId);
  assert.equal(findAdjacentLeaf(grid, br.paneId, 'up'), tr.paneId);
  assert.equal(findAdjacentLeaf(grid, br.paneId, 'right'), null);
  assert.equal(findAdjacentLeaf(grid, br.paneId, 'down'), null);

  assert.equal(findAdjacentLeaf(grid, bl.paneId, 'up'), tl.paneId);
  assert.equal(findAdjacentLeaf(grid, bl.paneId, 'right'), br.paneId);

  assert.equal(findAdjacentLeaf(grid, tr.paneId, 'left'), tl.paneId);
  assert.equal(findAdjacentLeaf(grid, tr.paneId, 'down'), br.paneId);

  // 1+2 main-left: main=left, topRight=right-top, bottomRight=right-bottom
  const mainLeft = applyPresetLayout(['s1', 's2', 's3'], 'main-left');
  const [main, topRight, bottomRight] = listLeaves(mainLeft);

  assert.equal(findAdjacentLeaf(mainLeft, main.paneId, 'right'), topRight.paneId);
  assert.equal(findAdjacentLeaf(mainLeft, main.paneId, 'left'), null);
  assert.equal(findAdjacentLeaf(mainLeft, topRight.paneId, 'left'), main.paneId);
  assert.equal(findAdjacentLeaf(mainLeft, bottomRight.paneId, 'left'), main.paneId);
  assert.equal(findAdjacentLeaf(mainLeft, topRight.paneId, 'down'), bottomRight.paneId);
  assert.equal(findAdjacentLeaf(mainLeft, bottomRight.paneId, 'up'), topRight.paneId);
});

runTest('reconcilePaneTree prunes deleted sessions and collapses splits cleanly', () => {
  const grid = applyPresetLayout(['s1', 's2', 's3', 's4'], 'grid-2x2');
  const pruned = reconcilePaneTree(grid, ['s1', 's4']);
  assert.ok(pruned);
  assert.equal(pruned.type, 'split');
  assert.deepEqual(
    listLeaves(pruned).map((l) => l.sessionId),
    ['s1', 's4']
  );

  const singleLeft = reconcilePaneTree(pruned, ['s4']);
  assert.ok(singleLeft);
  assert.equal(singleLeft.type, 'leaf');
  assert.equal(singleLeft.sessionId, 's4');

  assert.equal(reconcilePaneTree(singleLeft, []), null);
  assert.equal(reconcilePaneTree(null, ['s1']), null);
});

runTest('serializePaneTree and deserializePaneTree validate strictly', () => {
  const tree = applyPresetLayout(['s1', 's2', 's3', 's4'], 'grid-2x2');
  const json = serializePaneTree(tree);
  const restored = deserializePaneTree(json);
  assert.deepEqual(restored, tree);

  // Invalid / corrupt inputs must return null
  assert.equal(deserializePaneTree(null), null);
  assert.equal(deserializePaneTree(''), null);
  assert.equal(deserializePaneTree('{bad json'), null);
  assert.equal(deserializePaneTree(JSON.stringify({ type: 'unknown' })), null);

  // Duplicate sessionId rejected
  const dupSession = JSON.stringify({
    type: 'split',
    id: 'sp1',
    direction: 'horizontal',
    ratio: 0.5,
    first: { type: 'leaf', paneId: 'p1', sessionId: 'same' },
    second: { type: 'leaf', paneId: 'p2', sessionId: 'same' },
  });
  assert.equal(deserializePaneTree(dupSession), null);

  // Duplicate paneId rejected
  const dupPane = JSON.stringify({
    type: 'split',
    id: 'sp1',
    direction: 'horizontal',
    ratio: 0.5,
    first: { type: 'leaf', paneId: 'same', sessionId: 's1' },
    second: { type: 'leaf', paneId: 'same', sessionId: 's2' },
  });
  assert.equal(deserializePaneTree(dupPane), null);

  // Out-of-bounds ratio is clamped cleanly
  const unclamped = deserializePaneTree(
    JSON.stringify({
      type: 'split',
      id: 'sp1',
      direction: 'horizontal',
      ratio: 0.99,
      first: { type: 'leaf', paneId: 'p1', sessionId: 's1' },
      second: { type: 'leaf', paneId: 'p2', sessionId: 's2' },
    })
  );
  assert.ok(unclamped && unclamped.type === 'split');
  assert.equal(unclamped.ratio, MAX_SPLIT_RATIO);

  // Exceeding MAX_PANES rejected
  let nineNode = { type: 'leaf', paneId: 'p1', sessionId: 's1' };
  for (let i = 2; i <= MAX_PANES + 1; i += 1) {
    nineNode = {
      type: 'split',
      id: `sp${i}`,
      direction: 'horizontal',
      ratio: 0.5,
      first: nineNode,
      second: { type: 'leaf', paneId: `p${i}`, sessionId: `s${i}` },
    };
  }
  assert.equal(deserializePaneTree(JSON.stringify(nineNode)), null);
});

console.log(`\npaneTree tests finished: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
