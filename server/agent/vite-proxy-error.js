/** http-proxy passes either an Express response or a raw WebSocket socket. */
function handleViteProxyError(response, sendLoadingPage) {
  if (!response || response.destroyed) return;
  if (typeof response.status === 'function' && typeof response.send === 'function' &&
      !response.headersSent && !response.writableEnded) {
    sendLoadingPage(response);
  } else if (typeof response.destroy === 'function') {
    // An upgrade socket cannot receive an Express page. Closing it lets HMR
    // reconnect when Vite is ready, and also terminates partial HTTP responses.
    response.destroy();
  }
}

module.exports = { handleViteProxyError };
