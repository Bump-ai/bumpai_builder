import assert from 'node:assert/strict';
import test from 'node:test';
import { getRunTextPatch, pageRunTextPatch, readRunDiffCursor } from '../services/runTextDiff.js';

test('a one-line deletion in a large App.tsx prefetches with only nearby context', () => {
  const after = Array.from({ length: 414 }, (_, i) => `// source line ${i} ${'x'.repeat(24)}\n`).join('');
  const before = 'const brokenBuildAcceptance = ;\n' + after;
  const patch = getRunTextPatch('app-regression', before, after, { maxEdits: 20, timeout: 100 });
  assert.ok(patch);
  const page = pageRunTextPatch(patch);
  assert.equal(page.added, 0);
  assert.equal(page.removed, 1);
  assert.equal(page.hunks[0].lines.length, 4);
  assert.equal(page.hunks[0].lines[0], '-const brokenBuildAcceptance = ;');
  assert.equal(page.nextCursor, undefined);
});

test('paging a large file preserves every change and its line number', () => {
  const after = Array.from({ length: 4201 }, (_, i) => `row ${i + 1}\n`).join('');
  const patch = getRunTextPatch('large-created-file', undefined, after, { timeout: 500 });
  assert.ok(patch);
  let offset = 0;
  for (const count of [2000, 2000, 201]) {
    const page = pageRunTextPatch(patch, offset);
    assert.equal(page.added, 4201);
    assert.equal(page.changed, count);
    assert.equal(page.hunks[0].newStart, offset + 1);
    assert.equal(page.hunks[0].lines[0], `+row ${offset + 1}`);
    assert.equal(page.hunks[0].lines.at(-1), `+row ${offset + count}`);
    offset += count;
    assert.equal(readRunDiffCursor(page.nextCursor)?.offset, offset < 4201 ? offset : undefined);
  }
});

test('a grouped replacement preserves shared edges and pages long lines within the byte budget', () => {
  const edge = 'shared\n';
  const before = edge + 'previous\n'.repeat(300) + edge;
  const after = edge + ('new ' + 'a'.repeat(14000) + '\n').repeat(60) + edge;
  const patch = getRunTextPatch('grouped-rewrite', before, after, { mode: 'grouped', timeout: 0 });
  assert.ok(patch);
  const first = pageRunTextPatch(patch);
  assert.equal(first.grouped, true);
  assert.equal(first.hunks[0].lines[0], ' shared');
  assert.equal(first.removed, 300);
  assert.equal(first.added, 60);
  assert.match(first.nextCursor ?? '', /^grouped\./);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 256 * 1024);
  const second = pageRunTextPatch(patch, readRunDiffCursor(first.nextCursor)?.offset);
  assert.match(second.hunks[0].lines[0], /^\+new .*\[line shortened\]$/);
});
