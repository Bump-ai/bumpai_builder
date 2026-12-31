/** Use the browser's UUID for the entire generation lifecycle when it is safe to do so. */
export function generationRequestId(
  clientRequestId: unknown,
  fallbackId: string,
  isTaken: (requestId: string) => boolean,
): string {
  return typeof clientRequestId === 'string' &&
    /^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientRequestId) &&
    !isTaken(clientRequestId)
    ? clientRequestId
    : fallbackId;
}
