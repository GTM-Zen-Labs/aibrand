const FEED_URLS = {
  tiktok: "https://www.tiktok.com/foryou",
  facebook: "https://www.facebook.com/reel/"
};

const scanState = {
  active: false,
  runId: null,
  platform: "tiktok",
  tabId: null,
  apiBase: "http://127.0.0.1:8787",
  targetPosts: 30,
  capturedCount: 0,
  status: "idle",
  lastError: "",
  buffer: []
};

let flushTimer = null;
let flushing = false;
const keepalivePorts = new Set();

function snapshot() {
  return {
    active: scanState.active,
    runId: scanState.runId,
    platform: scanState.platform,
    tabId: scanState.tabId,
    apiBase: scanState.apiBase,
    targetPosts: scanState.targetPosts,
    capturedCount: scanState.capturedCount,
    status: scanState.status,
    lastError: scanState.lastError,
    bufferedPayloads: scanState.buffer.length
  };
}

async function postRunStatus(status, lastError = "") {
  scanState.status = status;
  scanState.lastError = lastError;
  if (!scanState.runId) return;
  try {
    await fetch(`${scanState.apiBase}/api/runs/${encodeURIComponent(scanState.runId)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, last_error: lastError })
    });
  } catch (err) {
    scanState.lastError = String(err && err.message || err);
  }
}

async function sendTabCommand(tabId, msg) {
  if (!tabId) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (_) {
    return null;
  }
}

async function stopScrollingAndFinish(status, lastError = "") {
  scanState.active = false;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  await sendTabCommand(scanState.tabId, { type: "STOP_SCROLL" });
  await flushBuffer();
  await postRunStatus(status, lastError);
}

async function flushBuffer() {
  if (flushing || !scanState.runId || scanState.buffer.length === 0) return;
  flushing = true;
  const batch = scanState.buffer.splice(0, scanState.buffer.length);
  try {
    const res = await fetch(`${scanState.apiBase}/api/ingest/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        run_id: scanState.runId,
        platform: scanState.platform,
        raw_payloads: batch
      })
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    if (typeof data.captured_count === "number") {
      scanState.capturedCount = data.captured_count;
    }
    if (scanState.active && scanState.capturedCount >= scanState.targetPosts) {
      await stopScrollingAndFinish("done");
    }
  } catch (err) {
    scanState.lastError = `ingest failed: ${String(err && err.message || err)}`;
    // Re-queue up to 20 payloads on transient failure
    scanState.buffer = batch.concat(scanState.buffer).slice(0, 20);
  } finally {
    flushing = false;
  }
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(async () => {
    flushTimer = null;
    await flushBuffer();
  }, 3000);
}

async function waitForTabReady(tabId, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") {
      const pong = await sendTabCommand(tabId, { type: "PING_CONTENT" });
      if (pong && pong.ok) return true;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function openOrReuseFeedTab(platform) {
  const targetUrl = FEED_URLS[platform] || FEED_URLS.tiktok;
  const hostPattern = platform === "facebook" ? "https://www.facebook.com/*" : "https://www.tiktok.com/*";
  const existing = await chrome.tabs.query({ url: hostPattern });
  if (existing.length > 0) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
    return tab.id;
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return created.id;
}

const DASHBOARD_URL = "http://127.0.0.1:8787/";
const EXTERNAL_COMMANDS = new Set([
  "PING",
  "START_SCAN",
  "STOP_SCAN",
  "RESUME_SCAN",
  "FOCUS_TAB",
  "OPEN_DASHBOARD"
]);

function trackKeepalivePort(port) {
  if (port.name !== "radar-keepalive") return;
  keepalivePorts.add(port);
  port.onDisconnect.addListener(() => keepalivePorts.delete(port));
}

chrome.runtime.onConnect.addListener(trackKeepalivePort);
chrome.runtime.onConnectExternal.addListener(trackKeepalivePort);

async function openDashboard() {
  const existing = await chrome.tabs.query({
    url: ["http://127.0.0.1:8787/*", "http://localhost:8787/*"]
  });
  if (existing.length > 0) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true };
  }
  await chrome.tabs.create({ url: DASHBOARD_URL, active: true });
  return { ok: true };
}

