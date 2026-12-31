const FEED_URLS = {
  tiktok: "https://www.tiktok.com/foryou",
  facebook: "https://www.facebook.com/reel/"
};

const DASHBOARD_URL = "http://127.0.0.1:8787/";
const DEFAULT_API_BASE = "http://127.0.0.1:8787";
const EXTERNAL_COMMANDS = new Set([
  "PING",
  "SET_AUTH",
  "CLEAR_AUTH",
  "DETECT_CONTEXT",
  "SCAN_PROFILE_URL",
  "UPDATE_PROFILE_STYLE",
  "START_SCAN",
  "STOP_SCAN",
  "RESUME_SCAN",
  "FOCUS_TAB",
  "OPEN_DASHBOARD"
]);

const AUTH_GATED_COMMANDS = new Set([
  "DETECT_CONTEXT",
  "SCAN_PROFILE_URL",
  "UPDATE_PROFILE_STYLE",
  "START_SCAN",
  "RESUME_SCAN",
  "FOCUS_TAB"
]);

let authState = null;
let authLoadPromise = null;

function ensureAuthLoaded() {
  if (!authLoadPromise) {
    authLoadPromise = new Promise((resolve) => {
      if (!chrome.storage || !chrome.storage.local) {
        resolve();
        return;
      }
      chrome.storage.local.get("radar_auth", (res) => {
        authState = res && res.radar_auth && res.radar_auth.uid ? res.radar_auth : null;
        resolve();
      });
    });
  }
  return authLoadPromise;
}

function authHeaders(extra = {}) {
  if (authState && authState.idToken) {
    return { ...extra, Authorization: `Bearer ${authState.idToken}` };
  }
  return { ...extra };
}

const scanState = {
  active: false,
  runId: null,
  platform: "",
  profile: { handle: "", display_name: "", bio: "", style_description: "" },
  tabId: null,
  apiBase: DEFAULT_API_BASE,
  durationSec: 300,
  endsAt: null,
  autoEngage: true,
  capturedCount: 0,
  assessedCount: 0,
  likedCount: 0,
  followedCount: 0,
  status: "idle",
  lastError: "",
  buffer: [],
  seenPayloads: new Set()
};

let flushTimer = null;
let countdownTimer = null;
let flushing = false;
const keepalivePorts = new Set();

function snapshot() {
  const remainingSec =
    scanState.active && scanState.endsAt
      ? Math.max(0, Math.ceil((scanState.endsAt - Date.now()) / 1000))
      : 0;
  return {
    active: scanState.active,
    runId: scanState.runId,
    platform: scanState.platform,
    profile: scanState.profile,
    tabId: scanState.tabId,
    apiBase: scanState.apiBase,
    durationSec: scanState.durationSec,
    endsAt: scanState.endsAt,
    remainingSec,
    autoEngage: scanState.autoEngage,
    capturedCount: scanState.capturedCount,
    assessedCount: scanState.assessedCount,
    likedCount: scanState.likedCount,
    followedCount: scanState.followedCount,
    status: scanState.status,
    lastError: scanState.lastError,
    bufferedPayloads: scanState.buffer.length,
    auth: authState
      ? {
          uid: authState.uid,
          email: authState.email || "",
          displayName: authState.displayName || ""
        }
      : null
  };
}

function platformFromUrl(url) {
  const u = String(url || "").toLowerCase();
  if (u.includes("tiktok.com")) return "tiktok";
  if (u.includes("facebook.com")) return "facebook";
  return "";
}

async function postRunStatus(status, lastError = "") {
  scanState.status = status;
  scanState.lastError = lastError;
  if (!scanState.runId) return;
  try {
    await fetch(`${scanState.apiBase}/api/runs/${encodeURIComponent(scanState.runId)}/status`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status, last_error: lastError })
    });
  } catch (err) {
    scanState.lastError = String((err && err.message) || err);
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

function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (!scanState.active || !scanState.endsAt) {
      clearInterval(countdownTimer);
      countdownTimer = null;
      return;
    }
    if (Date.now() >= scanState.endsAt) {
      stopScrollingAndFinish("done");
    }
  }, 1000);
}

async function stopScrollingAndFinish(status, lastError = "") {
  scanState.active = false;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  await sendTabCommand(scanState.tabId, { type: "STOP_SCROLL" });
  await flushBuffer();
  await postRunStatus(status, lastError);
  if (status === "stopped" || status === "done") {
    scanState.runId = null;
  }
}

