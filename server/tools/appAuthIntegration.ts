import { createHash } from 'node:crypto';
const APP_AUTH_MARKER = "Bump-managed app authentication";

export function canUpgradeStockAuthProvider(source: string, restoreMaintainedClient: boolean): boolean {
  if (!restoreMaintainedClient) return false;
  // Only the exact previous stock component; custom presentation is never inferred.
  return createHash('sha256').update(source.replaceAll('\r\n', '\n').trimEnd()).digest('hex') === '55aa90dc44ab32ff8822c298e67828008cff67fe5d250dba5ce16349f72da777';
}

export function canUpgradeStockAccountSettings(source: string, restoreMaintainedClient: boolean): boolean {
  return restoreMaintainedClient && createHash('sha256').update(source.replaceAll('\r\n', '\n').trimEnd()).digest('hex') === 'b1c57e4cbf790b6a973c1238b25ce6becef7ec1bac4b18f4bf915ed4cf1eaf07';
}

export function isExistingAppAuthIntegration(file: string, source: string, restoreMaintainedClient: boolean): boolean {
  if (source.includes(APP_AUTH_MARKER)) return true;
  if (!restoreMaintainedClient) return false;
  const importsClient = /\bfrom\s*['"]\.\/client['"]/.test(source);
  if (file.endsWith("/AuthPage.tsx"))
    return importsClient && /\bfrom\s*['"]\.\/AuthProvider['"]/.test(source)
      && /\bexport\s+(?:default\s+)?(?:function|const)\s+AuthPage\b/.test(source);
  if (file.endsWith("/AccountSettings.tsx"))
    return importsClient && /\bfrom\s*['"]\.\/AuthProvider['"]/.test(source)
      && /\bexport\s+(?:default\s+)?(?:function|const)\s+AccountSettings\b/.test(source);
  if (file.endsWith("/AuthProvider.tsx"))
    return importsClient && /\bexport\s+(?:default\s+)?(?:function|const)\s+AuthProvider\b/.test(source)
      && /\bexport\s+(?:function|const)\s+useAuth\b/.test(source);
  return false;
}

export const APP_AUTH_METHODS = ["email", "google", "bump", "apple", "microsoft"] as const;
const DEFAULT_METHODS = ['email', 'google', 'bump'];
export function parseAppAuthRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Provide an authentication setup object.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["methods", "restoreMaintainedClient"].includes(key)))
    throw new Error("Only methods and restoreMaintainedClient are accepted. Never supply credentials.");
  if (input.restoreMaintainedClient !== undefined && typeof input.restoreMaintainedClient !== "boolean")
    throw new Error("restoreMaintainedClient must be a boolean.");
  const methods = input.methods ?? [...DEFAULT_METHODS];
  if (
    !Array.isArray(methods) ||
    methods.some((method) => !APP_AUTH_METHODS.includes(method)) ||
    new Set(methods).size !== methods.length
  )
    throw new Error("Choose unique email, google, bump, apple or microsoft methods.");
  return { methods: methods as Array<(typeof APP_AUTH_METHODS)[number]>, restoreMaintainedClient: input.restoreMaintainedClient === true };
}
