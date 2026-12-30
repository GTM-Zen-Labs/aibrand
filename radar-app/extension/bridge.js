(() => {
  let port = null;

  function connectKeepalive() {
    try {
      port = chrome.runtime.connect({ name: "radar-keepalive" });
      port.onDisconnect.addListener(() => {
        port = null;
        setTimeout(connectKeepalive, 2000);
      });
    } catch (_) {}
  }

  connectKeepalive();

  window.postMessage(
    {
      source: "radar_ext_bridge",
      type: "READY",
      extensionId: chrome.runtime.id
    },
    "*"
  );

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_web_ui") return;
    const { reqId, payload } = event.data;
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
  });
})();
