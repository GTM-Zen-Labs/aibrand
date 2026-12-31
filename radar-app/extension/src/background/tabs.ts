import type { Platform } from "../shared/types";
import { DASHBOARD_URL, FEED_URLS, platformFromUrl, scanState } from "./state";

const keepalivePorts = new Set<chrome.runtime.Port>();

export function trackKeepalivePort(port: chrome.runtime.Port): void {
  if (port.name !== "radar-keepalive") return;
  keepalivePorts.add(port);
  port.onDisconnect.addListener(() => keepalivePorts.delete(port));
}

export function emitProfileProgress(pct: number, message: string): void {
  const payload = {
    type: "PROFILE_SCAN_PROGRESS",
    pct: Math.max(0, Math.min(100, Number(pct) || 0)),
    message: String(message || "")
  };
  for (const port of keepalivePorts) {
    try {
      port.postMessage(payload);
    } catch {
      // ignore disconnected port
    }
  }
}

export async function sendTabCommand<T = Record<string, unknown>>(
  tabId: number | null,
  msg: Record<string, unknown>
): Promise<T | null> {
  if (!tabId) return null;
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T;
  } catch {
    return null;
  }
}

export async function ensureContentScript(tabId: number): Promise<boolean> {
  const pong = await sendTabCommand<{ ok?: boolean }>(tabId, { type: "PING_CONTENT" });
  if (pong?.ok) return true;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["page_hook.js"],
      world: "MAIN"
    });
  } catch {
    // ignore if page restricts MAIN world injection
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
      world: "ISOLATED"
    });
  } catch {
    return false;
  }
  const pong2 = await sendTabCommand<{ ok?: boolean }>(tabId, { type: "PING_CONTENT" });
  return Boolean(pong2?.ok);
}

export async function waitForTabReady(
  tabId: number,
  timeoutMs = 20000,
  urlCheck: ((url: string) => boolean) | null = null
): Promise<boolean> {
  const started = Date.now();
  let injectedAfterComplete = false;
  while (Date.now() - started < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    const pong = await sendTabCommand<{ ok?: boolean; url?: string }>(tabId, {
      type: "PING_CONTENT"
    });
    const currentUrl = String(pong?.url || tab.url || "");
    const urlOk = !urlCheck || urlCheck(currentUrl);
    if (pong?.ok && urlOk) return true;
    if (tab.status === "complete" && urlOk && !injectedAfterComplete) {
      injectedAfterComplete = true;
      if (await ensureContentScript(tabId)) return true;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

export async function findSocialTab(): Promise<chrome.tabs.Tab | null> {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && platformFromUrl(activeTab.url)) {
    return activeTab;
  }
  const socialTabs = await chrome.tabs.query({
    url: ["https://www.tiktok.com/*", "https://www.facebook.com/*"]
  });
  if (!socialTabs.length) return null;
  socialTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return socialTabs[0];
}

export async function openOrReuseFeedTab(
  platform: Platform,
  preferredTabId: number | null = null
): Promise<number> {
  const key: "tiktok" | "facebook" = platform === "facebook" ? "facebook" : "tiktok";
  const targetUrl = FEED_URLS[key];
  if (preferredTabId) {
    const t = await chrome.tabs.get(preferredTabId).catch(() => null);
    if (t && t.id && platformFromUrl(t.url) === platform) {
      const alreadyFeed =
        (platform === "tiktok" && (t.url || "").includes("/foryou")) ||
        (platform === "facebook" && (t.url || "").includes("/reel"));
      await chrome.tabs.update(
        t.id,
        alreadyFeed ? { active: true } : { url: targetUrl, active: true }
      );
      return t.id;
    }
  }
  const hostPattern =
    platform === "facebook" ? "https://www.facebook.com/*" : "https://www.tiktok.com/*";
  const existing = await chrome.tabs.query({ url: hostPattern });
  if (existing.length > 0 && existing[0].id) {
    await chrome.tabs.update(existing[0].id, { url: targetUrl, active: true });
    return existing[0].id;
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return created.id as number;
}

export async function openDashboard(): Promise<{ ok: boolean }> {
  const existing = await chrome.tabs.query({
    url: [
      "https://radar.zen-labs.link/*",
      "http://127.0.0.1:8787/*",
      "http://localhost:8787/*"
    ]
  });
  if (existing.length > 0 && existing[0].id) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id!, { active: true });
    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true };
  }
  const targetUrl = scanState.apiBase ? `${scanState.apiBase}/` : DASHBOARD_URL;
  await chrome.tabs.create({ url: targetUrl, active: true });
  return { ok: true };
}
