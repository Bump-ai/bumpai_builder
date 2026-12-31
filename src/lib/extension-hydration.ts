const COLORZILLA_ATTRIBUTE = "cz-shortcut-listen";
let stopWatching: (() => void) | undefined;

/** Cover extension mutations between client startup and the first React commit. */
export function watchExtensionHydrationAttributes() {
  stopWatching?.();
  let bodyObserver: MutationObserver | undefined;
  let discoveryObserver: MutationObserver | undefined;

  const watchBody = () => {
    const body = document.body;
    if (!body) return false;
    discoveryObserver?.disconnect();

    const removeMarker = () => {
      if (body.hasAttribute(COLORZILLA_ATTRIBUTE)) {
        body.removeAttribute(COLORZILLA_ATTRIBUTE);
      }
    };
    bodyObserver = new MutationObserver(removeMarker);
    bodyObserver.observe(body, { attributes: true, attributeFilter: [COLORZILLA_ATTRIBUTE] });
    removeMarker();
    return true;
  };

  stopWatching = () => {
    bodyObserver?.disconnect();
    discoveryObserver?.disconnect();
  };

  // Streaming can leave the body unavailable when client instrumentation starts.
  if (!watchBody()) {
    discoveryObserver = new MutationObserver(() => { watchBody(); });
    discoveryObserver.observe(document, { childList: true, subtree: true });
  }
}

/** The body has hydrated once its AppProviders child commits. */
export function finishExtensionHydration() {
  stopWatching?.();
  stopWatching = undefined;
}
