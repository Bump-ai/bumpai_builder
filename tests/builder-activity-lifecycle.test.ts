import assert from 'node:assert/strict';
import test from 'node:test';
import type { BuilderConversationSnapshot } from '../src/types/builder.js';
import type { BuilderBootstrap, BuilderWireEnvelope } from '../src/lib/builder/protocol.js';
import { emptyMockSnapshot } from '../src/lib/builder/mock-store.js';
import { ServerMockBuilderClient } from '../src/lib/builder/server-client.js';
import { normalizeHistory } from '../src/lib/builder/wire-normalizer.js';
import { groupBuildAssetMessages, restoreBuildAssetMessages } from '../src/lib/builder/generated-asset-messages.js';
import type { GeneratedAsset } from '../src/types/builder.js';

type ReducerHarness = {
  snapshot: BuilderConversationSnapshot;
  reduceWireEvent(event: BuilderWireEnvelope): void;
  applyBootstrap(bootstrap: BuilderBootstrap): void;
  cancel(): void;
};

// Exercise the real reducer without opening sockets or starting a generation.
function harness(): ReducerHarness {
  return Object.assign(Object.create(ServerMockBuilderClient.prototype), {
    snapshot: {
      ...emptyMockSnapshot('project'),
      activeRequestId: 'request',
      phase: 'building',
      buildDetected: true,
      hasSuccessfulBuild: true,
      staticPreviewUrl: 'https://preview.example/previous',
      livePreviewUrl: 'https://runner.example/current',
      previewMode: 'live',
    },
    listeners: new Set(),
    mode: 'mock',
    pendingInput: null,
    resumePollTimer: null,
    disposed: false,
  }) as ReducerHarness;
}

function buildStep(status: string, detail: string): BuilderWireEnvelope {
  return {
    type: 'build_step',
    step: { role: 'build', stepId: `step-${status}`, status, parts: [{ text: detail }] },
  };
}

const compileFailure = "Compile Failed. Logs:\nsrc/pages/SetDetailPage.tsx:11:23 - error TS2307: Cannot find module '../ui/badge'.";

test('GitHub source revisions show one history card without changing the active agent request', () => {
  const client = harness();
  const requestId = 'github-sync-checkpoint-123';
  const event = { type: 'github_sync_saved', requestId,
    runCard: { title: 'GitHub · Update README', savedSource: true },
    messages: [{ id: requestId, requestId, sender: 'ai', kind: 'message', text: 'Imported GitHub commit.', timestamp: new Date().toISOString() }],
  };
  client.reduceWireEvent(event);
  client.reduceWireEvent(event);
  assert.equal(client.snapshot.messages.filter(message => message.id === requestId).length, 1);
  assert.equal(client.snapshot.runCards?.[requestId]?.title, 'GitHub · Update README');
  assert.equal(client.snapshot.activeRequestId, 'request');
  assert.equal(client.snapshot.phase, 'building');
});

test('file intent keeps cached contents until completion invalidates only that path', () => {
  const client = harness();
  client.reduceWireEvent({ type: 'ui_edit_update', requestId: 'request', edit: { path: 'src/App.tsx', action: 'edit' } });
  assert.equal(client.snapshot.fileContentVersions, undefined);
  client.reduceWireEvent({ type: 'project_file_changed', requestId: 'request', path: '/app/src/App.tsx' });
  client.reduceWireEvent({ type: 'projectfilesupdate', payload: [] });
  assert.deepEqual(client.snapshot.fileContentVersions, { 'src/App.tsx': 1 });
  client.reduceWireEvent({ type: 'project_file_changed', requestId: 'request', path: '.\\src\\Other.tsx' });
  assert.deepEqual(client.snapshot.fileContentVersions, { 'src/App.tsx': 1, 'src/Other.tsx': 1 });
});

