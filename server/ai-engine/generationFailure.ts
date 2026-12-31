const MAX_DETAIL_LENGTH = 2400;

export const SERVER_INTERRUPTION_MESSAGE = 'The server restarted before this request finished. Ask Bump to continue and verify the app. This request was not marked as a successful build.';

export async function persistServerInterruption(
  history: Pick<import('../chat-history.js').ChatHistoryManager, 'addMessage' | 'saveToDatabase'>,
  requestId: string,
): Promise<string> {
  history.addMessage('assistant', SERVER_INTERRUPTION_MESSAGE, { requestId, stepId: `generation-interrupted-${requestId}` });
  await history.saveToDatabase();
  return SERVER_INTERRUPTION_MESSAGE;
}

/** Keep useful paths/errors while removing credentials from persisted UI diagnostics. */
export function sanitizeGenerationDiagnostic(value: unknown): string {
  let detail = value instanceof Error ? value.message : String(value || 'An unknown error occurred.');
  detail = detail
    .replace(/\u001b\[[\d;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>"'`]+/gi, (value) => {
      try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.toString();
      } catch {
        return '[redacted URL]';
      }
    })
    .replace(/\b(Bearer|Basic)\s+[A-Za-z\d+/_.=-]+/gi, '$1 [redacted]')
    .replace(/(["']?(?:[\w-]*[_-])?(?:token|secret|password|passwd|credential|api[_-]?key|service[_-]?role[_-]?key|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1[redacted]')
    .replace(/\beyJ[A-Za-z\d_-]+\.[A-Za-z\d_-]+\.[A-Za-z\d_-]+\b/g, '[redacted token]')
    .replace(/\b(?:sb_secret_|sbp_|sk-[A-Za-z\d_-]*|AIza)[A-Za-z\d_-]{12,}\b/g, '[redacted key]');

  // Provider errors sometimes repeat the configured credential without a label.
  for (const [name, secret] of Object.entries(process.env)) {
    if (secret && secret.length >= 8 && /TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_KEY|SERVICE_ROLE|DATABASE_URL|MONGODB_URI/i.test(name)) {
      detail = detail.split(secret).join('[redacted]');
    }
  }

  const lines = detail.split('\n').map(line => line.trimEnd()).filter(line => line.trim() && !/^\s*>|^\s*npm (?:notice|warn)/i.test(line));
  const bounded = lines.slice(0, 12).join('\n');
  return bounded.length > MAX_DETAIL_LENGTH ? `${bounded.slice(0, MAX_DETAIL_LENGTH - 1)}…` : bounded;
}

export function unfinishedBuildMessage(lastBuildFailure?: string): string {
  return 'The latest changes have not passed build verification.' +
    (lastBuildFailure ? `\n\n${lastBuildFailure}` : '\nAsk Bump to continue and verify the build.');
}

export function generationFailureMessage(error: unknown, lastBuildFailure?: string): string {
  const raw = error instanceof Error ? error.message : String(error || 'An unknown error occurred.');
  const detail = /recursion limit/i.test(raw)
    ? 'Generation reached its step limit before finishing. Ask Bump to continue so it can finish and verify the latest changes.'
    : sanitizeGenerationDiagnostic(error);
  const buildFailure = lastBuildFailure ? sanitizeGenerationDiagnostic(lastBuildFailure) : '';
  return buildFailure && !detail.includes(buildFailure)
    ? `${detail}\n\nLast build check:\n${buildFailure}`
    : detail;
}
