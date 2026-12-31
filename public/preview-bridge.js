(() => {
  if (window.parent === window || window.__bumpPreviewBridgeInstalled) return;
  window.__bumpPreviewBridgeInstalled = true;

  const normalize = (value) => {
    try {
      const url = new URL(value, window.location.href);
      return `${url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/"}${url.search}${url.hash}`;
    } catch {
      return "/";
    }
  };

  const routes = () => {
    const found = new Set(["/", normalize(window.location.pathname).split(/[?#]/, 1)[0]]);
    document.querySelectorAll("a[href]").forEach((link) => {
      try {
        const url = new URL(link.href, window.location.href);
        if (url.origin !== window.location.origin || /\.[a-z0-9]+$/i.test(url.pathname)) return;
        found.add(normalize(url.pathname).split(/[?#]/, 1)[0]);
      } catch {
        // Ignore malformed application links.
      }
    });
    return [...found].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
  };

  const report = () => {
    window.parent.postMessage(
      {
        source: "bump-preview",
        type: "bump:preview-state",
        route: normalize(`${window.location.pathname}${window.location.search}${window.location.hash}`),
        routes: routes(),
      },
      "*",
    );
  };

  for (const method of ["pushState", "replaceState"]) {
    const original = window.history[method];
    window.history[method] = function (...args) {
      const result = original.apply(this, args);
      queueMicrotask(report);
      return result;
    };
  }

  window.addEventListener("popstate", report);
  window.addEventListener("hashchange", report);
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.source !== "bump-builder") return;
    if (event.data.type === "bump:preview-request-state") report();
  });

  let mutationTimer;
  new MutationObserver(() => {
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(report, 100);
  }).observe(document.documentElement, { childList: true, subtree: true });

  report();
})();
