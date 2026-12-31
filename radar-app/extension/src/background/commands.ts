import type { AuthState, ExtensionResponse, Platform, ProfileData } from "../shared/types";
import {
  authHeaders,
  clearAuthState,
  ensureAuthLoaded,
  getAuthState,
  publicAuth,
  setApiBase,
  setAuthState
} from "./auth";
import { clearFlushTimer, flushBuffer, postRunStatus, syncProfileToServer } from "./api";
import { AUTH_GATED_COMMANDS, DEFAULT_API_BASE, platformFromUrl, scanState, snapshot } from "./state";
import {
  emitProfileProgress,
  ensureContentScript,
  findSocialTab,
  openDashboard,
  openOrReuseFeedTab,
  sendTabCommand,
  waitForTabReady
} from "./tabs";

let countdownTimer: ReturnType<typeof setInterval> | null = null;

function snap() {
  return snapshot(publicAuth());
}

export function startCountdown(): void {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (!scanState.active || !scanState.endsAt) {
      if (countdownTimer) clearInterval(countdownTimer);
      countdownTimer = null;
      return;
    }
    if (Date.now() >= scanState.endsAt) {
      void stopScrollingAndFinish("done");
    }
  }, 1000);
}

export async function stopScrollingAndFinish(
  status: string,
  lastError = ""
): Promise<void> {
  scanState.active = false;
  clearFlushTimer();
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

export async function detectContext(apiBase?: string): Promise<ExtensionResponse> {
  if (apiBase) await setApiBase(apiBase);
  const tab = await findSocialTab();
  if (!tab || !tab.id) {
    return { ok: false, error: "Open a TikTok or Facebook tab first.", state: snap() };
  }
  const platform = platformFromUrl(tab.url);
  if (!scanState.active) {
    scanState.platform = platform;
    scanState.tabId = tab.id;
  }
  await ensureContentScript(tab.id);
  const resp = await sendTabCommand<{ profile?: ProfileData }>(tab.id, {
    type: "DETECT_PROFILE"
  });
  const rawProfile: ProfileData = resp?.profile || {
    handle: "",
    display_name: "",
    bio: "",
    following: []
  };
  const merged = await syncProfileToServer(platform, rawProfile);
  if (!scanState.active) {
    scanState.profile = merged;
  }
  const warning = !merged.handle ? "Logged-in handle not found on tab" : "";
  return { ok: true, platform, profile: merged, tabId: tab.id, warning, state: snap() };
}

export async function handleCommand(
  msg: Record<string, unknown>
): Promise<ExtensionResponse> {
  await ensureAuthLoaded();
  const cmdType = String(msg.type || "");

  if (cmdType === "PING") {
    return { ok: true, state: snap() };
  }

  if (cmdType === "SET_AUTH") {
    if (msg.apiBase) await setApiBase(msg.apiBase);
    const incoming = msg.auth as Partial<AuthState> | undefined;
    if (!incoming?.uid) {
      return { ok: false, error: "Invalid auth payload.", state: snap() };
    }
    await setAuthState(incoming);
    return { ok: true, state: snap() };
  }

  if (cmdType === "CLEAR_AUTH") {
    if (scanState.active) {
      await stopScrollingAndFinish("stopped", "Signed out");
    }
    await clearAuthState();
    return { ok: true, state: snap() };
  }

  if (AUTH_GATED_COMMANDS.has(cmdType) && !getAuthState()?.uid) {
    return {
      ok: false,
      authRequired: true,
      error: "Login required. Sign in on the Radar Dashboard first.",
      state: snap()
    };
  }

  if (cmdType === "DETECT_CONTEXT") {
    return detectContext(msg.apiBase as string | undefined);
  }

  if (cmdType === "SCAN_PROFILE_URL") {
    if (msg.apiBase) await setApiBase(msg.apiBase);
    const profileUrl = String(msg.profileUrl || "").trim();
    const platform = platformFromUrl(profileUrl);
    if (!platform || !/^https?:\/\//i.test(profileUrl)) {
      return { ok: false, error: "Enter a valid TikTok or Facebook profile URL." };
    }
    const normUrl = (u: string) =>
      String(u || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase();
    const targetNorm = normUrl(profileUrl);
    const hostPattern =
      platform === "facebook" ? "https://www.facebook.com/*" : "https://www.tiktok.com/*";
    const openTabs = await chrome.tabs.query({ url: hostPattern });
    let tab = openTabs.find((t) => normUrl(t.url || "") === targetNorm) || null;
    let createdTempTab = false;
    if (tab?.id) {
      emitProfileProgress(5, "Reusing open profile tab…");
      await chrome.tabs.update(tab.id, { active: true });
    } else {
      emitProfileProgress(5, "Opening temporary profile tab…");
      tab = await chrome.tabs.create({ url: profileUrl, active: true });
      createdTempTab = true;
    }

    let resp: { ok?: boolean; profile?: ProfileData } | null = null;
    try {
      emitProfileProgress(15, "Waiting for tab to finish loading…");
      const ready = await waitForTabReady(tab.id!, 25000);
      if (!ready) await ensureContentScript(tab.id!);
      emitProfileProgress(22, "Tab loaded; starting page scan…");
      await new Promise((r) => setTimeout(r, 1200));
      resp = await sendTabCommand<{ ok?: boolean; profile?: ProfileData }>(tab.id!, {
        type: "SCAN_PAGE_PROFILE"
      });
    } finally {
      if (createdTempTab && tab?.id) {
        await chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
    if (!resp?.ok || !resp.profile?.handle) {
      return { ok: false, error: "Could not read profile handle from that page." };
    }
    emitProfileProgress(88, "Researching & synthesizing profile style…");
    const locale = String(msg.locale || "").trim();
    const saved = await syncProfileToServer(platform, resp.profile, "", true, locale);
    if (
      !scanState.active ||
      (scanState.profile?.handle &&
        scanState.profile.handle.toLowerCase() === String(saved.handle || "").toLowerCase())
    ) {
      scanState.profile = saved;
      if (!scanState.active) scanState.platform = platform;
    }
    emitProfileProgress(
      100,
      `Done — @${saved.handle} (${saved.following_count || 0} following, ${saved.recent_posts_count || 0} posts)`
    );
    return { ok: true, platform, profile: saved, tabId: tab.id, state: snap() };
  }

  if (cmdType === "UPDATE_PROFILE_STYLE") {
    if (msg.apiBase) await setApiBase(msg.apiBase);
    const platform = (msg.platform as Platform) || scanState.platform;
    const handle = String(msg.handle || scanState.profile?.handle || "");
    const style = String(msg.style_description || "").trim();
    if (!platform || !handle) {
      scanState.profile = { ...scanState.profile, style_description: style };
      return { ok: true, profile: scanState.profile, state: snap() };
    }
    const synced = await syncProfileToServer(
      platform,
      { ...scanState.profile, handle },
      style
    );
    scanState.profile = synced;
    return { ok: true, profile: synced, state: snap() };
  }

  if (cmdType === "OPEN_DASHBOARD") {
    return openDashboard();
  }

  if (cmdType === "START_SCAN") {
    if (scanState.active) {
      await stopScrollingAndFinish("stopped");
    }
    const apiBase = String(msg.apiBase || scanState.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
    await setApiBase(apiBase);

    let platform: Platform =
      msg.platform && msg.platform !== "auto" ? (msg.platform as Platform) : "";
    let preferredTabId: number | null = null;
    let profile: ProfileData = scanState.profile || {
      handle: "",
      display_name: "",
      bio: "",
      style_description: ""
    };

    const detected = await detectContext(apiBase);
    if (detected.ok) {
      if (!platform && detected.platform) platform = detected.platform;
      preferredTabId = detected.tabId ?? null;
      profile = detected.profile || profile;
    }
    if (!platform) {
      return {
        ok: false,
        error: "No TikTok or Facebook tab detected. Open TikTok or Facebook first.",
        state: snap()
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

    let runId = (msg.runId as string | undefined) || null;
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
        const data = (await res.json()) as { run?: { id?: string } };
        runId = data?.run?.id || null;
        if (!runId) throw new Error("Server did not return run id");
      } catch (err) {
        const errMsg = `Cannot reach Radar API at ${apiBase}: ${String((err as Error)?.message || err)}`;
        scanState.lastError = errMsg;
        return { ok: false, error: errMsg, state: snap() };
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
        ? (u: string) => u.toLowerCase().includes("facebook.com/reel")
        : (u: string) => u.toLowerCase().includes("tiktok.com") && !/tiktok\.com\/@/i.test(u);
    const ready = await waitForTabReady(tabId, 20000, isFeedUrl);
    if (!ready) {
      await stopScrollingAndFinish(
        "paused_checkpoint",
        "Feed tab did not become ready. Log in or reload the tab, then click Resume."
      );
      return { ok: false, error: scanState.lastError, state: snap() };
    }

    startCountdown();
    await sendTabCommand(tabId, { type: "START_SCROLL", autoEngage });
    return { ok: true, state: snap() };
  }

  if (cmdType === "STOP_SCAN") {
    await stopScrollingAndFinish("stopped");
    return { ok: true, state: snap() };
  }

  if (cmdType === "RESUME_SCAN") {
    if (!scanState.runId || !scanState.tabId) {
      return { ok: false, error: "No paused scan to resume." };
    }
    scanState.active = true;
    if (!scanState.endsAt || Date.now() >= scanState.endsAt) {
      scanState.endsAt = Date.now() + Math.max(60, scanState.durationSec) * 1000;
    }
    await postRunStatus("running");
    startCountdown();
    await chrome.tabs.update(scanState.tabId, { active: true });
    await sendTabCommand(scanState.tabId, {
      type: "START_SCROLL",
      autoEngage: scanState.autoEngage
    });
    return { ok: true, state: snap() };
  }

  if (cmdType === "FOCUS_TAB") {
    if (!scanState.tabId) return { ok: false, error: "No active scan tab." };
    await chrome.tabs.update(scanState.tabId, { active: true });
    const tab = await chrome.tabs.get(scanState.tabId).catch(() => null);
    if (tab?.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true, state: snap() };
  }

  return { ok: false, error: `Unknown command: ${cmdType}` };
}
