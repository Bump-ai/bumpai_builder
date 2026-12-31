"use client";

import * as React from "react";

export function usePreviewInteractions(frame: HTMLIFrameElement | null, onEvent: (data: Record<string, unknown>) => void) {
  const [connection, setConnection] = React.useState<{ frame: HTMLIFrameElement; dark: boolean } | null>(null);
  const listener = React.useRef(onEvent);
  const transport = React.useRef<(message: object) => void>(() => {});
  listener.current = onEvent;

  React.useEffect(() => {
    if (!frame) return;
    const origin = frame.hasAttribute("srcdoc") ? window.location.origin : new URL(frame.src).origin;
    let id = "";
    let waiting: number | undefined;
    const post = (message: object) => frame.contentWindow?.postMessage({
      ...message, source: "bump-builder", type: "bump:interactions", connection: id,
    }, origin);
    transport.current = post;
    function connect() {
      id = crypto.randomUUID();
      setConnection(null);
      window.clearInterval(waiting);
      const ping = () => post({ action: "connect" });
      ping();
      let attempts = 0;
      waiting = window.setInterval(() => {
        if (++attempts >= 40) window.clearInterval(waiting);
        else ping();
      }, 500);
    }
    function receive(event: MessageEvent) {
      if (event.source !== frame?.contentWindow || event.origin !== origin) return;
      const data = event.data;
      if (data?.source !== "bump-interactions" || data.connection !== id) return;
      if (data.type === "ready") {
        window.clearInterval(waiting);
        setConnection({ frame: frame!, dark: data.dark === true });
      } else if (data.type === "appearance") {
        setConnection(current => current && current.dark !== (data.dark === true) ? { ...current, dark: data.dark === true } : current);
      } else {
        listener.current(data);
      }
    }
    window.addEventListener("message", receive);
    frame.addEventListener("load", connect);
    connect();
    return () => {
      post({ action: "mode", mode: null, shortcuts: false });
      post({ action: "pins", anchors: [] });
      window.clearInterval(waiting);
      frame.removeEventListener("load", connect);
      window.removeEventListener("message", receive);
      transport.current = () => {};
    };
  }, [frame]);

  const send = React.useCallback((message: object) => transport.current(message), []);
  return { connection: connection?.frame === frame ? connection : null, send };
}

