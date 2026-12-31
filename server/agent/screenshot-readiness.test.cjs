const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isMeaningfulRender,
  renderSignature,
  screenshotReadinessOptions,
} = require('./screenshot-readiness.js');

test('rejects an empty React root even when the page has a background', () => {
  assert.equal(isMeaningfulRender({
    rootExists: true,
    rootHtmlLength: 0,
    textLength: 0,
    visibleElementCount: 0,
    renderedMediaCount: 0,
  }), false);
});

test('accepts text, media, or a substantial visible component tree', () => {
  const base = { rootExists: true, rootHtmlLength: 200, textLength: 0, visibleElementCount: 1, renderedMediaCount: 0 };
  assert.equal(isMeaningfulRender({ ...base, textLength: 12 }), true);
  assert.equal(isMeaningfulRender({ ...base, renderedMediaCount: 1 }), true);
  assert.equal(isMeaningfulRender({ ...base, visibleElementCount: 4 }), true);
});

test('render signature changes when user-visible state changes', () => {
  const base = {
    title: 'Preview',
    rootChildCount: 1,
    rootHtmlLength: 200,
    textLength: 40,
    visibleElementCount: 6,
    renderedMediaCount: 0,
    pendingVisibleImages: 0,
  };
  assert.notEqual(renderSignature(base), renderSignature({ ...base, visibleElementCount: 8 }));
});

test('readiness settings have bounded defaults and accept environment overrides', () => {
  assert.deepEqual(screenshotReadinessOptions({}), {
    minReadyMs: 5000,
    timeoutMs: 20000,
    pollMs: 500,
    stableSamples: 3,
  });
  assert.deepEqual(screenshotReadinessOptions({
    SCREENSHOT_MIN_READY_MS: '4000',
    SCREENSHOT_READY_TIMEOUT_MS: '20000',
    SCREENSHOT_READY_POLL_MS: '250',
    SCREENSHOT_STABLE_SAMPLES: '4',
  }), {
    minReadyMs: 4000,
    timeoutMs: 20000,
    pollMs: 250,
    stableSamples: 4,
  });
});
