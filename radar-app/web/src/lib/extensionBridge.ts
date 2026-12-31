import type { ExtensionResponse, ProfileProgressEvent } from "../types";

interface PendingRequest {
  resolve: (value: ExtensionResponse) => void;
  reject: (reason?: unknown) => void;
  timer: number;
  timeoutMs: number;
}

interface ChromePort {
  onMessage: { addListener: (cb: (msg: Record<string, unknown>) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
  disconnect: () => void;
}

interface ChromeRuntime {
  lastError?: { message: string };
  sendMessage?: (
    extensionId: string,
    payload: Record<string, unknown>,
    cb: (res: ExtensionResponse) => void
  ) => void;
  connect?: (extensionId: string, options: { name: string }) => ChromePort;
}

declare global {
  interface Window {
    chrome?: {
      runtime?: ChromeRuntime;
    };
  }
}

type ReadyListener = (extensionId: string) => void;
type ProgressListener = (ev: ProfileProgressEvent) => void;
type InvalidatedListener = () => void;

let bridgeReady = false;
let detectedExtId = "";
let bridgeReqSeq = 0;
let keepalivePort: ChromePort | null = null;
const pendingBridgeReqs = new Map<string, PendingRequest>();
const readyListeners = new Set<ReadyListener>();
const progressListeners = new Set<ProgressListener>();
const invalidatedListeners = new Set<InvalidatedListener>();

function emitProgress(ev: ProfileProgressEvent): void {
  for (const cb of progressListeners) cb(ev);
}

// Listen at module load so READY posted at document_idle before React mounts is never missed.
window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || !event.data || event.data.source !== "radar_ext_bridge") {
    return;
  }
  const data = event.data as {
    type?: string;
    extensionId?: string;
    event?: { type?: string; pct?: number; message?: string };
    reqId?: string;
    response?: ExtensionResponse;
  };

  if (data.type === "EVENT") {
    const ev = data.event;
    if (ev && ev.type === "PROFILE_SCAN_PROGRESS") {
      emitProgress({ pct: Number(ev.pct) || 0, message: String(ev.message || "") });
      for (const [id, entry] of pendingBridgeReqs) {
        window.clearTimeout(entry.timer);
        entry.timer = window.setTimeout(() => {
          pendingBridgeReqs.delete(id);
          entry.reject(new Error("Extension bridge timed out."));
        }, entry.timeoutMs);
      }
    }
    return;
  }

  if (data.type === "READY") {
    bridgeReady = true;
    if (data.extensionId) {
      detectedExtId = data.extensionId;
    }
    for (const cb of readyListeners) cb(detectedExtId);
    return;
  }

  const response = data.response;
  if (
    response &&
    typeof response.error === "string" &&
    response.error.includes("Extension context invalidated")
  ) {
    bridgeReady = false;
    for (const cb of invalidatedListeners) cb();
  }

  if (data.reqId) {
    const entry = pendingBridgeReqs.get(data.reqId);
    if (entry) {
      window.clearTimeout(entry.timer);
      pendingBridgeReqs.delete(data.reqId);
      entry.resolve(response || {});
    }
  }
});

export function probeBridge(): void {
  if (bridgeReady) return;
  window.postMessage({ source: "radar_web_ui", type: "PROBE" }, "*");
}

probeBridge();
window.setTimeout(probeBridge, 400);

export function onBridgeReady(cb: ReadyListener): () => void {
  readyListeners.add(cb);
  if (bridgeReady) cb(detectedExtId);
  return () => {
    readyListeners.delete(cb);
  };
}

export function onProfileProgress(cb: ProgressListener): () => void {
  progressListeners.add(cb);
  return () => {
    progressListeners.delete(cb);
  };
}

export function onBridgeInvalidated(cb: InvalidatedListener): () => void {
  invalidatedListeners.add(cb);
  return () => {
    invalidatedListeners.delete(cb);
  };
}

function extSendViaBridge(
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<ExtensionResponse> {
  return new Promise((resolve, reject) => {
    const reqId = `req_${++bridgeReqSeq}`;
    const timer = window.setTimeout(() => {
      pendingBridgeReqs.delete(reqId);
      reject(new Error("Extension bridge timed out."));
    }, timeoutMs);
    pendingBridgeReqs.set(reqId, { resolve, reject, timer, timeoutMs });
    window.postMessage({ source: "radar_web_ui", reqId, payload }, "*");
  });
}

export function extSend(
  payload: Record<string, unknown>,
  timeoutMs = 15000,
  fallbackExtId = ""
): Promise<ExtensionResponse> {
  if (bridgeReady) {
    return extSendViaBridge(payload, timeoutMs);
  }
  return new Promise((resolve, reject) => {
    const id = fallbackExtId.trim();
    if (!id) {
      reject(
        new Error(
          "Extension bridge not detected. Reload extension and refresh this page, or enter Extension ID."
        )
      );
      return;
    }
    if (!window.chrome?.runtime?.sendMessage) {
      reject(new Error("chrome.runtime unavailable. Open this page in Chrome."));
      return;
    }
    window.chrome.runtime.sendMessage(id, payload, (res) => {
      if (window.chrome?.runtime?.lastError) {
        reject(new Error(window.chrome.runtime.lastError.message));
        return;
      }
      resolve(res || {});
    });
  });
}

export function ensureKeepalive(extId: string): void {
  if (bridgeReady || !extId.trim()) return;
  try {
    if (keepalivePort) keepalivePort.disconnect();
    if (window.chrome?.runtime?.connect) {
      keepalivePort = window.chrome.runtime.connect(extId.trim(), {
        name: "radar-keepalive"
      });
      keepalivePort.onMessage.addListener((ev) => {
        if (ev && ev.type === "PROFILE_SCAN_PROGRESS") {
          emitProgress({
            pct: Number(ev.pct) || 0,
            message: String(ev.message || "")
          });
        }
      });
      keepalivePort.onDisconnect.addListener(() => {
        keepalivePort = null;
      });
    }
  } catch {
    // ignore keepalive failure when extension isn't externally connectable
  }
}