test('a failed compile attempt shows repair progress until the request actually fails', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('in-progress', 'Compiling'));
  client.reduceWireEvent(buildStep('failed', compileFailure));
  assert.equal(client.snapshot.messages.length, 1);
  assert.equal(client.snapshot.messages[0].activity?.label, 'Fixing build errors');
  assert.equal(client.snapshot.messages[0].activity?.status, 'running');
  assert.equal(client.snapshot.messages[0].activity?.detail, compileFailure);
  assert.equal(client.snapshot.phase, 'fixing');
  assert.equal(client.snapshot.activeRequestId, 'request');
  client.reduceWireEvent({ type: 'request_status', requestId: 'request', data: { status: 'streaming', metadata: { buildDetected: true } } });
  assert.equal(client.snapshot.phase, 'fixing');
  client.reduceWireEvent({ type: 'request_status', requestId: 'request', data: { status: 'error' } });
  client.reduceWireEvent({ type: 'error', requestId: 'request', error: 'Generation ended before a successful build.' });
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build failed');
  assert.equal(client.snapshot.messages[0].activity?.status, 'failed');
  assert.equal(client.snapshot.messages[0].activity?.detail, compileFailure);
  assert.equal(client.snapshot.messages[0].activity?.repairing, undefined);
  assert.equal(client.snapshot.phase, 'failed');
  assert.equal(client.snapshot.activeRequestId, null);
  client.reduceWireEvent(buildStep('failed', compileFailure));
  assert.equal(client.snapshot.messages[0].activity?.status, 'failed');
});

test('a repaired compile replaces the transient error with the successful build', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('failed', compileFailure));
  client.reduceWireEvent(buildStep('in-progress', 'Compiling repaired source'));
  assert.equal(client.snapshot.messages[0].activity?.label, 'Building the project');
  assert.equal(client.snapshot.messages[0].activity?.repairing, undefined);
  client.reduceWireEvent(buildStep('completed', 'Build and runtime checks passed.'));
  client.reduceWireEvent({ type: 'stream_done', requestId: 'request' });
  client.reduceWireEvent({ type: 'internal_preview_updated', success: true, url: 'https://preview.example/new' });
  assert.equal(client.snapshot.messages.length, 1);
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build complete');
  assert.equal(client.snapshot.messages[0].activity?.detail, 'Build and runtime checks passed.');
  assert.equal(client.snapshot.messages[0].activity?.status, 'completed');
  assert.equal(client.snapshot.phase, 'ready');
  assert.equal(client.snapshot.error, null);
});

test('cancelling during compile repair stops its progress indicator', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('failed', compileFailure));
  client.cancel();
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build stopped');
  assert.equal(client.snapshot.messages[0].activity?.status, 'cancelled');
  assert.equal(client.snapshot.messages[0].activity?.repairing, undefined);
  assert.equal(client.snapshot.activeRequestId, null);
});

test('an unavailable runner is still reported as a failed build attempt', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('failed', 'Remote operation failed (build/verify, ECONNREFUSED)'));
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build failed');
  assert.equal(client.snapshot.messages[0].activity?.status, 'failed');
});

test('rehydration shows compile repairs only for the known active request', () => {
  const client = harness();
  const bootstrap: BuilderBootstrap = {
    projectId: 'project', aiProjectId: 'ai-project', sessionId: 'session',
    projectStatus: 'active', podStatus: 'ready', hasSuccessfulBuild: true,
    staticPreviewUrl: 'https://preview.example/previous', livePreviewUrl: 'https://runner.example/current',
    activeRequest: { requestId: 'request', status: 'streaming', buildDetected: true },
    messages: normalizeHistory([
      { role: 'build', requestId: 'old', status: 'failed', parts: [{ text: compileFailure }] },
      { role: 'build', requestId: 'request', status: 'failed', parts: [{ text: compileFailure }] },
    ]),
    files: [], references: [], tasks: [],
  };
  client.applyBootstrap(bootstrap);
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build failed');
  assert.equal(client.snapshot.messages[1].activity?.label, 'Fixing build errors');
  assert.equal(client.snapshot.messages[1].activity?.status, 'running');
  assert.equal(client.snapshot.messages[1].activity?.detail, compileFailure);
  assert.equal(client.snapshot.phase, 'fixing');
  client.applyBootstrap({ ...bootstrap, activeRequest: null });
  assert.equal(client.snapshot.messages[1].activity?.label, 'Build failed');
  assert.equal(client.snapshot.messages[1].activity?.status, 'failed');
  assert.equal(client.snapshot.messages[1].activity?.detail, compileFailure);
});

