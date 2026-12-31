/** Canonical issuer form required by Auth0 tokens and JWKS discovery. */
export function normalizeAuth0Issuer(value = process.env.AUTH0_ISSUER_BASE_URL): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function auth0JwksUri(value = process.env.AUTH0_ISSUER_BASE_URL): string {
  return `${normalizeAuth0Issuer(value)}.well-known/jwks.json`;
}
