const DEFAULT_SCREENSHOT_MIN_READY_MS = 5000;
const DEFAULT_SCREENSHOT_READY_TIMEOUT_MS = 20000;
const DEFAULT_SCREENSHOT_POLL_MS = 500;
const DEFAULT_SCREENSHOT_STABLE_SAMPLES = 3;

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function screenshotReadinessOptions(env = process.env) {
  return {
    minReadyMs: positiveInteger(env.SCREENSHOT_MIN_READY_MS, DEFAULT_SCREENSHOT_MIN_READY_MS),
    timeoutMs: positiveInteger(env.SCREENSHOT_READY_TIMEOUT_MS, DEFAULT_SCREENSHOT_READY_TIMEOUT_MS),
    pollMs: Math.max(100, positiveInteger(env.SCREENSHOT_READY_POLL_MS, DEFAULT_SCREENSHOT_POLL_MS)),
    stableSamples: Math.max(1, positiveInteger(env.SCREENSHOT_STABLE_SAMPLES, DEFAULT_SCREENSHOT_STABLE_SAMPLES)),
  };
}

function isMeaningfulRender(state) {
  if (!state || !state.rootExists || state.rootHtmlLength === 0) return false;

  return state.textLength >= 12 ||
    state.renderedMediaCount > 0 ||
    (state.visibleElementCount >= 4 && state.rootHtmlLength >= 160);
}

function renderSignature(state) {
  return [
    state.title,
    state.rootChildCount,
    state.visibleElementCount,
    state.renderedMediaCount,
    state.pendingVisibleImages,
  ].join(':');
}

async function readRenderState(page) {
  const state = await page.evaluate(() => {
    const root = document.querySelector('#root');
    const isVisible = (element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number.parseFloat(style.opacity || '1') > 0 &&
        rect.width > 0 &&
        rect.height > 0;
    };

    const scope = root || document.body;
    const visibleElements = Array.from(scope?.querySelectorAll('*') || []).filter(isVisible);
    const visibleImages = Array.from(scope?.querySelectorAll('img') || []).filter(isVisible);
    const renderedMedia = Array.from(scope?.querySelectorAll('img, video, canvas, svg') || []).filter((element) => {
      if (!isVisible(element)) return false;
      if (element.tagName === 'IMG') return element.complete && element.naturalWidth > 0;
      if (element.tagName === 'VIDEO') return element.readyState >= 2;
      return true;
    });
    const text = (scope?.innerText || '').replace(/\s+/g, ' ').trim();

    return {
      title: document.title || '',
      rootExists: Boolean(root),
      rootChildCount: root?.children.length || 0,
      rootHtmlLength: root?.innerHTML.length || 0,
      textLength: text.length,
      visibleElementCount: visibleElements.length,
      renderedMediaCount: renderedMedia.length,
      pendingVisibleImages: visibleImages.filter((image) => !image.complete).length,
    };
  });

  return {
    ...state,
    meaningful: isMeaningfulRender(state),
    signature: renderSignature(state),
  };
}

async function waitForScreenshotReady(page, overrides = {}) {
  const options = { ...screenshotReadinessOptions(), ...overrides };
  const startedAt = Date.now();
  let lastSignature = '';
  let stableSamples = 0;
  let lastState = null;

  while (Date.now() - startedAt <= options.timeoutMs) {
    lastState = await readRenderState(page);
    if (lastState.meaningful && lastState.pendingVisibleImages === 0) {
      stableSamples = lastState.signature === lastSignature ? stableSamples + 1 : 1;
      lastSignature = lastState.signature;

      if (Date.now() - startedAt >= options.minReadyMs && stableSamples >= options.stableSamples) {
        await page.evaluate(() => new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }));
        return { ...lastState, waitedMs: Date.now() - startedAt, stableSamples };
      }
    } else {
      stableSamples = 0;
      lastSignature = '';
    }

    await page.waitForTimeout(options.pollMs);
  }

  const details = lastState ? JSON.stringify(lastState) : 'no render state';
  throw new Error(`Preview did not become screenshot-ready within ${options.timeoutMs}ms (${details})`);
}

module.exports = {
  isMeaningfulRender,
  renderSignature,
  screenshotReadinessOptions,
  waitForScreenshotReady,
};
