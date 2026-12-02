(() => {
  "use strict";

  function create({ model, command, closed, error }) {
    const native = location.protocol === "signalatlas:";
    const windowsHost = location.origin === "https://signalatlas.local" && window.chrome?.webview;
    const kinds = ["signal", "channel", "survey", "link"];
    const windows = new Map();
    const prefix = native ? "" : "atlas-" + crypto.randomUUID();
    let watcher;
    function remove(kind) {
      if (windows.delete(kind)) closed(kind);
      if (!windows.size) clearInterval(watcher);
    }
    function sync(kind) {
      if (!windows.has(kind)) return;
      const state = model(kind);
      if (!state) return;
      if (native) {
        window.webkit.messageHandlers.graphState
          .postMessage({ kind, state })
          .catch((e) => error(e.message || String(e)));
      } else {
        const popup = windows.get(kind);
        if (popup.closed) {
          remove(kind);
          return;
        }
        popup.postMessage(
          { type: "atlas-state", kind, state },
          location.origin,
        );
      }
    }
    async function open(kind) {
      if (!kinds.includes(kind)) return;
      try {
        if (native) {
          await window.webkit.messageHandlers.openGraph.postMessage({ kind });
          windows.set(kind, true);
        } else {
          let popup = windows.get(kind);
          if (!popup || popup.closed) {
            popup = window.open(
              "/graph-window.html#" + kind,
              prefix + "-" + kind,
              "popup,width=900,height=630,resizable=yes,scrollbars=yes",
            );
            if (!popup)
              throw new Error(
                "このサイトのポップアップを許可して、もう一度開いてください。",
              );
            windows.set(kind, popup);
            clearInterval(watcher);
            watcher = setInterval(() => {
              for (const [k, w] of windows) if (w.closed) remove(k);
            }, 700);
          }
          popup.focus();
          if (windowsHost) windowsHost.postMessage({ type: "focusGraph", kind });
        }
        sync(kind);
      } catch (e) {
        error(e.message || String(e));
      }
    }
    if (native) {
      window.addEventListener("atlas-graph-command", (e) => {
        const d = e.detail;
        if (d && windows.has(d.kind)) command(d.kind, d.action, d.value);
      });
      window.addEventListener("atlas-graph-closed", (e) =>
        remove(e.detail.kind),
      );
    } else {
      if (windowsHost) windowsHost.addEventListener("message", ({ data }) => {
        if (data?.type === "graphClosed") remove(data.kind);
      });
      window.addEventListener("message", (e) => {
        const d = e.data;
        if (
          e.origin !== location.origin ||
          !d ||
          !windows.has(d.kind) ||
          windows.get(d.kind) !== e.source
        )
          return;
        if (d.type === "atlas-ready") sync(d.kind);
        if (d.type === "atlas-command") command(d.kind, d.action, d.value);
      });
      window.addEventListener("pagehide", () => {
        for (const w of windows.values()) w.close();
      });
    }
    return { open, sync };
  }
  window.AtlasGraphHost = Object.freeze({ create });
})();
