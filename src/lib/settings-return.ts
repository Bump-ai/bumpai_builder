const key = "bump:settings-return";
const appRoute = /^\/(?:dashboard|projects(?:\/[a-zA-Z0-9-]+\/builder)?|my-tickets|support)(?:[?#]|$)/;

export function rememberSettingsOrigin() {
  const path = location.pathname + location.search + location.hash;
  if (appRoute.test(path)) {
    try { sessionStorage.setItem(key, path); } catch { /* Storage is optional. */ }
  }
}

export function settingsOrigin() {
  try {
    const path = sessionStorage.getItem(key);
    if (path && appRoute.test(path)) return path;
  } catch { /* Direct entry falls back to the dashboard. */ }
  return "/dashboard";
}
