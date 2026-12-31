import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const source = (relativePath: string) => readFile(path.join(root, relativePath), 'utf8');

test('ready plans can be explicitly skipped across UI, client protocol, and server lifecycle', async () => {
  const [chatPanel, planPanel, promptInput, protocol, client, mockClient, websocket, planHandler] = await Promise.all([
    source('src/components/builder/chat/chat-panel.tsx'),
    source('src/components/builder/chat/plan-panel.tsx'),
    source('src/components/builder/chat/prompt-input.tsx'),
    source('src/lib/builder/protocol.ts'),
    source('src/lib/builder/server-client.ts'),
    source('src/lib/builder/mock-client.ts'),
    source('server/websocket.ts'),
    source('server/websocket/handlers/plan.ts'),
  ]);

  assert.match(chatPanel, />Skip</);
  assert.match(planPanel, /\{!preview && \(/);
  assert.match(planPanel, />Skip plan</);
  assert.match(planPanel, />Approve &amp; build</);
  assert.match(chatPanel, /isLoading && \(planState\?\.status === "approved" \|\| planState\?\.status === "building"\)/);
  assert.match(chatPanel, /Building your approved plan/);
  assert.match(chatPanel, /disabled=\{Boolean\(disabledReason\)\}/);
  assert.match(chatPanel, /loadingLabel=\{isApprovedPlanBuilding/);
  assert.match(promptInput, /Approve &amp; build/);
  assert.match(promptInput, /action === "approve" \? "build" : "plan"/);
  assert.match(protocol, /type: "plan_skip"/);
  assert.match(client, /case "plan_skipped"/);
  assert.match(client, /case "plan_skipped"[\s\S]*?mode: "plan"/);
  assert.match(mockClient, /skipPlan\(\): void[\s\S]*?mode: "plan"/);
  assert.match(websocket, /case 'plan_skip'/);
  assert.match(planHandler, /export async function handlePlanSkip/);
  assert.match(planHandler, /planningStatus: 'idle'/);
  assert.match(planHandler, /markProjectAssetsSuperseded/);
});

test('approved plan builds unlock the composer after terminal cleanup', async () => {
  const [chatPanel, promptInput, client, generateHandler] = await Promise.all([
    source('src/components/builder/chat/chat-panel.tsx'),
    source('src/components/builder/chat/prompt-input.tsx'),
    source('src/lib/builder/server-client.ts'),
    source('server/websocket/handlers/generate.ts'),
  ]);

  assert.doesNotMatch(chatPanel, /disabled=\{Boolean\(disabledReason\) \|\| isApprovedPlanBuilding\}/);
  assert.match(promptInput, /contentEditable=\{!disabled\}/);
  assert.match(promptInput, /const submit = async \(\) => \{\s*if \(disabled \|\| \(isLoading && !queueWhileBusy\)\) return/);
  assert.match(client, /planState: this\.snapshot\.planState\?\.status === "building"/);
  assert.match(generateHandler, /planningStatus: 'approved'/);
  assert.match(generateHandler, /\.finally\(async \(\) =>/);
});

test('plan acknowledgement stays before edits and plan galleries are not rendered twice', async () => {
  const [chatPanel, client] = await Promise.all([
    source('src/components/builder/chat/chat-panel.tsx'),
    source('src/lib/builder/server-client.ts'),
  ]);

  assert.match(client, /function insertAfterPlanningContext/);
  assert.match(chatPanel, /planGalleryIsAlreadyInBubble/);
  assert.match(chatPanel, /message\.generatedAssetBatch\?\.id === planState\.assetBatch\?\.id/);
});

test('completed plan summaries are rich, project-specific, and upgrade persisted summaries', async () => {
  const [client, messageBubble] = await Promise.all([
    source('src/lib/builder/server-client.ts'),
    source('src/components/builder/chat/message-bubble.tsx'),
  ]);

  assert.match(client, /## Your site is live/);
  assert.match(client, /### What I built/);
  assert.match(client, /planHighlights/);
  assert.match(client, /planVisualDirection/);
  assert.doesNotMatch(client, /` using \$\{paletteLine/);
  assert.match(client, /message\.id\.startsWith\("plan-summary-"\)/);
  assert.match(messageBubble, /Ready to review in the preview/);
  assert.match(messageBubble, /CheckCircle2/);
});

test('tool metadata switches are keyed by aiProjectId instead of ProjectMetadata document id', async () => {
  const [getContext, taskSystem] = await Promise.all([
    source('server/tools/GetContextTool.ts'),
    source('server/tools/task-system/TaskSystem.ts'),
  ]);

  assert.match(getContext, /findOne\(\{ aiProjectId: this\.projectId \}\)/);
  assert.match(getContext, /updateOne\(\{ aiProjectId: this\.projectId \}/);
  assert.doesNotMatch(getContext, /ProjectMetadata\.findById\(this\.projectId\)/);
  assert.match(taskSystem, /findOne\(\{ aiProjectId: this\.projectId \}\)/);
  assert.doesNotMatch(taskSystem, /ProjectMetadata\.findById(?:AndUpdate)?\(this\.projectId/);
});