test('a failed build keeps its cause and running preview through terminal cleanup', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('in-progress', 'Compiling'));
  client.reduceWireEvent(buildStep('failed', 'src/pages/Login.tsx imports a missing module. Fix the import and retry.'));
  assert.equal(client.snapshot.messages.length, 1);
  assert.equal(client.snapshot.messages[0].id, 'activity-request-build');
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build failed');
  client.reduceWireEvent({ type: 'error', requestId: 'request', error: 'Generation ended before a successful build.' });
  client.reduceWireEvent({ type: 'stream_done', requestId: 'request' });
  client.reduceWireEvent(buildStep('in-progress', 'Delayed compiling event'));
  client.reduceWireEvent({ type: 'internal_preview_updated', success: false });
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.phase, 'failed');
  assert.equal(client.snapshot.buildDetected, false);
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.staticPreviewUrl, 'https://preview.example/previous');
  assert.match(client.snapshot.messages[0].activity?.detail || '', /Login\.tsx imports a missing module/);
});

test('terminal status settles spinners before a detailed error arrives', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('in-progress', 'Compiling'));
  client.reduceWireEvent({ type: 'request_status', requestId: 'request', data: { status: 'error', metadata: { buildDetected: true } } });
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.messages[0].activity?.status, 'failed');
  client.reduceWireEvent({ type: 'error', requestId: 'request', error: 'The runner disconnected. Retry when it is ready.' });
  assert.equal(client.snapshot.messages[0].activity?.detail, 'The runner disconnected. Retry when it is ready.');
});

test('cancellation stops build activity and a late stream end does not restart it', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('in-progress', 'Compiling'));
  client.cancel();
  client.reduceWireEvent({ type: 'stream_chunk', requestId: 'request', data: { type: 'content', content: 'Late text' } });
  assert.ok(client.snapshot.messages.every(message => !message.isStreaming));
  client.reduceWireEvent({ type: 'stream_done', requestId: 'request' });
  client.reduceWireEvent({ type: 'internal_preview_updated', success: false });
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.phase, 'cancelled');
  assert.equal(client.snapshot.messages[0].activity?.status, 'cancelled');
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build stopped');
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.error, null);
});

test('a successful build and cloud upload still finish without a stuck publish activity', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('completed', 'Verified'));
  client.reduceWireEvent({ type: 'stream_done', requestId: 'request' });
  client.reduceWireEvent({ type: 'build_step', step: { role: 'publish', status: 'in-progress', label: 'Uploading' } });
  client.reduceWireEvent({ type: 'internal_preview_updated', success: true, url: 'https://preview.example/new' });
  assert.equal(client.snapshot.phase, 'ready');
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.staticPreviewUrl, 'https://preview.example/new');
  assert.equal(client.snapshot.messages.length, 1);
  assert.equal(client.snapshot.messages[0].activity?.label, 'Build complete');
});

test('a late provider failure can still reveal a verified and uploaded preview', () => {
  const client = harness();
  client.reduceWireEvent(buildStep('completed', 'Verified'));
  client.reduceWireEvent({ type: 'request_status', requestId: 'request', data: { status: 'error', metadata: { buildDetected: true } } });
  client.reduceWireEvent({ type: 'error', requestId: 'request', error: 'The model token rate limit was reached.' });
  assert.equal(client.snapshot.phase, 'failed');
  client.reduceWireEvent({ type: 'internal_preview_updated', success: true, url: 'https://preview.example/recovered' });
  assert.equal(client.snapshot.phase, 'ready');
  assert.equal(client.snapshot.error, null);
  assert.equal(client.snapshot.staticPreviewUrl, 'https://preview.example/recovered');
});

