import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

test('a cached iframe loading before passive listeners is acknowledged without a remount', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://devbuilder.example.com/' });
  const previous = Object.fromEntries(['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, globalThis[key]]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  let originalFrame;
  let requests = 0;
  try {
    const { Emulator } = await import('../src/components/builder/preview/emulator.tsx');
    function CachedFrame() {
      React.useLayoutEffect(() => {
        originalFrame = dom.window.document.querySelector('iframe');
        originalFrame.contentWindow.postMessage = (message, origin) => {
          assert.equal(origin, 'https://runner-test.devrunner.example.com');
          if (message.type !== 'bump:preview-request-state') return;
          requests++;
          dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
            source: originalFrame.contentWindow, origin,
            data: { source: 'bump-preview', type: 'bump:preview-state', route: '/', routes: ['/'] },
          }));
        };
        originalFrame.dispatchEvent(new dom.window.Event('load'));
      }, []);
      return React.createElement(Emulator, { device: 'desktop', previewUrl: 'https://runner-test.devrunner.example.com/', previewMode: 'live', state: 'ready' });
    }
    await act(async () => root.render(React.createElement(CachedFrame)));
    assert.ok(requests > 0, 'request state after listening, even if load already happened');
    assert.equal(dom.window.document.querySelector('[data-preview-health]').dataset.previewHealth, 'healthy');
    assert.equal(dom.window.document.querySelector('iframe'), originalFrame);
  } finally {
    await act(async () => root.unmount());
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    dom.window.close();
  }
});