async function flushBuffer() {
  if (flushing || !scanState.runId || scanState.buffer.length === 0) return;
  flushing = true;
  const batch = scanState.buffer.splice(0, scanState.buffer.length);
  try {
    const res = await fetch(`${scanState.apiBase}/api/ingest/batch`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        run_id: scanState.runId,
        platform: scanState.platform,
        raw_payloads: batch
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (typeof data.captured_count === "number") {
      scanState.capturedCount = data.captured_count;
    }
  } catch (err) {
    scanState.lastError = `ingest failed: ${String((err && err.message) || err)}`;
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
  }, 1500);
}

async function waitForTabReady(tabId, timeoutMs = 20000, urlCheck = null) {
  const started = Date.now();
  let injectedAfterComplete = false;
  while (Date.now() - started < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    const pong = await sendTabCommand(tabId, { type: "PING_CONTENT" });
    const currentUrl = String((pong && pong.url) || tab.url || "");
    const urlOk = !urlCheck || urlCheck(currentUrl);
    if (pong && pong.ok && urlOk) return true;
    if (tab.status === "complete" && urlOk && !injectedAfterComplete) {
      injectedAfterComplete = true;
      if (await ensureContentScript(tabId)) return true;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function findSocialTab() {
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

async function syncProfileToServer(platform, profile, styleOverride = "", recomputeStyle = false) {
  if (!platform || !profile || !profile.handle) return profile;
  const following = Array.isArray(profile.following) ? profile.following : [];
  const recentPosts = Array.isArray(profile.recent_posts) ? profile.recent_posts : [];
  const explicitCount =
    typeof profile.following_count === "number" && profile.following_count >= 0
      ? profile.following_count
      : null;
  const followingPrivate = Boolean(profile.following_private);
  try {
    const res = await fetch(`${scanState.apiBase}/api/profiles/sync`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        platform,
        handle: profile.handle,
        display_name: profile.display_name || "",
        bio: profile.bio || "",
        following,
        recent_posts: recentPosts,
        style_description: styleOverride || profile.style_description || "",
        recompute_style: Boolean(recomputeStyle)
      })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.profile) {
        const savedFollowing = Array.isArray(data.profile.following_json)
          ? data.profile.following_json
          : following;
        return {
          handle: data.profile.handle || profile.handle,
          display_name: data.profile.display_name || profile.display_name || "",
          bio: data.profile.bio || profile.bio || "",
          following: savedFollowing,
          following_count: explicitCount !== null ? explicitCount : savedFollowing.length,
          following_private: followingPrivate,
          recent_posts_count: recentPosts.length,
          style_description: data.profile.style_description || ""
        };
      }
    }
  } catch (_) {}
  return {
    ...profile,
    following_count: explicitCount !== null ? explicitCount : following.length,
    following_private: followingPrivate,
    recent_posts_count: recentPosts.length
  };
}

async function ensureContentScript(tabId) {
  const pong = await sendTabCommand(tabId, { type: "PING_CONTENT" });
  if (pong && pong.ok) return true;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["page_hook.js"],
      world: "MAIN"
    });
  } catch (_) {}
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
      world: "ISOLATED"
    });
  } catch (_) {
    return false;
  }
  const pong2 = await sendTabCommand(tabId, { type: "PING_CONTENT" });
  return Boolean(pong2 && pong2.ok);
}

async function detectContext(apiBase) {
  if (apiBase) scanState.apiBase = apiBase.replace(/\/+$/, "");
  const tab = await findSocialTab();
  if (!tab) {
    return { ok: false, error: "Open a TikTok or Facebook tab first.", state: snapshot() };
  }
  const platform = platformFromUrl(tab.url);
  if (!scanState.active) {
    scanState.platform = platform;
    scanState.tabId = tab.id;
  }
  await ensureContentScript(tab.id);
  const resp = await sendTabCommand(tab.id, { type: "DETECT_PROFILE" });
  const rawProfile = (resp && resp.profile) || { handle: "", display_name: "", bio: "", following: [] };
  const merged = await syncProfileToServer(platform, rawProfile);
  if (!scanState.active) {
    scanState.profile = merged;
  }
  const warning = !merged.handle ? "Logged-in handle not found on tab" : "";
  return { ok: true, platform, profile: merged, tabId: tab.id, warning, state: snapshot() };
}

