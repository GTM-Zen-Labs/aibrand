(() => {
  if (window.__radarPageHookInstalled) return;
  window.__radarPageHookInstalled = true;

  const MAX_BYTES = 2 * 1024 * 1024;
  const host = location.hostname || "";
  const platform = host.includes("facebook.com")
    ? "facebook"
    : host.includes("tiktok.com")
      ? "tiktok"
      : "";
  if (!platform) return;

  function matchesTarget(url) {
    if (!url || typeof url !== "string") return false;
    if (platform === "facebook") {
      return url.includes("/api/graphql");
    }
    return (
      url.includes("/api/recommend/item_list") ||
      url.includes("/api/post/item_list") ||
      url.includes("/api/creator/item_list") ||
      url.includes("/api/user/list") ||
      url.includes("/api/search/")
    );
  }

  const recentPayloads = [];

  function emit(url, body) {
    if (!body || typeof body !== "string" || body.length > MAX_BYTES) return;
    const msg = { source: "radar_page_hook", platform, url, body };
    recentPayloads.push(msg);
    if (recentPayloads.length > 15) recentPayloads.shift();
    window.postMessage(msg, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_content_ready") return;
    for (const p of recentPayloads) {
      window.postMessage(p, "*");
    }
  });

  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        if (matchesTarget(reqUrl)) {
          res.clone().text().then((text) => emit(reqUrl, text)).catch(() => {});
        }
      } catch (_) {}
      return res;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__radarUrl = typeof url === "string" ? url : "";
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const reqUrl = this.__radarUrl || "";
    if (matchesTarget(reqUrl)) {
      this.addEventListener("load", () => {
        try {
          if (typeof this.responseText === "string") {
            emit(reqUrl, this.responseText);
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };
})();