test('rehydration restores failures and stops stale activity while keeping the preview', () => {
  const client = harness();
  client.applyBootstrap({
    projectId: 'project',
    aiProjectId: 'ai-project',
    sessionId: 'session',
    projectStatus: 'active',
    podStatus: 'stopped',
    hasSuccessfulBuild: true,
    staticPreviewUrl: 'https://preview.example/previous',
    livePreviewUrl: null,
    activeRequest: null,
    messages: normalizeHistory([
      { role: 'build', requestId: 'old', status: 'failed', parts: [{ text: 'The module was missing.' }] },
      { role: 'build', requestId: 'request', status: 'in-progress', parts: [{ text: 'Compiling' }] },
    ]),
    files: [],
    references: [],
    tasks: [],
  });
  assert.equal(client.snapshot.messages[0].activity?.status, 'failed');
  assert.equal(client.snapshot.messages[0].activity?.detail, 'The module was missing.');
  assert.equal(client.snapshot.messages[1].activity?.status, 'unknown');
  assert.equal(client.snapshot.messages[1].activity?.label, 'Build status unavailable');
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.snapshot.activeRequestId, null);
});

function imageAsset(index: number, status: GeneratedAsset['status'] = 'ready', requestId = 'request'): GeneratedAsset {
  return {
    id: `image-${index}`, batchId: `batch-${index}`, origin: 'build', requestId,
    title: `Image ${index}`, assetKey: `image-${index}`, prompt: 'Decorative illustration', purpose: 'Gallery',
    status, url: status === 'ready' ? `/api/images/${index}` : undefined,
    sequence: 0, total: 1, createdAt: `2026-09-20T12:00:0${index}.000Z`,
  };
}

function imageEvent(client: ReducerHarness, type: string, asset: GeneratedAsset) {
  client.reduceWireEvent({ type, requestId: asset.requestId, origin: 'build', batchId: asset.batchId, asset, total: 1 });
}

test('sequential Build image jobs stay in one card, including gaps between image calls', () => {
  const client = harness();
  client.reduceWireEvent({ type: 'asset_batch_started', origin: 'build', requestId: 'request', batchId: 'batch-1', total: 1 });
  let cards = groupBuildAssetMessages(client.snapshot.messages, 'request');
  assert.equal(cards.length, 1);
  const stableId = cards[0].id;
  imageEvent(client, 'asset_generated', imageAsset(1));
  imageEvent(client, 'asset_batch_completed', imageAsset(1));
  cards = groupBuildAssetMessages(client.snapshot.messages, 'request');
  assert.equal(cards[0].generatedAssetBatch?.status, 'completed');
  imageEvent(client, 'asset_started', imageAsset(2, 'generating'));
  imageEvent(client, 'asset_generated', imageAsset(2));
  imageEvent(client, 'asset_batch_completed', imageAsset(2));
  // Replayed events update a job instead of adding duplicate images.
  imageEvent(client, 'asset_generated', imageAsset(2));
  imageEvent(client, 'asset_batch_completed', imageAsset(2));
  cards = groupBuildAssetMessages(client.snapshot.messages, 'request');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, stableId);
  assert.deepEqual(cards[0].generatedAssets?.map(asset => asset.id), ['image-1', 'image-2']);
  assert.equal(cards[0].generatedAssetBatch?.completed, 2);
  assert.equal(cards[0].generatedAssetBatch?.total, 2);
  client.reduceWireEvent({ type: 'internal_preview_updated', requestId: 'request', success: true, url: 'https://preview.example/new' });
  cards = groupBuildAssetMessages(client.snapshot.messages, client.snapshot.activeRequestId);
  assert.equal(cards[0].generatedAssetBatch?.status, 'completed');
});

test('a prepared catalog shows each image while generating and the full gallery before coding completes', () => {
  const client = harness();
  const batchId = 'prepared-catalog';
  client.reduceWireEvent({ type: 'asset_batch_started', origin: 'build', requestId: 'request', batchId, total: 2, completed: 0 });
  const first = { ...imageAsset(1), batchId, total: 2, sequence: 0 };
  const second = { ...imageAsset(2), batchId, total: 2, sequence: 1 };
  client.reduceWireEvent({ type: 'asset_started', origin: 'build', requestId: 'request', batchId, asset: { ...first, status: 'generating', url: undefined }, total: 2, completed: 0 });
  client.reduceWireEvent({ type: 'asset_generated', origin: 'build', requestId: 'request', batchId, asset: first, total: 2, completed: 1 });
  let card = groupBuildAssetMessages(client.snapshot.messages, 'request')[0];
  assert.equal(card.generatedAssetBatch?.status, 'generating');
  assert.equal(card.generatedAssets?.filter(asset => asset.status === 'ready').length, 1);
  client.reduceWireEvent({ type: 'asset_started', origin: 'build', requestId: 'request', batchId, asset: { ...second, status: 'generating', url: undefined }, total: 2, completed: 1 });
  client.reduceWireEvent({ type: 'asset_generated', origin: 'build', requestId: 'request', batchId, asset: second, total: 2, completed: 2 });
  client.reduceWireEvent({ type: 'asset_batch_completed', origin: 'build', requestId: 'request', batchId, total: 2, completed: 2 });
  card = groupBuildAssetMessages(client.snapshot.messages, 'request')[0];
  assert.equal(card.generatedAssetBatch?.status, 'completed');
  assert.deepEqual(card.generatedAssets?.map(asset => asset.id), ['image-1', 'image-2']);
});

