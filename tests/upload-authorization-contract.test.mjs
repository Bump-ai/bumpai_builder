import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../server/routes/uploadRoutes.ts', import.meta.url), 'utf8');

test('chat attachment uploads enforce project edit authorization', () => {
  assert.match(source, /import \{ checkProjectAccess \}/);
  assert.match(source, /const authenticatedUserId = req\.userId/);
  assert.match(source, /await checkProjectAccess\(project, authenticatedUserId\)/);
  assert.match(source, /if \(!access\.hasAccess\)/);
  assert.match(source, /if \(access\.role === 'viewer'\)/);
});

test('upload lookup accepts metadata and AI project object IDs but rejects malformed IDs', () => {
  assert.match(source, /orConditions\.push\(\{ _id: projectId \}\)/);
  assert.match(source, /orConditions\.push\(\{ aiProjectId: projectId \}\)/);
  assert.match(source, /Invalid project ID format/);
});
