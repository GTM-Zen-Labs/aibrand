import type { BugPayload } from "../shared/types";
import { authHeaders } from "./auth";
import { flushBuffer, scheduleFlush } from "./api";
import { forwardBug, installServiceWorkerBugHandlers } from "./bugForwarder";
import { handleCommand, stopScrollingAndFinish } from "./commands";
import { EXTERNAL_COMMANDS, FEED_URLS, platformFromUrl, scanState } from "./state";
import {
  emitProfileProgress,
  ensureContentScript,
  sendTabCommand,
  trackKeepalivePort
} from "./tabs";

installServiceWorkerBugHandlers();

chrome.runtime.onConnect.addListener(trackKeepalivePort);
chrome.runtime.onConnectExternal.addListener(trackKeepalivePort);

chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, sender, sendResponse) => {
  if (!msg?.type) return;
  const msgType = String(msg.type);

  if (msgType === "REPORT_BUG") {
    forwardBug(msg as BugPayload);
    sendResponse({ ok: true });
    return;
  }

  if (EXTERNAL_COMMANDS.has(msgType)) {
    handleCommand(msg)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: String((err as Error)?.message || err) })
      );
    return true;
  }

  if (msgType === "PROFILE_SCAN_PROGRESS") {
    emitProfileProgress(Number(msg.pct) || 0, String(msg.message || ""));
    return;
  }

  if (msgType === "RAW_PAYLOAD") {
    if (!scanState.active || !scanState.runId) return;
    if (sender.tab && scanState.tabId && sender.tab.id !== scanState.tabId) return;
    if (msg.platform !== scanState.platform) return;
    const body = msg.body;
    if (typeof body === "string" && body.length > 0) {
      const sig = `${body.length}:${body.slice(0, 120)}`;
      if (scanState.seenPayloads.has(sig)) return;
      scanState.seenPayloads.add(sig);
      if (scanState.seenPayloads.size > 200) scanState.seenPayloads.clear();
      scanState.buffer.push(body);
      if (scanState.capturedCount === 0 || scanState.buffer.length >= 3) {
        void flushBuffer();
      } else {
        scheduleFlush();
      }
    }
    return;
  }

  if (msgType === "CAPTURE_FRAME") {
    if (!scanState.active || !scanState.runId || !msg.url) {
      sendResponse({ ok: false, frame_data_url: "" });
      return true;
    }
    const saveFrame = (dataUrl: string) => {
      fetch(`${scanState.apiBase}/api/frames`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          run_id: scanState.runId,
          platform: scanState.platform,
          url: msg.url,
          frame_data_url: dataUrl
        })
      }).catch(() => {});
    };
    const supplied = typeof msg.frame_data_url === "string" ? msg.frame_data_url : "";
    if (supplied.startsWith("data:image/")) {
      saveFrame(supplied);
      sendResponse({ ok: true, frame_data_url: supplied });
      return true;
    }
    if (!sender.tab?.active || !sender.tab.windowId) {
      sendResponse({ ok: false, frame_data_url: "" });
      return true;
    }
    chrome.tabs.captureVisibleTab(
      sender.tab.windowId,
      { format: "jpeg", quality: 60 },
      (dataUrl) => {
        if (chrome.runtime.lastError || !dataUrl) {
          sendResponse({ ok: false, frame_data_url: "" });
          return;
        }
        saveFrame(dataUrl);
        sendResponse({ ok: true, frame_data_url: dataUrl });
      }
    );
    return true;
  }

  if (msgType === "ASSESS_CURRENT_POST") {
    if (!scanState.active) {
      sendResponse({ should_like: false, should_follow: false, score: 0 });
      return true;
    }
    fetch(`${scanState.apiBase}/api/assess`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        run_id: scanState.runId,
        platform: scanState.platform,
        profile_handle: scanState.profile?.handle || "",
        style_description: scanState.profile?.style_description || "",
        post: msg.post || {},
        frame_data_url: typeof msg.frame_data_url === "string" ? msg.frame_data_url : ""
      })
    })
      .then((r) => r.json())
      .then(sendResponse)
      .catch(() => sendResponse({ should_like: false, should_follow: false, score: 0 }));
    return true;
  }

  if (msgType === "RECORD_INTERACTION") {
    if (!scanState.runId || !msg.url) {
      sendResponse({ ok: false });
      return true;
    }
    fetch(`${scanState.apiBase}/api/interactions`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        run_id: scanState.runId,
        platform: scanState.platform,
        url: msg.url,
        vibe_score: msg.vibe_score,
        liked: Boolean(msg.liked),
        followed: Boolean(msg.followed),
        profile_handle: scanState.profile?.handle || ""
      })
    })
      .then((r) => r.json())
      .then((data: Record<string, unknown>) => {
        if (typeof data.captured_count === "number") scanState.capturedCount = data.captured_count;
        scanState.assessedCount =
          typeof data.assessed_count === "number"
            ? data.assessed_count
            : scanState.assessedCount + 1;
        if (typeof data.liked_count === "number") scanState.likedCount = data.liked_count;
        if (typeof data.followed_count === "number") scanState.followedCount = data.followed_count;
        sendResponse({ ok: true, ...data });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msgType === "CHECKPOINT_DETECTED") {
    if (!scanState.active) return;
    void stopScrollingAndFinish(
      "paused_checkpoint",
      `Checkpoint detected at ${String(msg.url || "social tab")}`
    );
    sendResponse({ ok: true });
    return true;
  }

  if (msgType === "OFF_FEED_REDIRECT") {
    if (scanState.active && scanState.tabId && scanState.platform) {
      const key: "tiktok" | "facebook" =
        scanState.platform === "facebook" ? "facebook" : "tiktok";
      void chrome.tabs.update(scanState.tabId, { url: FEED_URLS[key] });
    }
    sendResponse({ ok: true });
    return true;
  }
});

chrome.runtime.onMessageExternal.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  if (!msg?.type) return;
  handleCommand(msg)
    .then(sendResponse)
    .catch((err) =>
      sendResponse({ ok: false, error: String((err as Error)?.message || err) })
    );
  return true;
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!scanState.active || tabId !== scanState.tabId) return;
  const currentUrl = changeInfo.url || tab?.url || "";
  if (scanState.platform === "tiktok" && /\/live(?:\/|$|\?)/i.test(currentUrl)) {
    await chrome.tabs.update(tabId, { url: FEED_URLS.tiktok });
    return;
  }
  if (changeInfo.status !== "complete") return;
  if (platformFromUrl(tab?.url) !== scanState.platform) return;
  await ensureContentScript(tabId);
  await sendTabCommand(tabId, { type: "START_SCROLL", autoEngage: scanState.autoEngage });
});
