const local = process.env.NEXT_PUBLIC_LOCAL_MODE === 'true';
const domain = process.env.NEXT_PUBLIC_PREVIEW_DOMAIN ?? 'devsites.example.com';

export const PUBLISHED_ADDRESS_PREFIX = local
  ? `${(process.env.NEXT_PUBLIC_LOCAL_CONTENT_ORIGIN || 'http://127.0.0.1:3102').replace(/\/$/, '')}/published/`
  : '';
export const PUBLISHED_ADDRESS_SUFFIX = local ? '/' : `.${domain}`;
