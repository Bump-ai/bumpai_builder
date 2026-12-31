import { openCodeRequestHeaders } from './OpenCodeRequestHeaders.js';

export function openCodeClientOptions(conversationId?: string) {
  const defaultHeaders = openCodeRequestHeaders(conversationId);
  // LangChain overwrites the OpenAI SDK's User-Agent. Apply the provider's
  // routing headers at the transport boundary, including streamed requests.
  const request: typeof fetch = (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    for (const [name, value] of Object.entries(defaultHeaders)) headers.set(name, value);
    return fetch(input, { ...init, headers });
  };
  return { defaultHeaders, fetch: request };
}
