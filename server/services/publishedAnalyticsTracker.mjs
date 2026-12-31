// Shared by the Cloudflare router and the local published-site server.
export const analyticsScriptPath = '/.well-known/bump-analytics.js';
export const analyticsEventPath = '/.well-known/bump-analytics';
export const analyticsScriptTag = '<script defer src="' + analyticsScriptPath + '"></script>';

export const analyticsScript = `(() => {
  if (window.top !== window || navigator.globalPrivacyControl || navigator.doNotTrack === '1' || !crypto.randomUUID) return;
  const endpoint = '${analyticsEventPath}';
  let visit, view, visibleSince, elapsed, lastReport = 0;
  function path() {
    const route = location.hash.startsWith('#/') ? location.hash.slice(1).split(/[?#]/)[0] : location.pathname;
    return route.replace(/\\/$/, '') || '/';
  }
  function acquisition() {
    const params = new URLSearchParams(location.search);
    let referrer = '';
    try {
      const url = new URL(document.referrer);
      if (url.origin !== location.origin) referrer = url.hostname;
    } catch {}
    const medium = (params.get('utm_medium') || '').trim().toLowerCase();
    return {
      referrer,
      sourceTag: (params.get('utm_source') || '').toLowerCase().slice(0, 32),
      social: ['social', 'social-media', 'social_media', 'organic_social', 'paid_social'].includes(medium),
    };
  }
  function session() {
    const now = Date.now();
    if (!visit || now - visit.at > 30 * 60 * 1000) {
      visit = { id: crypto.randomUUID(), ...acquisition() };
    }
    visit.at = now;
  }
  function report() {
    if (!view) return;
    lastReport = Date.now();
    const seconds = Math.min(1800, Math.floor((elapsed + (visibleSince ? performance.now() - visibleSince : 0)) / 1000));
    const body = JSON.stringify({ ...view, seconds });
    fetch(endpoint, { method: 'POST', body, keepalive: true, credentials: 'omit', referrerPolicy: 'strict-origin' }).catch(() => {});
  }
  function navigate() {
    if (document.hidden) return;
    const page = path();
    if (view?.page === page) return;
    if (view && Date.now() - lastReport > 1000) report();
    session();
    elapsed = 0;
    visibleSince = performance.now();
    view = { id: crypto.randomUUID(), session: visit.id, page, referrer: visit.referrer, sourceTag: visit.sourceTag, social: visit.social };
    report();
  }
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      navigate();
      return result;
    };
  }
  addEventListener('popstate', navigate);
  addEventListener('hashchange', navigate);
  addEventListener('pageshow', event => {
    if (event.persisted) { view = undefined; visit = undefined; }
    navigate();
  });
  addEventListener('pagehide', () => { if (Date.now() - lastReport > 1000) report(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (visibleSince) elapsed += performance.now() - visibleSince;
      visibleSince = 0;
      if (Date.now() - lastReport > 1000) report();
    } else if (!view || view.page !== path() || Date.now() - visit.at > 30 * 60 * 1000) {
      view = undefined;
      navigate();
    } else {
      visibleSince = performance.now();
    }
  });
  setInterval(() => {
    if (document.hidden || !view) return;
    session();
    report();
  }, 30_000);
  navigate();
})();`;
