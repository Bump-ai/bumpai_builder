import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { hasValidAttachmentSignature } from '../security/attachmentValidation.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = (relativePath: string) => readFile(resolve(root, relativePath), 'utf8');

function attachment(mimetype: string, bytes: number[] | Buffer) {
  return { mimetype, buffer: Buffer.from(bytes) };
}

test('attachment validation checks content signatures instead of trusting MIME metadata', () => {
  assert.equal(hasValidAttachmentSignature(attachment('image/jpeg', [0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(hasValidAttachmentSignature(attachment('image/jpeg', Buffer.from('<script>'))), false);
  assert.equal(hasValidAttachmentSignature(attachment('application/pdf', Buffer.from('%PDF-1.7'))), true);
  assert.equal(hasValidAttachmentSignature(attachment('application/pdf', Buffer.from('not a pdf'))), false);
  assert.equal(hasValidAttachmentSignature(attachment('text/plain', [0x61, 0x00, 0x62])), false);
});

test('profile sync binds records to the verified token subject', async () => {
  const controller = await source('server/controllers/profile/profileSyncController.ts');
  assert.match(controller, /const auth0Id = req\.userId/);
  assert.match(controller, /sub && sub !== auth0Id/);
  assert.match(controller, /Profile\.findOne\(\{ auth0Id \}\)/);
  assert.doesNotMatch(controller, /existingProfile\.auth0Id = sub/);

  const routes = await source('server/routes/profileRoutes.ts');
  assert.doesNotMatch(routes, /router\.get\('\/test'/);
  assert.match(routes, /requireAuth, attachUser, requireActiveAccount/);
});

test('workspace invitation listings require an administrative membership and hide email tokens', async () => {
  const controller = await source('server/controllers/workspace/inviteController.ts');
  const start = controller.indexOf('export const getPendingInvites');
  const end = controller.indexOf('export const inviteMember', start);
  const handler = controller.slice(start, end);
  assert.match(handler, /WorkspaceMember\.findOne/);
  assert.match(handler, /\['owner', 'admin'\]\.includes/);
  assert.match(handler, /select\('_id email role inviterId expiresAt createdAt'\)/);
  assert.doesNotMatch(handler, /select\([^)]*token[^)]*email/);
});

test('share tokens are checked against active database records and canonical project scope', async () => {
  const auth = await source('server/websocket/auth.ts');
  assert.match(auth, /ProjectShareToken\.findOne/);
  assert.match(auth, /status: 'active'/);
  assert.match(auth, /expiresAt: \{ \$gt: new Date\(\) \}/);

  const register = await source('server/websocket/handlers/register.ts');
  assert.match(register, /String\(project\._id\) !== shareTokenProjectId/);

  const socket = await source('server/websocket.ts');
  assert.match(socket, /maxPayload: 2 \* 1024 \* 1024/);
});

test('general API authentication accepts bearer headers only', async () => {
  const auth = await source('server/middleware/auth.ts');
  assert.match(auth, /req\.headers\.authorization/);
  assert.doesNotMatch(auth, /req\.query\?\.token/);
  assert.doesNotMatch(auth, /preview_token_/);

  const preview = await source('server/middleware/internalPreviewAccess.ts');
  assert.match(preview, /req\.headers\.authorization = `Bearer \$\{token\}`/);
});

test('folder endpoints bind reads and deletes to an authorized workspace', async () => {
  const folders = await source('server/controllers/folderController.ts');
  assert.match(folders, /Folder\.findOne\(\{ _id: folderId, workspaceId \}\)/);
  assert.match(folders, /WorkspaceMember\.exists\(\{ workspaceId, userId \}\)/);
  assert.match(folders, /membership\.role === 'viewer'/);
});

test('public profile and workspace links accept web URLs only', async () => {
  const profile = await source('server/controllers/profile/profileShowcaseController.ts');
  const workspace = await source('server/controllers/workspace/workspaceProfileController.ts');
  assert.match(profile, /\^https\?:\\\/\\\//i);
  assert.match(workspace, /\^https\?:\\\/\\\//i);
  assert.match(workspace, /customLinks\.length > 8/);
});
