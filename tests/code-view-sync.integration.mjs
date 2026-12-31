import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

test('Code tab reads current selected files, ignores unrelated edits and fences late reads', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://devbuilder.example.com/' });
  const previous = Object.fromEntries(['window', 'document', 'navigator', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of ['window', 'document', 'navigator']) Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let content = 'A lovely place to begin';
  let pending = null;
  let failure = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/api/auth/token')) return Response.json({ token: 'test-token' });
    assert.match(String(url), /\/files\/read$/);
    const { path } = JSON.parse(options.body);
    calls.push(path);
    if (pending) return new Promise(resolve => { pending.resolve = resolve; });
    return failure ? Response.json({ error: 'Unavailable' }, { status: 503 }) : Response.json({ success: true, content: `${path}: ${content}` });
  };
  const root = createRoot(document.getElementById('root'));
  try {
    const { CodeView } = await import('../src/components/builder/code/code-view.tsx');
    const { clearBuilderAccessToken } = await import('../src/lib/api/authenticated-fetch.ts');
    clearBuilderAccessToken();
    const props = {
      projectId: 'project', runtimeReady: true,
      fileTree: ['App.tsx', 'Other.tsx'].map(name => ({ name, path: `src/${name}`, type: 'file' })),
      sourceFiles: [{ path: 'src/App.tsx', content: 'A quiet place to begin' }],
      fileContentVersions: {},
    };
    const render = async extra => act(async () => { Object.assign(props, extra); root.render(React.createElement(CodeView, props)); });
    const select = async name => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === name).click());
    await render({});
    assert.match(document.body.textContent, /A lovely place to begin/);
    assert.doesNotMatch(document.body.textContent, /A quiet place to begin/);
    assert.ok(document.querySelector('code .token'), 'runner-only reads retain syntax highlighting from the file extension');
    assert.deepEqual(calls, ['src/App.tsx']);
    await render({ fileTreeVersion: 1, fileContentVersions: { 'src/Other.tsx': 1 } });
    assert.equal(calls.length, 1, 'tree and unrelated edits do not download selected content');
    content = 'Updated after tool completion';
    await render({ fileContentVersions: { 'src/App.tsx': 1, 'src/Other.tsx': 1 } });
    assert.equal(calls.length, 2);
    assert.match(document.body.textContent, /Updated after tool completion/);
    pending = {};
    await render({ fileContentVersions: { 'src/App.tsx': 2 } });
    const slow = pending;
    pending = null;
    await select('Other.tsx');
    await act(async () => slow.resolve(Response.json({ content: 'late obsolete App result' })));
    assert.match(document.body.textContent, /src\/Other.tsx: Updated/);
    assert.doesNotMatch(document.body.textContent, /late obsolete/);
    const before = calls.length;
    await select('Other.tsx');
    assert.equal(calls.length, before, 'same valid selection is cached');
    failure = true;
    await render({ fileContentVersions: { 'src/Other.tsx': 2 } });
    assert.match(document.body.textContent, /Select it again to retry/);
    failure = false;
    await select('Other.tsx');
    assert.match(document.body.textContent, /src\/Other.tsx: Updated/);
    content = 'Saved checkpoint';
    await render({ runtimeReady: false, savedVersion: 2 });
    assert.match(document.body.textContent, /Saved checkpoint/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
