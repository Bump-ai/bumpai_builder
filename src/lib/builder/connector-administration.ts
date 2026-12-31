export const governedConnectors = ['resend', 'github', 'google_search_console'] as const;
export type GovernedConnector = typeof governedConnectors[number];
export const creationPolicies = ['none', 'admins', 'editors'] as const;
export type CreationPolicy = typeof creationPolicies[number];
export const policyLabels: Record<CreationPolicy, string> = {
  none: 'No one', admins: 'Admins', editors: 'Editors & admins',
};
export const connectorNames = {
  resend: 'Resend', github: 'GitHub API', google_search_console: 'Google Search Console',
  stripe: 'Stripe', shopify: 'Shopify', supabase: 'Supabase', database: 'Bump AI Database',
};
export function effectivePolicy(team: boolean, saved?: CreationPolicy): CreationPolicy {
  return team ? saved ?? 'admins' : 'editors';
}
export function mayCreate(role: string | undefined, policy: CreationPolicy) {
  return policy !== 'none' && (role === 'owner' || role === 'admin' || (role === 'editor' && policy === 'editors'));
}
export interface AdministrationState {
  team: boolean;
  policies: Record<GovernedConnector, { policy: CreationPolicy; inUse: boolean }>;
}
