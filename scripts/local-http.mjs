import { request } from 'node:http';

/** Buffered local test requests. node:http preserves Host overrides that fetch can discard. */
export function localHttpFetch(input, options = {}) {
  const url = new URL(input);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
    throw new Error('Local HTTP requests require an HTTP loopback URL');
  }
  const method = (options.method || 'GET').toUpperCase();
  const headers = Object.fromEntries(new Headers(options.headers));
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, headers, signal: options.signal || AbortSignal.timeout(15_000),
    }, (incoming) => {
      const chunks = [];
      incoming.on('data', (chunk) => chunks.push(chunk));
      incoming.on('error', reject);
      incoming.on('end', () => {
        try {
          const responseHeaders = new Headers();
          for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
            responseHeaders.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
          }
          const status = incoming.statusCode;
          const body = method === 'HEAD' || [204, 205, 304].includes(status)
            ? null
            : Buffer.concat(chunks);
          // Redirects are intentionally returned to the caller without following them.
          resolve(new Response(body, { status, statusText: incoming.statusMessage, headers: responseHeaders }));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
