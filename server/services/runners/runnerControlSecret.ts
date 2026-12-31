export function requireLegacyRunnerControlSecret(): string {
  const value = process.env.RUNNER_CONTROL_SECRET;
  if (!value || value.length < 32) {
    throw new Error('RUNNER_CONTROL_SECRET must be configured with at least 32 characters');
  }
  return value;
}
