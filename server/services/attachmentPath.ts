export const RUNNER_ATTACHMENT_DIRECTORY = '.bumpai/attachments';

export function toRunnerRelativePath(value: string): string {
  const normalized = value.replaceAll('\\', '/');
  return normalized.replace(/^\/app\//, '').replace(/^app\//, '');
}

export function resolveAgentAttachmentPath(
  requestedPath: string,
  availablePaths: string[],
): string {
  const requested = toRunnerRelativePath(requestedPath);
  const available = availablePaths.map(toRunnerRelativePath);

  const exact = available.find((candidate) => candidate === requested);
  if (exact) return exact;

  const requestedName = requested.split('/').pop() || requested;
  const matches = available
    .filter((candidate) => {
      const candidateName = candidate.split('/').pop() || candidate;
      return (
        candidateName === requestedName ||
        candidateName.endsWith(`-${requestedName}`)
      );
    })
    .sort((left, right) => right.localeCompare(left));

  return matches[0] || requested;
}
