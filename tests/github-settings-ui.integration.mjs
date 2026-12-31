import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('Git settings reconciles a failed connect and background recovery without repeating the write', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://builder.test/', pretendToBeVisual: true });
  const keys = ['window', 'document', 'navigator', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of ['window', 'document', 'navigator']) Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let repository = null;
  let writes = 0;
  let refresh;
  const originalInterval = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
    if (delay === 10_000) { refresh = callback; return 99999; }
    return originalInterval(callback, delay, ...args);
  };
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, 'https://builder.test').pathname;
    if (path === '/api/auth/token') return Response.json({ token: 'fixture-only' });
    if (path === '/auth/profile') return Response.json({ sub: 'fixture' });
    if (path === '/api/profiles/sync') return Response.json({ id: 'fixture' });
    if (path.includes('workspaces')) return Response.json([]);
    if (path.endsWith('/installations')) return Response.json({ installations: [{ id: 1, repository_selection: 'all', account: { login: 'fixture' } }] });
    if (path.endsWith('/accounts')) return Response.json({ configured: true, accounts: [{ id: 'account', login: 'fixture', own: true }] });
    assert.equal(path, '/api/projects/fixture/github/git');
    if (options.method === 'POST') {
      writes++;
      const action = JSON.parse(options.body).action;
      if (action === 'connect') {
        repository = { owner: 'fixture', name: 'test', branch: 'main', status: 'error' };
        return Response.json({ error: 'GitHub is temporarily unavailable.' }, { status: 503 });
      }
      return Response.json({ error: 'Branch protection prevents this operation.' }, { status: 403 });
    }
    return Response.json({ configured: true, canManage: true, workspaceId: 'workspace', repository });
  };
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { Auth0Provider } = await import('@auth0/nextjs-auth0/client');
  const { ProfileProvider } = await import('../src/contexts/profile-context.tsx');
  const { WorkspaceProvider } = await import('../src/contexts/workspace-context.tsx');
  const { GitHubGitSettings } = await import('../src/components/builder/connectors/github-git-settings.tsx');
  const { clearBuilderAccessToken } = await import('../src/lib/api/authenticated-fetch.ts');
  const root = createRoot(document.getElementById('root'));
  const button = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === name);
  const click = name => React.act(async () => button(name).click());
  try {
    await React.act(async () => root.render(React.createElement(Auth0Provider, { user: { sub: 'fixture' } },
      React.createElement(ProfileProvider, null, React.createElement(WorkspaceProvider, null,
        React.createElement(GitHubGitSettings, { projectId: 'fixture' }))))));
    await click('GitHubTwo-way sync with a GitHub account or organization');
    assert.equal(typeof refresh, 'function', 'polling must start before a repository exists');
    await click('Connect');
    assert.match(document.body.textContent, /Repository connection/);
    assert.match(document.body.textContent, /Sync needs attention/);
    assert.match(document.querySelector('[role="alert"]').textContent, /temporarily unavailable/);
    assert.equal(button('Connect'), undefined, 'do not offer another create after partial success');
    repository = { ...repository, status: 'synced' };
    await React.act(async () => refresh());
    assert.match(document.body.textContent, /Up to date/);
    assert.equal(document.querySelector('[role="alert"]'), null);
    assert.equal(writes, 1, 'recovery only reads status; it never retries creation');
    await click('Re-check');
    await React.act(async () => refresh());
    assert.match(document.querySelector('[role="alert"]').textContent, /Branch protection/, 'poll success must not erase unrelated action failures');
  } finally {
    await React.act(async () => root.unmount());
    clearBuilderAccessToken();
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
