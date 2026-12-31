import type { BugPayload } from "../shared/types";
import { authHeaders, ensureAuthLoaded } from "./auth";
import { DEFAULT_API_BASE, scanState } from "./state";

const recentBugs = new Map<string, number>();

export function forwardBug(payload: BugPayload): void {
  const message = String(payload?.message || "").trim().slice(0, 2000);
  if (!message || message.includes("/api/client-logs")) return;
  const now = Date.now();
  const key = `${payload?.source || "extension"}:${message.slice(0, 180)}`;
  const last = recentBugs.get(key);
  if (last && now - last < 5000) return;
  recentBugs.set(key, now);
  if (recentBugs.size > 100) recentBugs.clear();

  void ensureAuthLoaded().then(() => {
    fetch(`${scanState.apiBase || DEFAULT_API_BASE}/api/client-logs`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        source: String(payload?.source || "extension").slice(0, 64),
        level: String(payload?.level || "error"),
        message,
        stack: String(payload?.stack || "").slice(0, 4000),
        url: String(payload?.url || "").slice(0, 500),
        context:
          payload?.context && typeof payload.context === "object"
            ? payload.context
            : {}
      })
    }).catch(() => {});
  });
}

export function installServiceWorkerBugHandlers(): void {
  self.addEventListener("error", (ev: Event) => {
    const e = ev as ErrorEvent;
    const err = e.error instanceof Error ? e.error : null;
    forwardBug({
      source: "extension:background",
      message: e.message || err?.message || "Service worker error",
      stack: err?.stack || (e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : "")
    });
  });

  self.addEventListener("unhandledrejection", (ev: Event) => {
    const r = (ev as PromiseRejectionEvent).reason;
    forwardBug({
      source: "extension:background",
      message: r instanceof Error ? r.message : String(r || "Unhandled rejection"),
      stack: r instanceof Error ? r.stack || "" : ""
    });
  });
}