test('Build image grouping preserves conversation order and keeps separate turns and Plan images apart', () => {
  const client = harness();
  imageEvent(client, 'asset_batch_completed', imageAsset(1));
  client.reduceWireEvent({ type: 'new_message', requestId: 'request', message: { role: 'assistant', parts: [{ text: 'Now wiring the page.' }] } });
  imageEvent(client, 'asset_batch_completed', imageAsset(2));
  imageEvent(client, 'asset_batch_completed', imageAsset(3, 'ready', 'follow-up'));
  client.reduceWireEvent({ type: 'asset_batch_started', origin: 'plan', requestId: 'plan-request', batchId: 'plan-batch', total: 2 });
  const messages = groupBuildAssetMessages(client.snapshot.messages, 'follow-up');
  const cards = messages.filter(message => message.kind === 'generated-assets');
  assert.equal(cards.length, 3);
  assert.equal(cards.find(card => card.requestId === 'request')?.generatedAssetBatch?.status, 'completed');
  assert.equal(cards.find(card => card.requestId === 'follow-up')?.generatedAssetBatch?.status, 'completed');
  assert.equal(cards.find(card => card.requestId === 'plan-request')?.generatedAssetBatch?.id, 'plan-batch');
  assert.ok(messages.findIndex(message => message.id === 'build-images-request') < messages.findIndex(message => message.text === 'Now wiring the page.'));
});

test('failed and cancelled image runs keep ready images without leaving a spinning gallery', () => {
  const client = harness();
  imageEvent(client, 'asset_batch_completed', imageAsset(1));
  imageEvent(client, 'asset_started', imageAsset(2, 'generating'));
  client.cancel();
  let card = groupBuildAssetMessages(client.snapshot.messages, client.snapshot.activeRequestId)[0];
  assert.equal(card.generatedAssetBatch?.status, 'cancelled');
  assert.equal(card.generatedAssetBatch?.completed, 1);
  imageEvent(client, 'asset_generation_failed', imageAsset(2, 'failed'));
  card = groupBuildAssetMessages(client.snapshot.messages, client.snapshot.activeRequestId)[0];
  assert.equal(card.generatedAssetBatch?.status, 'failed');
  assert.equal(card.generatedAssets?.[0].status, 'ready');
});

test('refresh restores the same grouped Build gallery at its original conversation position', () => {
  const history = normalizeHistory([
    { role: 'user', requestId: 'request', timestamp: '2026-09-20T12:00:00.000Z', parts: [{ text: 'Build a site with decorative illustrations.' }] },
    { role: 'assistant', requestId: 'request', timestamp: '2026-09-20T12:00:09.000Z', parts: [{ text: 'Your site is ready.' }] },
  ]);
  const restored = restoreBuildAssetMessages(history, [imageAsset(1), imageAsset(2)]);
  const cards = groupBuildAssetMessages(restored);
  assert.equal(cards.length, 3);
  assert.equal(cards[1].id, 'build-images-request');
  assert.equal(cards[1].generatedAssetBatch?.status, 'completed');
  assert.equal(cards[1].generatedAssets?.length, 2);
  assert.equal(cards[2].text, 'Your site is ready.');
  assert.deepEqual(restoreBuildAssetMessages(restored, [imageAsset(1), imageAsset(2)]), restored);
  const active = groupBuildAssetMessages(restored, 'request');
  assert.equal(active[1].generatedAssetBatch?.status, 'completed');
});

