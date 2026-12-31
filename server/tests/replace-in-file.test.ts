import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSearchReplaceDiff } from '../validation/searchReplaceDiff.js';

test('parses the documented SEARCH and REPLACE format', () => {
  assert.deepEqual(parseSearchReplaceDiff(`
------- SEARCH
const oldValue = true;
=======
const newValue = true;
++++++ REPLACE
  `), [{ search: 'const oldValue = true;', replacement: 'const newValue = true;' }]);
});

test('accepts conflict-style and mixed closing markers', () => {
  assert.deepEqual(parseSearchReplaceDiff(`
<<<<<<< SEARCH
first
=======
updated first
>>>>>>> REPLACE
------- SEARCH
second
=======
updated second
>>>>+++ REPLACE
  `), [
    { search: 'first', replacement: 'updated first' },
    { search: 'second', replacement: 'updated second' },
  ]);
});

test('rejects an incomplete diff before any file can be written', () => {
  assert.throws(
    () => parseSearchReplaceDiff('------- SEARCH\nconst value = true;'),
    /missing divider/,
  );
  assert.throws(
    () => parseSearchReplaceDiff('not a patch'),
    /No valid SEARCH blocks/,
  );
  assert.throws(
    () => parseSearchReplaceDiff('------- SEARCH\nold\n=======\nnew'),
    /missing REPLACE marker/,
  );
  assert.throws(
    () => parseSearchReplaceDiff('------- SEARCH\nold\n=======\nnew\n------- SEARCH\nother\n=======\nupdated\n+++++++ REPLACE'),
    /missing REPLACE marker/,
  );
});
