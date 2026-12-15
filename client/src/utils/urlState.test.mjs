import assert from 'node:assert/strict';
import {
  readUrlState,
  buildUrlSearch,
  syncUrlState,
  clearUrlState,
} from './urlState.ts';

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

console.log('Running urlState.ts unit tests...');

runTest('readUrlState handles empty search and ignores invalid values', () => {
  assert.deepEqual(readUrlState(''), {});
  assert.deepEqual(readUrlState('?'), {});
  assert.deepEqual(
    readUrlState('?view=bogus&split=maybe&diff=side&session=%20%20&path=&file=&ref='),
    {}
  );
});

runTest('readUrlState parses valid workspace params cleanly', () => {
  const parsed = readUrlState(
    '?view=diffs&split=1&session=sess-42&path=%2Fhome%2Fuser%2Frepo&file=src%2FApp.tsx&ref=abc1234&diff=split'
  );
  assert.deepEqual(parsed, {
    view: 'diffs',
    split: true,
    session: 'sess-42',
    path: '/home/user/repo',
    file: 'src/App.tsx',
    ref: 'abc1234',
    diffMode: 'split',
  });

  assert.equal(readUrlState('?split=true').split, true);
  assert.equal(readUrlState('?split=0').split, false);
  assert.equal(readUrlState('?split=false').split, false);
  assert.equal(readUrlState('?view=files&diff=unified').view, 'files');
  assert.equal(readUrlState('?view=files&diff=unified').diffMode, 'unified');
});

runTest('buildUrlSearch omits defaults and explorer params on pure terminal view', () => {
  assert.equal(
    buildUrlSearch({
      view: 'terminal',
      split: false,
      session: null,
      path: '/home/user',
      file: '/home/user/index.ts',
      ref: 'HEAD~1',
      diffMode: 'split',
    }),
    ''
  );

  assert.equal(
    buildUrlSearch({
      view: 'terminal',
      split: false,
      session: 's-123',
      path: '/home/user',
      file: '/home/user/index.ts',
      ref: 'HEAD~1',
      diffMode: 'split',
    }),
    '?session=s-123'
  );
});

runTest('buildUrlSearch encodes files, diffs, and split states and omits diff defaults', () => {
  const filesSearch = buildUrlSearch({
    view: 'files',
    split: false,
    session: 's-1',
    path: '/workspace/my app',
    file: '/workspace/my app/README.md',
    ref: 'abc123',
    diffMode: 'split',
  });
  const parsedFiles = readUrlState(filesSearch);
  assert.deepEqual(parsedFiles, {
    view: 'files',
    session: 's-1',
    path: '/workspace/my app',
    file: '/workspace/my app/README.md',
  });

  const diffsSearch = buildUrlSearch({
    view: 'diffs',
    split: true,
    session: 's-2',
    path: '/repo',
    file: 'server/index.js',
    ref: 'main~2',
    diffMode: 'split',
  });
  assert.deepEqual(readUrlState(diffsSearch), {
    view: 'diffs',
    split: true,
    session: 's-2',
    path: '/repo',
    file: 'server/index.js',
    ref: 'main~2',
    diffMode: 'split',
  });

  const unifiedDiffsSearch = buildUrlSearch({
    view: 'diffs',
    split: false,
    session: null,
    path: '/repo',
    file: 'README.md',
    ref: null,
    diffMode: 'unified',
  });
  assert.equal(unifiedDiffsSearch.includes('diff='), false);
  assert.equal(unifiedDiffsSearch.includes('ref='), false);
});

runTest('buildUrlSearch preserves non-workspace params such as token and invite', () => {
  const qs = buildUrlSearch(
    {
      view: 'files',
      split: false,
      session: 's-9',
      path: '/workspace',
      file: null,
      ref: null,
      diffMode: 'unified',
    },
    '?token=secret-tok&invite=ABCD-EFGH&view=diffs&ref=old'
  );
  const params = new URLSearchParams(qs);
  assert.equal(params.get('token'), 'secret-tok');
  assert.equal(params.get('invite'), 'ABCD-EFGH');
  assert.equal(params.get('view'), 'files');
  assert.equal(params.get('session'), 's-9');
  assert.equal(params.get('path'), '/workspace');
  assert.equal(params.get('ref'), null);
});

runTest('syncUrlState and clearUrlState call replaceState only when changed and preserve hash/token', () => {
  const calls = [];
  const mockLocation = {
    pathname: '/',
    search: '?token=abc',
    hash: '#top',
  };
  const prevWindow = globalThis.window;
  globalThis.window = {
    location: mockLocation,
    history: {
      replaceState: (_state, _title, url) => {
        calls.push(url);
        const parsed = new URL(url, 'https://example.test');
        mockLocation.pathname = parsed.pathname;
        mockLocation.search = parsed.search;
        mockLocation.hash = parsed.hash;
      },
    },
  };

  try {
    const state = {
      view: 'files',
      split: true,
      session: 's-7',
      path: '/workspace',
      file: '/workspace/a.ts',
      ref: null,
      diffMode: 'unified',
    };
    assert.equal(syncUrlState(state), true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('token=abc'));
    assert.ok(calls[0].includes('view=files'));
    assert.ok(calls[0].includes('split=1'));
    assert.ok(calls[0].endsWith('#top'));

    // Second identical sync is a no-op
    assert.equal(syncUrlState(state), false);
    assert.equal(calls.length, 1);

    // clearUrlState removes workspace keys while keeping token & hash
    assert.equal(clearUrlState(), true);
    assert.equal(calls.length, 2);
    assert.equal(mockLocation.search, '?token=abc');
    assert.equal(mockLocation.hash, '#top');

    // Second clear is a no-op
    assert.equal(clearUrlState(), false);
    assert.equal(calls.length, 2);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

console.log(`\nurlState tests: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