test('saved preview recovers without a generated bridge and live preview still requires its route bridge', { timeout: 10000 }, async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://devbuilder.example.com/' });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    fetch: globalThis.fetch,
    actEnvironment: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  Object.defineProperties(globalThis, {
    window: { value: dom.window, configurable: true },
    document: { value: dom.window.document, configurable: true },
    navigator: { value: dom.window.navigator, configurable: true },
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let probes = 0;
  globalThis.fetch = async () => {
    probes += 1;
    if (probes === 1) throw new TypeError('ERR_QUIC_PROTOCOL_ERROR');
    return { ok: false, type: 'opaque' };
  };
  let timerId = 0;
  const timers = new Map();
  const delays = new Map();
  dom.window.setTimeout = (callback, delay, ...args) => {
    const id = ++timerId;
    timers.set(id, () => callback(...args));
    delays.set(id, delay);
    return id;
  };
  dom.window.clearTimeout = id => { timers.delete(id); delays.delete(id); };
  const advanceTimer = async () => {
    const next = timers.entries().next();
    assert.equal(next.done, false, 'the preview should have a pending timer');
    const [id, callback] = next.value;
    timers.delete(id);
    delays.delete(id);
    await act(async () => {
      callback();
      await Promise.resolve();
    });
  };

  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    const { Emulator } = await import('../src/components/builder/preview/emulator.tsx');
    const routeChanges = [];
    await act(async () => {
      root.render(React.createElement(Emulator, {
        device: 'desktop',
        previewUrl: 'https://proj-0123456789abcdef01234567.devsites.example.com/?v=1&token=test',
        previewMode: 'static',
        state: 'ready',
        route: '/inventory',
        onRouteChange: route => routeChanges.push(route),
      }));
    });
    const container = dom.window.document.querySelector('[data-emulator-state]');
    assert.equal(container.dataset.emulatorState, 'preparing');
    assert.ok(dom.window.document.querySelector('iframe'), 'static app mounts immediately without a HEAD round trip');
    assert.equal(probes, 0);
    await act(async () => { await Promise.resolve(); });
    const firstFrame = dom.window.document.querySelector('iframe');
    assert.ok(firstFrame);
    assert.ok([...delays.values()].includes(60_000), 'cold navigation has a bounded minute to load');
    assert.ok(![...delays.values()].includes(8000), 'slow initial loads cannot enter an eight-second remount loop');

    await act(async () => {
      firstFrame.dispatchEvent(new dom.window.Event('load'));
    });
    assert.equal(container.dataset.emulatorState, 'preparing', 'iframe load alone is not app readiness');
    assert.ok([...delays.values()].includes(30_000), 'loaded waiting/error pages still retry without interrupting ordinary auth restoration');

    for (let i = 0; i < 3 && dom.window.document.querySelector('iframe') === firstFrame; i++) await advanceTimer();
    const retriedFrame = dom.window.document.querySelector('iframe');
    assert.ok(retriedFrame);
    assert.notEqual(retriedFrame, firstFrame, 'missing bridge handshake remounts the iframe');
    assert.equal(probes, 0, 'bridge verification needs no opaque HEAD probe');

    const requests = [];
    retriedFrame.contentWindow.postMessage = (message, origin) => requests.push({ message, origin });
    await act(async () => retriedFrame.dispatchEvent(new dom.window.Event('load')));
    const savedOrigin = 'https://proj-0123456789abcdef01234567.devsites.example.com';
    assert.deepEqual(requests.find(({ message }) => message.type === 'bump:preview-request-rendered'), {
      message: { source: 'bump-builder', type: 'bump:preview-request-rendered' }, origin: savedOrigin,
    });
    const rendered = async (source, origin) => act(async () => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      source, origin, data: { source: 'bump-preview', type: 'bump:preview-rendered' },
    })));
    await rendered(firstFrame.contentWindow, savedOrigin);
    await rendered(retriedFrame.contentWindow, 'https://wrong.devsites.example.com');
    assert.equal(container.dataset.previewHealth, 'checking');
    await rendered(retriedFrame.contentWindow, savedOrigin);
    assert.equal(container.dataset.emulatorState, 'ready');
    assert.equal(container.dataset.previewHealth, 'healthy');
    assert.deepEqual(routeChanges, [], 'the rendered signal does not report a route');
    await act(async () => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      source: retriedFrame.contentWindow,
      origin: savedOrigin,
      data: { source: 'bump-preview', type: 'bump:preview-state', route: '/inventory?sort=name' },
    })));
    assert.deepEqual(routeChanges, ['/inventory?sort=name'], 'the generated bridge can still report navigation');
    const staticFrame = retriedFrame;
    await act(async () => root.render(React.createElement(Emulator, {
      device: 'desktop', previewUrl: 'https://runner-test.devrunner.example.com/',
      fallbackPreviewUrl: 'https://proj-0123456789abcdef01234567.devsites.example.com/?v=1&token=test',
      previewMode: 'live', state: 'ready',
    })));
    assert.equal(container.dataset.previewSource, 'static-fallback');
    assert.equal(dom.window.document.querySelector('iframe[title="App preview"]'), staticFrame, 'keep the mounted static app during warmup');
    const live = dom.window.document.querySelector('iframe[title="Preparing live preview"]');
    assert.ok(live);
    const signal = async (source, origin) => act(async () => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      source, origin, data: { source: 'bump-preview', type: 'bump:preview-state', route: '/', routes: ['/'] },
    })));
    await act(async () => live.dispatchEvent(new dom.window.Event('load')));
    assert.equal(container.dataset.previewHealth, 'checking', 'a 200 waiting page does not count as a ready app');
    await rendered(live.contentWindow, 'https://runner-test.devrunner.example.com');
    await signal(staticFrame.contentWindow, 'https://runner-test.devrunner.example.com');
    await signal(live.contentWindow, 'https://wrong.devrunner.example.com');
    assert.equal(container.dataset.previewSource, 'static-fallback', 'reject wrong window/origin');
    await signal(live.contentWindow, 'https://runner-test.devrunner.example.com');
    assert.equal(container.dataset.previewHealth, 'healthy');
    assert.equal(container.dataset.previewSource, 'live');
    assert.equal(dom.window.document.querySelector('iframe[title="App preview"]'), live, 'reveal the verified iframe without reloading it');

    // Replay the attached console sequence through the production reducer and
    // mounted UI. Assert actual iframe identity, not just the selected URL.
    const { ServerMockBuilderClient } = await import('../src/lib/builder/server-client.ts');
    const { emptyMockSnapshot } = await import('../src/lib/builder/mock-store.ts');
    const { canSubmitInitialBuilderRequest } = await import('../src/lib/builder/initial-request.ts');
    const saved = 'https://proj-0123456789abcdef01234567.devsites.example.com/?v=1&token=test';
    const client = Object.assign(Object.create(ServerMockBuilderClient.prototype), {
      mode: 'web-app', pendingInput: null, disposed: false,
      snapshot: { ...emptyMockSnapshot('project'), sessionId: 'session', hasSuccessfulBuild: true,
        podStatus: 'ready', livePreviewUrl: 'https://runner-test.devrunner.example.com/', staticPreviewUrl: saved,
        previewMode: 'live', activeRequestId: 'request', buildDetected: true,
        messages: [{ id: 'user', sender: 'user', text: 'Build the app', requestId: 'request', kind: 'message' }] },
      emitSnapshot() {}, scheduleResumePoll() {}, flushPendingGeneration() {},
    });
    const renderSnapshot = async () => act(async () => root.render(React.createElement(Emulator, {
      device: 'desktop', previewUrl: client.snapshot.previewMode === 'live' ? client.snapshot.livePreviewUrl : client.snapshot.staticPreviewUrl,
      fallbackPreviewUrl: client.snapshot.staticPreviewUrl, previewMode: client.snapshot.previewMode,
      state: client.snapshot.phase === 'building' ? 'building' : 'preparing',
    })));
    for (const event of [
      { type: 'ui_edit_update', requestId: 'request', edit: { path: 'src/App.tsx', action: 'edit' } },
      { type: 'projectfilesupdate', payload: [] },
      { type: 'request_status', requestId: 'request', data: { status: 'streaming', metadata: { buildDetected: true } } },
      { type: 'build_step', requestId: 'request', step: { role: 'build', status: 'in-progress' } },
      { type: 'build_step', requestId: 'request', step: { role: 'build', status: 'completed' } },
      { type: 'preview_url_update', url: 'https://runner-test.devrunner.example.com/', isAlreadyRunning: true },
      { type: 'tasks_update', tasks: [] },
      { type: 'stream_done', requestId: 'request' },
      { type: 'build_step', requestId: 'request', step: { role: 'publish', status: 'in-progress' } },
      { type: 'internal_preview_updated', requestId: 'request', success: true, url: saved.replace('v=1', 'v=2') },
      { type: 'credits_updated', creditsBalance: 100 },
    ]) {
      client.reduceWireEvent(event);
      await renderSnapshot();
      assert.equal(dom.window.document.querySelector('iframe[title="App preview"]'), live, event.type);
      assert.equal(canSubmitInitialBuilderRequest('project', client.snapshot), false, 'initial prompt must never replay');
      assert.doesNotMatch(dom.window.document.body.textContent, /Updating live preview|Building changes/);
    }
    client.applyBootstrap({ projectId: 'project', aiProjectId: 'ai', sessionId: 'session', projectStatus: 'active',
      podStatus: 'stopped', hasSuccessfulBuild: true, staticPreviewUrl: saved.replace('v=1', 'v=2'), livePreviewUrl: null,
      messages: [], files: [], references: [], tasks: [], activeRequest: null });
    await renderSnapshot();
    assert.equal(dom.window.document.querySelector('iframe[title="App preview"]'), live, 'history recovery must preserve the live document');
    client.reduceWireEvent({ type: 'stream_done', requestId: 'conversation' });
    await renderSnapshot();
    assert.equal(dom.window.document.querySelector('iframe[title="App preview"]'), live, 'conversation-only completion');
    client.reduceWireEvent({ type: 'runner_status_update', state: 'draining' });
    await renderSnapshot();
    assert.equal(live.isConnected, false, 'draining explicitly releases the live frame');
    assert.match(dom.window.document.querySelector('iframe[title="App preview"]').src, /v=2/, 'fall back to latest saved build');

  } finally {
    act(() => root.unmount());
    globalThis.fetch = previous.fetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
    for (const key of ['window', 'document', 'navigator']) {
      if (previous[key] === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, { value: previous[key], configurable: true });
    }
    dom.window.close();
  }
});