test('file edits after Build images get a new card below the image gallery', () => {
  const client = harness();
  client.reduceWireEvent({ type: 'ui_edit_update', requestId: 'request', edit: { path: 'src/App.tsx', action: 'write' } });
  imageEvent(client, 'asset_batch_started', imageAsset(1, 'generating'));
  imageEvent(client, 'asset_generated', imageAsset(1));
  imageEvent(client, 'asset_batch_completed', imageAsset(1));
  client.reduceWireEvent({ type: 'ui_edit_update', requestId: 'request', edit: { path: 'src/pages/HomePage.tsx', action: 'write' } });

  const messages = groupBuildAssetMessages(client.snapshot.messages, 'request');
  assert.deepEqual(messages.map(message => message.kind), ['edits', 'generated-assets', 'edits']);
  assert.equal(messages[0].edits?.[0].path, 'src/App.tsx');
  assert.equal(messages[2].edits?.[0].path, 'src/pages/HomePage.tsx');
  assert.equal(messages[1].generatedAssetBatch?.status, 'completed');
});

test('a planning acknowledgement is inserted before file edit cards', () => {
  const client = harness();
  client.snapshot.planState = {
    ...client.snapshot.planState!,
    status: 'questions',
    prompt: 'Build an app',
  };
  client.snapshot.messages = [
    { id: 'user-request', sender: 'user', text: 'Build an app', timestamp: '2026-09-20T12:00:00.000Z', requestId: 'request', kind: 'message' },
    { id: 'edits-request', sender: 'ai', text: '', timestamp: '2026-09-20T12:00:01.000Z', requestId: 'request', kind: 'edits', edits: [{ path: 'src/App.tsx', action: 'create' }] },
  ];

  client.reduceWireEvent({
    type: 'new_message',
    requestId: 'request',
    message: { role: 'assistant', parts: [{ text: 'I’ll help you plan this app.' }] },
  });

  assert.deepEqual(client.snapshot.messages.map(message => message.id), ['user-request', 'ai-request', 'edits-request']);
});

test('history restores pre-image and post-image file edits around the single gallery', () => {
  const history = normalizeHistory([
    { role: 'user', requestId: 'request', timestamp: '2026-09-20T12:00:00.000Z', parts: [{ text: 'Build a site with images.' }] },
    { role: 'status', type: 'edits', requestId: 'request', stepId: 'edits-request', timestamp: '2026-09-20T12:00:00.500Z', edits: [
      { path: 'src/App.tsx', action: 'edit', timestamp: '2026-09-20T12:00:00.500Z' },
      { path: 'src/pages/HomePage.tsx', action: 'create', timestamp: '2026-09-20T12:00:03.000Z' },
    ] },
    { role: 'assistant', requestId: 'request', timestamp: '2026-09-20T12:00:09.000Z', parts: [{ text: 'The app is ready.' }] },
  ]);
  const restored = restoreBuildAssetMessages(history, [imageAsset(1), imageAsset(2)]);
  const messages = groupBuildAssetMessages(restored);
  assert.deepEqual(messages.map(message => message.kind), ['message', 'edits', 'generated-assets', 'edits', 'message']);
  assert.equal(messages[1].edits?.[0].path, 'src/App.tsx');
  assert.equal(messages[3].edits?.[0].path, 'src/pages/HomePage.tsx');
});

test('bootstrap preserves all live image jobs from the same request while history catches up', () => {
  const client = harness();
  imageEvent(client, 'asset_batch_completed', imageAsset(1));
  imageEvent(client, 'asset_batch_completed', imageAsset(2));
  client.applyBootstrap({
    projectId: 'project', aiProjectId: 'ai-project', sessionId: 'session', projectStatus: 'active',
    podStatus: 'ready', hasSuccessfulBuild: true, staticPreviewUrl: 'https://preview.example/new', livePreviewUrl: null,
    messages: [], files: [], references: [], tasks: [], activeRequest: null,
  });
  assert.equal(groupBuildAssetMessages(client.snapshot.messages)[0].generatedAssets?.length, 2);
});
