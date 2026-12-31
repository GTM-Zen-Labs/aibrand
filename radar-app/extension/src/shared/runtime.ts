let contextInvalidated = false;

function isInvalidatedError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "");
  return msg.includes("Extension context invalidated");
}

export function isContextValid(): boolean {
  if (contextInvalidated) return false;
  try {
    if (typeof chrome === "undefined" || !chrome.runtime) return false;
    if ("id" in chrome.runtime) return Boolean(chrome.runtime.id);
    return typeof chrome.runtime.sendMessage === "function";
  } catch {
    return false;
  }
}

export function safeSendMessage<T = unknown>(msg: Record<string, unknown>): Promise<T | null> {
  if (!isContextValid()) return Promise.resolve(null);
  try {
    const result = chrome.runtime.sendMessage(msg) as Promise<T> | undefined;
    return Promise.resolve(result ?? null).catch((err) => {
      if (isInvalidatedError(err)) contextInvalidated = true;
      return null;
    });
  } catch (err) {
    if (isInvalidatedError(err)) contextInvalidated = true;
    return Promise.resolve(null);
  }
}

export function installWindowBugReporter(source: string): void {
  const report = (message: string, stack = ""): void => {
    const text = String(message || `${source} error`);
    if (!isContextValid() || text.includes("Extension context invalidated")) return;
    void safeSendMessage({
      type: "REPORT_BUG",
      source,
      message: text,
      stack: String(stack || ""),
      url: typeof location !== "undefined" ? location.href : ""
    });
  };

  window.addEventListener("error", (ev: ErrorEvent) => {
    const err = ev.error instanceof Error ? ev.error : null;
    report(ev.message || err?.message || `${source} error`, err?.stack || "");
  });

  window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
    const r = ev.reason;
    report(
      r instanceof Error ? r.message : String(r || "Unhandled rejection"),
      r instanceof Error ? r.stack || "" : ""
    );
  });
}
