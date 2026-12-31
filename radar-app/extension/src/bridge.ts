import { installWindowBugReporter, isContextValid } from "./shared/runtime";

installWindowBugReporter("extension:bridge");

let port: chrome.runtime.Port | null = null;

function announceReady(): void {
  if (!isContextValid()) return;
  window.postMessage(
    {
      source: "radar_ext_bridge",
      type: "READY",
      extensionId: chrome.runtime.id
    },
    "*"
  );
}

function connectKeepalive(): void {
  if (!isContextValid()) return;
  try {
    port = chrome.runtime.connect({ name: "radar-keepalive" });
    port.onMessage.addListener((msg) => {
      window.postMessage({ source: "radar_ext_bridge", type: "EVENT", event: msg }, "*");
    });
    port.onDisconnect.addListener(() => {
      port = null;
      if (isContextValid()) {
        setTimeout(connectKeepalive, 2000);
      }
    });
  } catch {
    // ignore invalidated context
  }
}

connectKeepalive();
announceReady();

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || !event.data || event.data.source !== "radar_web_ui") return;
  if (event.data.type === "PROBE") {
    announceReady();
    return;
  }
  const { reqId, payload } = event.data as { reqId?: string; payload?: unknown };
  try {
    chrome.runtime.sendMessage(payload, (response) => {
      const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
      window.postMessage(
        {
          source: "radar_ext_bridge",
          reqId,
          response: err
            ? { ok: false, error: err }
            : response || { ok: false, error: "Empty response" }
        },
        "*"
      );
    });
  } catch (err) {
    window.postMessage(
      {
        source: "radar_ext_bridge",
        reqId,
        response: { ok: false, error: String((err as Error)?.message || err) }
      },
      "*"
    );
  }
});
