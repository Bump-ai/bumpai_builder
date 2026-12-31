function configured(name: string): string | null {
  const value = process.env[name]?.trim();
  return value || null;
}

function productionMissing(name: string): never {
  throw new Error(`${name} must be configured in production`);
}

export function getRuntimeSetting(name: string, developmentFallback: string): string {
  return configured(name) ||
    (process.env.NODE_ENV === 'production' ? productionMissing(name) : developmentFallback);
}

export function getGcpProjectId(): string {
  return configured('GCP_PROJECT_ID') ||
    (process.env.NODE_ENV === 'production' ? productionMissing('GCP_PROJECT_ID') : 'your-cloud-project');
}

export function getProjectsBucketName(): string {
  const explicit = configured('GCP_BUCKET_NAME');
  if (explicit) return explicit;
  if (process.env.NODE_ENV === 'production') return productionMissing('GCP_BUCKET_NAME');
  return `bumpai-projects-dev-${getGcpProjectId()}`;
}

export function getPublishedBucketName(): string {
  const explicit = configured('GCP_PUBLISHED_BUCKET_NAME') || configured('PUBLISHED_BUCKET_NAME');
  if (explicit) return explicit;
  if (process.env.NODE_ENV === 'production') return productionMissing('GCP_PUBLISHED_BUCKET_NAME');
  return `bumpai-published-dev-${getGcpProjectId()}`;
}
