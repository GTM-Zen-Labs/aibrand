import type { Platform, PublicAuth, ScanSnapshot, ScanState } from "../shared/types";

export const FEED_URLS: Record<"tiktok" | "facebook", string> = {
  tiktok: "https://www.tiktok.com/foryou",
  facebook: "https://www.facebook.com/reel/"
};

export const DASHBOARD_URL = "http://127.0.0.1:8787/";
export const DEFAULT_API_BASE = "http://127.0.0.1:8787";

export const EXTERNAL_COMMANDS = new Set([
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

export const AUTH_GATED_COMMANDS = new Set([
  "DETECT_CONTEXT",
  "SCAN_PROFILE_URL",
  "UPDATE_PROFILE_STYLE",
  "START_SCAN",
  "RESUME_SCAN",
  "FOCUS_TAB"
]);

export const scanState: ScanState = {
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

export function platformFromUrl(url: string | undefined): Platform {
  const u = String(url || "").toLowerCase();
  if (u.includes("tiktok.com")) return "tiktok";
  if (u.includes("facebook.com")) return "facebook";
  return "";
}

export function snapshot(auth: PublicAuth | null): ScanSnapshot {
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
    auth
  };
}
