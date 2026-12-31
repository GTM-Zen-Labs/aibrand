interface RadarWindow extends Window {
  __radarPageHookInstalled?: boolean;
}

interface RadarXhr extends XMLHttpRequest {
  __radarUrl?: string;
}

interface HookMessage {
  source: "radar_page_hook";
  platform: "facebook" | "tiktok";
  url: string;
  body: string;
}

const win = window as RadarWindow;

if (!win.__radarPageHookInstalled) {
  win.__radarPageHookInstalled = true;

  const MAX_BYTES = 2 * 1024 * 1024;
  const host = location.hostname || "";
  const platform: "facebook" | "tiktok" | "" = host.includes("facebook.com")
    ? "facebook"
    : host.includes("tiktok.com")
      ? "tiktok"
      : "";

  if (platform) {
    const matchesTarget = (url: unknown): url is string => {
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
    };

    const recentPayloads: HookMessage[] = [];

    const emit = (url: string, body: unknown): void => {
      if (!body || typeof body !== "string" || body.length > MAX_BYTES) return;
      const msg: HookMessage = { source: "radar_page_hook", platform, url, body };
      recentPayloads.push(msg);
      if (recentPayloads.length > 15) recentPayloads.shift();
      window.postMessage(msg, "*");
    };

    window.addEventListener("message", (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== "radar_content_ready") {
        return;
      }
      for (const p of recentPayloads) {
        window.postMessage(p, "*");
      }
    });

    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = async function (...args: Parameters<typeof fetch>): Promise<Response> {
        const res = await origFetch.apply(this, args);
        try {
          const reqUrl =
            typeof args[0] === "string"
              ? args[0]
              : args[0] instanceof Request
                ? args[0].url
                : args[0] instanceof URL
                  ? args[0].toString()
                  : "";
          if (matchesTarget(reqUrl)) {
            res
              .clone()
              .text()
              .then((text) => emit(reqUrl, text))
              .catch(() => {});
          }
        } catch {
          // ignore
        }
        return res;
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
      this: RadarXhr,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      this.__radarUrl = typeof url === "string" ? url : url.toString();
      return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (
      this: RadarXhr,
      ...args: Parameters<XMLHttpRequest["send"]>
    ) {
      const reqUrl = this.__radarUrl || "";
      if (matchesTarget(reqUrl)) {
        this.addEventListener("load", () => {
          try {
            if (typeof this.responseText === "string") {
              emit(reqUrl, this.responseText);
            }
          } catch {
            // ignore
          }
        });
      }
      return origSend.apply(this, args);
    };
  }
}
