import type { FollowingUser } from "../shared/types";

export interface CachedFeedPost {
  url: string;
  video_id: string;
  caption: string;
  author_handle: string;
  author_name: string;
  audio_title: string;
}

export interface CachedRecentPost {
  author: string;
  caption: string;
  hashtags: string[];
  audio_title: string;
  views: number;
}

export const followingMap = new Map<string, FollowingUser>();
export const recentPagePosts: CachedRecentPost[] = [];
export const feedPostsById = new Map<string, CachedFeedPost>();
export const feedPostsByAuthor = new Map<string, CachedFeedPost[]>();

let followingOwner = "";
let followingTotal: number | null = null;

export function getFollowingTotal(): number | null {
  return followingTotal;
}

export function setFollowingTotal(val: number | null): void {
  followingTotal = val;
}

export function recordFeedPostsFromPayload(rawBody: string | undefined): void {
  if (!rawBody || typeof rawBody !== "string") return;
  try {
    const data = JSON.parse(rawBody) as { itemList?: unknown[]; items?: unknown[] };
    const list = data?.itemList || data?.items || [];
    if (!Array.isArray(list)) return;
    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Record<string, unknown>;
      const id = String(item.id || item.aweme_id || "").trim();
      const authorObj = (item.author || {}) as Record<string, unknown>;
      const author_handle = String(authorObj.uniqueId || authorObj.unique_id || "")
        .trim()
        .replace(/^@/, "");
      const author_name = String(authorObj.nickname || authorObj.nickName || author_handle).trim();
      if (!id || !author_handle) continue;
      const caption = String(item.desc || "").trim().replace(/\s+/g, " ");
      const music = (item.music || {}) as Record<string, unknown>;
      const audio_title = String(music.title || "").trim();
      const post: CachedFeedPost = {
        url: `https://www.tiktok.com/@${author_handle}/video/${id}`,
        video_id: id,
        caption,
        author_handle,
        author_name,
        audio_title
      };
      feedPostsById.set(id, post);
      if (feedPostsById.size > 300) {
        const oldest = feedPostsById.keys().next().value;
        if (oldest !== undefined) feedPostsById.delete(oldest);
      }
      const aKey = author_handle.toLowerCase();
      const bucket = feedPostsByAuthor.get(aKey) || [];
      if (!bucket.some((p) => p.video_id === id)) {
        bucket.push(post);
        if (bucket.length > 20) bucket.shift();
        feedPostsByAuthor.set(aKey, bucket);
      }
    }
  } catch {
    // ignore malformed payload
  }
}

export function recordRecentPostsFromPayload(rawBody: string | undefined): void {
  if (!rawBody || typeof rawBody !== "string") return;
  try {
    const data = JSON.parse(rawBody) as { itemList?: unknown[]; items?: unknown[] };
    const list = data?.itemList || data?.items || [];
    if (!Array.isArray(list)) return;
    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Record<string, unknown>;
      const authorObj = (item.author || {}) as Record<string, unknown>;
      const author = String(authorObj.uniqueId || "").trim().replace(/^@/, "").toLowerCase();
      const caption = String(item.desc || "").trim().replace(/\s+/g, " ").slice(0, 240);
      if (!caption && !author) continue;
      const hashtags: string[] = [];
      if (Array.isArray(item.textExtra)) {
        for (const te of item.textExtra as Array<Record<string, unknown>>) {
          if (te?.hashtagName) {
            hashtags.push(String(te.hashtagName).replace(/^#/, "").toLowerCase());
          }
        }
      }
      const mTags = caption.match(/#[\p{L}\p{N}_]+/gu) || [];
      for (const t of mTags) {
        const clean = t.slice(1).toLowerCase();
        if (clean && !hashtags.includes(clean)) hashtags.push(clean);
      }
      const music = (item.music || {}) as Record<string, unknown>;
      const stats = (item.stats || {}) as Record<string, unknown>;
      const audio_title = String(music.title || "").trim().slice(0, 100);
      const views = Number(stats.playCount || 0) || 0;
      const sig = `${author}|${caption.slice(0, 60)}`;
      if (recentPagePosts.some((p) => `${p.author}|${p.caption.slice(0, 60)}` === sig)) continue;
      recentPagePosts.push({ author, caption, hashtags: hashtags.slice(0, 12), audio_title, views });
      if (recentPagePosts.length > 40) recentPagePosts.shift();
    }
  } catch {
    // ignore malformed payload
  }
}

export function resetFollowingIfOwnerChanged(ownerKey: string | undefined): void {
  const key = String(ownerKey || "").trim();
  if (key && followingOwner && key !== followingOwner) {
    followingMap.clear();
    followingTotal = null;
  }
  if (key) followingOwner = key;
}

export function isOwnFollowingListUrl(url: string | undefined, mySecUid?: string): boolean {
  if (!url || typeof url !== "string" || !url.includes("/api/user/list")) return false;
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.searchParams.get("scene") !== "21") return false;
    const reqSecUid = parsed.searchParams.get("secUid") || "";
    if (reqSecUid) {
      return Boolean(mySecUid) && reqSecUid === mySecUid;
    }
    return true;
  } catch {
    return false;
  }
}

export function recordFollowingUser(user: Record<string, unknown> | null | undefined): void {
  if (!user || typeof user !== "object") return;
  const handle = String(user.uniqueId || user.handle || "").trim().replace(/^@/, "");
  if (!handle) return;
  const key = handle.toLowerCase();
  const existing = followingMap.get(key) || { handle, name: "", signature: "" };
  const name = String(user.nickname || user.nickName || user.name || existing.name || "")
    .trim()
    .slice(0, 80);
  const signature = String(user.signature || user.bio || existing.signature || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 120);
  followingMap.set(key, { handle, name, signature });
}

export function ingestFollowingPayload(rawBody: string | undefined, selfHandle = ""): boolean {
  if (!rawBody || typeof rawBody !== "string") return false;
  try {
    const data = JSON.parse(rawBody) as Record<string, unknown>;
    if (!data || typeof data !== "object") return false;
    if (data.statusCode !== undefined && data.statusCode !== 0) return false;
    if (data.status_code !== undefined && data.status_code !== 0) return false;
    const list = data.userList;
    if (!Array.isArray(list)) return false;
    const selfKey = String(selfHandle || "").trim().replace(/^@/, "").toLowerCase();
    for (const item of list as Array<Record<string, unknown>>) {
      const u = (item?.user || item) as Record<string, unknown> | undefined;
      const h = String(u?.uniqueId || u?.handle || "").trim().replace(/^@/, "").toLowerCase();
      if (selfKey && h === selfKey) continue;
      recordFollowingUser(u);
    }
    const total = Number(data.total);
    if (
      Number.isFinite(total) &&
      total >= 0 &&
      (total > 0 || (list.length === 0 && data.hasMore === false))
    ) {
      followingTotal = total;
    }
    return true;
  } catch {
    return false;
  }
}