async function handleCommand(msg) {
  if (msg.type === "PING") {
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "OPEN_DASHBOARD") {
    return openDashboard();
  }

  if (msg.type === "START_SCAN") {
    if (scanState.active) {
      await stopScrollingAndFinish("stopped");
    }
    const platform = msg.platform === "facebook" ? "facebook" : "tiktok";
    const apiBase = (msg.apiBase || "http://127.0.0.1:8787").replace(/\/+$/, "");
    const targetPosts = Math.max(1, Number(msg.targetPosts) || 30);
    const topic = String(msg.topic || "").trim();

    let runId = msg.runId || null;
    if (!runId) {
      try {
        const res = await fetch(`${apiBase}/api/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform, topic, target_posts: targetPosts })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        runId = data && data.run && data.run.id;
        if (!runId) throw new Error("Server did not return run id");
      } catch (err) {
        const errMsg = `Cannot reach Radar API at ${apiBase}: ${String(err && err.message || err)}`;
        scanState.lastError = errMsg;
        return { ok: false, error: errMsg, state: snapshot() };
      }
    }

    scanState.platform = platform;
    scanState.runId = runId;
    scanState.apiBase = apiBase;
    scanState.targetPosts = targetPosts;
    scanState.capturedCount = 0;
    scanState.lastError = "";
    scanState.buffer = [];
    scanState.active = true;
    scanState.status = "running";

    const tabId = await openOrReuseFeedTab(scanState.platform);
    scanState.tabId = tabId;
    const ready = await waitForTabReady(tabId);
    if (!ready) {
      await stopScrollingAndFinish("paused_checkpoint", "Feed tab did not become ready. Log in or reload the tab, then click Resume.");
      return { ok: false, error: scanState.lastError, state: snapshot() };
    }
    await sendTabCommand(tabId, { type: "START_SCROLL" });
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "STOP_SCAN") {
    await stopScrollingAndFinish("stopped");
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "RESUME_SCAN") {
    if (!scanState.runId || !scanState.tabId) {
      return { ok: false, error: "No paused scan to resume." };
    }
    scanState.active = true;
    await postRunStatus("running", "");
    await sendTabCommand(scanState.tabId, { type: "START_SCROLL" });
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "FOCUS_TAB") {
    if (!scanState.tabId) return { ok: false, error: "No active scan tab." };
    await chrome.tabs.update(scanState.tabId, { active: true });
    const tab = await chrome.tabs.get(scanState.tabId).catch(() => null);
    if (tab && tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true, state: snapshot() };
  }

  return { ok: false, error: `Unknown command: ${msg.type}` };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (EXTERNAL_COMMANDS.has(msg.type)) {
    handleCommand(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true;
  }

  if (msg.type === "RAW_PAYLOAD") {
    if (!scanState.active || !scanState.runId) return;
    if (sender.tab && scanState.tabId && sender.tab.id !== scanState.tabId) return;
    if (msg.platform !== scanState.platform) return;
    if (typeof msg.body === "string" && msg.body.length > 0) {
      scanState.buffer.push(msg.body);
      if (scanState.buffer.length >= 6) {
        flushBuffer();
      } else {
        scheduleFlush();
      }
    }
    return;
  }

  if (msg.type === "CHECKPOINT_DETECTED") {
    if (!scanState.active) return;
    stopScrollingAndFinish("paused_checkpoint", `Checkpoint detected at ${msg.url || "social tab"}`);
    sendResponse({ ok: true });
    return true;
  }
});

chrome.runtime.onMessageExternal.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;
  handleCommand(msg)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true;
});