async function openOrReuseFeedTab(platform, preferredTabId = null) {
  const targetUrl = FEED_URLS[platform] || FEED_URLS.tiktok;
  if (preferredTabId) {
    const t = await chrome.tabs.get(preferredTabId).catch(() => null);
    if (t && platformFromUrl(t.url) === platform) {
      const alreadyFeed =
        (platform === "tiktok" && t.url.includes("/foryou")) ||
        (platform === "facebook" && t.url.includes("/reel"));
      if (alreadyFeed) {
        await chrome.tabs.update(t.id, { active: true });
      } else {
        await chrome.tabs.update(t.id, { url: targetUrl, active: true });
      }
      return t.id;
    }
  }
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

function trackKeepalivePort(port) {
  if (port.name !== "radar-keepalive") return;
  keepalivePorts.add(port);
  port.onDisconnect.addListener(() => keepalivePorts.delete(port));
}

function emitProfileProgress(pct, message) {
  const payload = {
    type: "PROFILE_SCAN_PROGRESS",
    pct: Math.max(0, Math.min(100, Number(pct) || 0)),
    message: String(message || "")
  };
  for (const port of keepalivePorts) {
    try {
      port.postMessage(payload);
    } catch (_) {}
  }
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
  await ensureAuthLoaded();

  if (msg.type === "PING") {
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "SET_AUTH") {
    const incoming = msg.auth;
    if (!incoming || !incoming.uid) {
      return { ok: false, error: "Invalid auth payload.", state: snapshot() };
    }
    authState = {
      uid: String(incoming.uid),
      email: String(incoming.email || ""),
      displayName: String(incoming.displayName || ""),
      idToken: String(incoming.idToken || ""),
      updatedAt: Date.now()
    };
    if (chrome.storage && chrome.storage.local) {
      await new Promise((resolve) => chrome.storage.local.set({ radar_auth: authState }, resolve));
    }
    return { ok: true, state: snapshot() };
  }

  if (msg.type === "CLEAR_AUTH") {
    if (scanState.active) {
      await stopScrollingAndFinish("stopped", "Signed out");
    }
    authState = null;
    if (chrome.storage && chrome.storage.local) {
      await new Promise((resolve) => chrome.storage.local.remove("radar_auth", resolve));
    }
    return { ok: true, state: snapshot() };
  }

  if (AUTH_GATED_COMMANDS.has(msg.type) && (!authState || !authState.uid)) {
    return {
      ok: false,
      authRequired: true,
      error: "Login required. Sign in on the Radar Dashboard first.",
      state: snapshot()
    };
  }

  if (msg.type === "DETECT_CONTEXT") {
    return detectContext(msg.apiBase);
  }

  if (msg.type === "SCAN_PROFILE_URL") {
    if (msg.apiBase) scanState.apiBase = String(msg.apiBase).replace(/\/+$/, "");
    const profileUrl = String(msg.profileUrl || "").trim();
    const platform = platformFromUrl(profileUrl);
    if (!platform || !/^https?:\/\//i.test(profileUrl)) {
      return { ok: false, error: "Enter a valid TikTok or Facebook profile URL." };
    }
    const normUrl = (u) => String(u || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase();
    const targetNorm = normUrl(profileUrl);
    const hostPattern = platform === "facebook" ? "https://www.facebook.com/*" : "https://www.tiktok.com/*";
    const openTabs = await chrome.tabs.query({ url: hostPattern });
    let tab = openTabs.find((t) => normUrl(t.url) === targetNorm) || null;
    let createdTempTab = false;
    if (tab) {
      emitProfileProgress(5, "Reusing open profile tab…");
      await chrome.tabs.update(tab.id, { active: true });
    } else {
      emitProfileProgress(5, "Opening temporary profile tab…");
      tab = await chrome.tabs.create({ url: profileUrl, active: true });
      createdTempTab = true;
    }

    let resp = null;
    try {
      emitProfileProgress(15, "Waiting for tab to finish loading…");
      const ready = await waitForTabReady(tab.id, 25000);
      if (!ready) {
        await ensureContentScript(tab.id);
      }
      emitProfileProgress(22, "Tab loaded; starting page scan…");
      await new Promise((r) => setTimeout(r, 1200));
      resp = await sendTabCommand(tab.id, { type: "SCAN_PAGE_PROFILE" });
    } finally {
      if (createdTempTab && tab && tab.id) {
        await chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
    if (!resp || !resp.ok || !resp.profile || !resp.profile.handle) {
      return { ok: false, error: "Could not read profile handle from that page." };
    }
    emitProfileProgress(88, "Researching & synthesizing profile style…");
    const saved = await syncProfileToServer(platform, resp.profile, "", true);
    if (
      scanState.profile &&
      scanState.profile.handle &&
      scanState.profile.handle.toLowerCase() === String(saved.handle || "").toLowerCase()
    ) {
      scanState.profile = saved;
    }
    emitProfileProgress(
      100,
      `Done — @${saved.handle} (${saved.following_count || 0} following, ${saved.recent_posts_count || 0} posts)`
    );
    return {
      ok: true,
      platform,
      profile: { ...saved, platform },
      tabId: tab.id,
      state: snapshot()
    };
  }

  if (msg.type === "UPDATE_PROFILE_STYLE") {
    const platform = msg.platform || scanState.platform;
    const handle = msg.handle || (scanState.profile && scanState.profile.handle) || "";
    const style = String(msg.style_description || "").trim();
    if (!platform || !handle) {
      scanState.profile = { ...scanState.profile, style_description: style };
      return { ok: true, profile: scanState.profile, state: snapshot() };
    }
    const synced = await syncProfileToServer(platform, { ...scanState.profile, handle }, style);
    scanState.profile = synced;
    return { ok: true, profile: synced, state: snapshot() };
  }

  if (msg.type === "OPEN_DASHBOARD") {
    return openDashboard();
  }

  if (msg.type === "START_SCAN") {
    if (scanState.active) {
      await stopScrollingAndFinish("stopped");
    }

    const apiBase = (msg.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
    scanState.apiBase = apiBase;

    // Auto-detect platform & profile from active/recent social tab
    let platform = msg.platform && msg.platform !== "auto" ? msg.platform : "";
    let preferredTabId = null;
    let profile = scanState.profile || { handle: "", display_name: "", bio: "", style_description: "" };

    const detected = await detectContext(apiBase);
    if (detected.ok) {
      if (!platform) platform = detected.platform;
      preferredTabId = detected.tabId;
      profile = detected.profile || profile;
    }
    if (!platform) {
      return {
        ok: false,
        error: "No TikTok or Facebook tab detected. Open TikTok or Facebook first.",
        state: snapshot()
      };
    }

    const styleOverride = String(msg.profileStyle || "").trim();
    if (styleOverride) {
      profile = { ...profile, style_description: styleOverride };
      if (profile.handle) {
        profile = await syncProfileToServer(platform, profile, styleOverride);
      }
    }

    const durationSec = Math.max(15, Math.min(10800, Number(msg.durationSec) || 300));
    const autoEngage = msg.autoEngage !== false;
    const topic = String(msg.topic || "").trim();

    let runId = msg.runId || null;
    if (!runId) {
      try {
        const res = await fetch(`${apiBase}/api/runs`, {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            platform,
            account_handle: profile.handle || "",
            profile_style: profile.style_description || "",
            topic,
            duration_sec: durationSec
          })
        });
        if (res.status === 401 || res.status === 403) {
          throw new Error("Session expired or access denied — sign in on the Radar Dashboard.");
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        runId = data && data.run && data.run.id;
        if (!runId) throw new Error("Server did not return run id");
      } catch (err) {
        const errMsg = `Cannot reach Radar API at ${apiBase}: ${String((err && err.message) || err)}`;
        scanState.lastError = errMsg;
        return { ok: false, error: errMsg, state: snapshot() };
      }
    }

    scanState.platform = platform;
    scanState.profile = profile;
    scanState.runId = runId;
    scanState.durationSec = durationSec;
    scanState.endsAt = Date.now() + durationSec * 1000;
    scanState.autoEngage = autoEngage;
    scanState.capturedCount = 0;
    scanState.assessedCount = 0;
    scanState.likedCount = 0;
    scanState.followedCount = 0;
    scanState.lastError = "";
    scanState.buffer = [];
    scanState.seenPayloads = new Set();
    scanState.active = true;
    scanState.status = "running";

    const tabId = await openOrReuseFeedTab(platform, preferredTabId);
    scanState.tabId = tabId;
    const isFeedUrl =
      platform === "facebook"
        ? (u) => u.toLowerCase().includes("facebook.com/reel")
        : (u) => u.toLowerCase().includes("tiktok.com") && !/tiktok\.com\/@/i.test(u);
    const ready = await waitForTabReady(tabId, 20000, isFeedUrl);
    if (!ready) {
      await stopScrollingAndFinish(
        "paused_checkpoint",
        "Feed tab did not become ready. Log in or reload the tab, then click Resume."
      );
      return { ok: false, error: scanState.lastError, state: snapshot() };
    }

    startCountdown();
    await sendTabCommand(tabId, { type: "START_SCROLL", autoEngage });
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
    if (!scanState.endsAt || Date.now() >= scanState.endsAt) {
      scanState.endsAt = Date.now() + scanState.durationSec * 1000;
    }
    await postRunStatus("running", "");
    startCountdown();
    await sendTabCommand(scanState.tabId, { type: "START_SCROLL", autoEngage: scanState.autoEngage });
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
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  }

  if (msg.type === "PROFILE_SCAN_PROGRESS") {
    emitProfileProgress(msg.pct, msg.message);
    return;
  }

  if (msg.type === "RAW_PAYLOAD") {
    if (!scanState.active || !scanState.runId) return;
    if (sender.tab && scanState.tabId && sender.tab.id !== scanState.tabId) return;
    if (msg.platform !== scanState.platform) return;
    if (typeof msg.body === "string" && msg.body.length > 0) {
      const sig = `${msg.body.length}:${msg.body.slice(0, 120)}`;
      if (scanState.seenPayloads.has(sig)) return;
      scanState.seenPayloads.add(sig);
      if (scanState.seenPayloads.size > 200) {
        scanState.seenPayloads.clear();
      }
      scanState.buffer.push(msg.body);
      if (scanState.capturedCount === 0 || scanState.buffer.length >= 3) {
        flushBuffer();
      } else {
        scheduleFlush();
      }
    }
    return;
  }

  if (msg.type === "CAPTURE_FRAME") {
    if (!scanState.active || !scanState.runId || !msg.url) {
      sendResponse({ ok: false, frame_data_url: "" });
      return true;
    }
    const saveFrame = (dataUrl) => {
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
    if (!sender.tab || !sender.tab.active || !sender.tab.windowId) {
      sendResponse({ ok: false, frame_data_url: "" });
      return true;
    }
    chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: "jpeg", quality: 60 }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ ok: false, frame_data_url: "" });
        return;
      }
      saveFrame(dataUrl);
      sendResponse({ ok: true, frame_data_url: dataUrl });
    });
    return true;
  }

  if (msg.type === "ASSESS_CURRENT_POST") {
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
        profile_handle: (scanState.profile && scanState.profile.handle) || "",
        style_description: (scanState.profile && scanState.profile.style_description) || "",
        post: msg.post || {},
        frame_data_url: typeof msg.frame_data_url === "string" ? msg.frame_data_url : ""
      })
    })
      .then((r) => r.json())
      .then(sendResponse)
      .catch(() => sendResponse({ should_like: false, should_follow: false, score: 0 }));
    return true;
  }

  if (msg.type === "RECORD_INTERACTION") {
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
        profile_handle: (scanState.profile && scanState.profile.handle) || ""
      })
    })
      .then((r) => r.json())
      .then((data) => {
        if (typeof data.captured_count === "number") scanState.capturedCount = data.captured_count;
        scanState.assessedCount =
          typeof data.assessed_count === "number" ? data.assessed_count : scanState.assessedCount + 1;
        if (typeof data.liked_count === "number") scanState.likedCount = data.liked_count;
        if (typeof data.followed_count === "number") scanState.followedCount = data.followed_count;
        sendResponse({ ok: true, ...data });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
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
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!scanState.active || tabId !== scanState.tabId) return;
  if (changeInfo.status !== "complete") return;
  if (platformFromUrl(tab && tab.url) !== scanState.platform) return;
  await ensureContentScript(tabId);
  await sendTabCommand(tabId, { type: "START_SCROLL", autoEngage: scanState.autoEngage });
});
