import type { Platform, ProfileData } from "../shared/types";
import { authHeaders } from "./auth";
import { scanState } from "./state";

let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

export function clearFlushTimer(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

export async function postRunStatus(status: string, lastError = ""): Promise<void> {
  scanState.status = status;
  scanState.lastError = lastError;
  if (!scanState.runId) return;
  try {
    await fetch(
      `${scanState.apiBase}/api/runs/${encodeURIComponent(scanState.runId)}/status`,
      {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ status, last_error: lastError })
      }
    );
  } catch (err) {
    scanState.lastError = String((err as Error)?.message || err);
  }
}

export async function flushBuffer(): Promise<void> {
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
    const data = (await res.json()) as { captured_count?: number };
    if (typeof data.captured_count === "number") {
      scanState.capturedCount = data.captured_count;
    }
  } catch (err) {
    scanState.lastError = `ingest failed: ${String((err as Error)?.message || err)}`;
    scanState.buffer = batch.concat(scanState.buffer).slice(0, 20);
  } finally {
    flushing = false;
  }
}

export function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushBuffer();
  }, 1500);
}

export async function syncProfileToServer(
  platform: Platform,
  profile: ProfileData,
  styleOverride = "",
  recomputeStyle = false,
  locale = ""
): Promise<ProfileData> {
  if (!platform || !profile?.handle) return profile;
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
        recompute_style: Boolean(recomputeStyle),
        locale: locale || ""
      })
    });
    if (res.ok) {
      const data = (await res.json()) as {
        profile?: ProfileData & { following_json?: ProfileData["following"] };
      };
      if (data?.profile) {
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
  } catch {
    // return local profile on network error
  }
  return {
    ...profile,
    following_count: explicitCount !== null ? explicitCount : following.length,
    following_private: followingPrivate,
    recent_posts_count: recentPosts.length
  };
}
