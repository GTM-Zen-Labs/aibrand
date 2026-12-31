(() => {
  let port = null;

  function announceReady() {
    window.postMessage(
      {
        source: "radar_ext_bridge",
        type: "READY",
        extensionId: chrome.runtime.id
      },
      "*"
    );
  }

  function connectKeepalive() {
    try {
      port = chrome.runtime.connect({ name: "radar-keepalive" });
      port.onMessage.addListener((msg) => {
        window.postMessage({ source: "radar_ext_bridge", type: "EVENT", event: msg }, "*");
      });
      port.onDisconnect.addListener(() => {
        port = null;
        setTimeout(connectKeepalive, 2000);
      });
    } catch (_) {}
  }

  connectKeepalive();
  announceReady();

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_web_ui") return;
    if (event.data.type === "PROBE") {
      announceReady();
      return;
    }
    const { reqId, payload } = event.data;
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
        window.postMessage(
          {
            source: "radar_ext_bridge",
            reqId,
            response: err ? { ok: false, error: err } : (response || { ok: false, error: "Empty response" })
          },
          "*"
        );
      });
    } catch (err) {
      window.postMessage(
        {
          source: "radar_ext_bridge",
          reqId,
          response: { ok: false, error: String((err && err.message) || err) }
        },
        "*"
      );
    }
  });
})();
