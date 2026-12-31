/** Open synchronously from a click so the browser keeps the popup tied to that gesture. */
export async function openSupabaseAuthorization(
  authorize: (popup: boolean) => Promise<{ authorizationUrl: string; resultId?: string }>,
  signal: AbortSignal,
) {
  const popup = window.open('', '_blank', 'popup,width=620,height=760');
  if (popup) popup.opener = null;
  const close = () => popup?.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const { authorizationUrl, resultId } = await authorize(Boolean(popup));
    signal.throwIfAborted();
    if (new URL(authorizationUrl).origin !== 'https://api.supabase.com') throw new Error('Invalid Supabase authorization URL.');
    if (!popup || !resultId) {
      window.location.assign(authorizationUrl);
      return false;
    }
    await new Promise<void>((resolve, reject) => {
      const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`bump:supabase:${resultId}`) : null;
      const finish = (status: unknown) => {
        window.clearInterval(timer);
        signal.removeEventListener('abort', cancel);
        channel?.close();
        if (status === 'connected') resolve();
        else reject(new Error('Supabase authorization did not complete. Try connecting again.'));
      };
      const cancel = () => finish('error');
      const deadline = Date.now() + 10 * 60_000;
      const timer = window.setInterval(() => {
        if (Date.now() > deadline || (!channel && popup.closed)) return finish('error');
        try {
          const url = new URL(popup.location.href);
          if (url.origin === window.location.origin && url.searchParams.get('resultId') === resultId) finish(url.searchParams.get('status'));
        } catch { /* The authorization page is on a different origin. */ }
      }, 400);
      if (channel) channel.onmessage = event => finish(event.data);
      signal.addEventListener('abort', cancel, { once: true });
      try { popup.location.replace(authorizationUrl); }
      catch { finish('error'); }
    });
    return true;
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
