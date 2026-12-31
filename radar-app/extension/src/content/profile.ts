import { safeSendMessage } from "../shared/runtime";
import type { FollowingUser, Platform, RecentPost } from "../shared/types";
import {
  followingMap,
  getFollowingTotal,
  ingestFollowingPayload,
  isOwnFollowingListUrl,
  recentPagePosts,
  recordFollowingUser,
  resetFollowingIfOwnerChanged
} from "./payloads";
import { extractJsonObjectAfter, parseCompactCount, platform, sleep } from "./platform";

export interface DetectedProfile {
  platform: Platform;
  handle: string;
  display_name: string;
  bio: string;
  secUid?: string;
  followingCount?: number | null;
}

export function detectProfile(): DetectedProfile {
  if (platform === "tiktok") {
    let handle = "";
    let display_name = "";
    let bio = "";
    let secUid = "";
    let followingCount: number | null = null;
    let detailUser: Record<string, unknown> | null = null;
    let detailStats: Record<string, unknown> | null = null;

    const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
    if (rehyd?.textContent) {
      try {
        const data = JSON.parse(rehyd.textContent) as {
          __DEFAULT_SCOPE__?: Record<string, Record<string, unknown>>;
        };
        const scope = data?.__DEFAULT_SCOPE__ || {};
        const appUser = (scope["webapp.app-context"]?.user || null) as Record<string, unknown> | null;
        const userInfo = (scope["webapp.user-detail"]?.userInfo || null) as Record<string, unknown> | null;
        detailUser = (userInfo?.user || null) as Record<string, unknown> | null;
        detailStats = (userInfo?.stats || userInfo?.statsV2 || null) as Record<string, unknown> | null;
        if (appUser) {
          if (appUser.uniqueId) handle = String(appUser.uniqueId);
          if (appUser.nickName || appUser.nickname) {
            display_name = String(appUser.nickName || appUser.nickname);
          }
          if (appUser.signature) bio = String(appUser.signature);
          if (appUser.secUid) secUid = String(appUser.secUid);
          const appFollowing = Number(appUser.followingCount);
          if (Number.isInteger(appFollowing) && appFollowing >= 0) {
            followingCount = appFollowing;
          }
        }
      } catch {
        // ignore parse failure
      }
    }

    if (!handle) {
      const navSelectors = [
        'a[data-e2e="nav-profile"]',
        '[data-e2e="nav-profile"] a',
        'a[data-e2e="profile-icon"]',
        '[data-e2e="profile-icon"] a'
      ];
      for (const sel of navSelectors) {
        const navLink = document.querySelector(sel);
        if (!navLink) continue;
        const href = navLink.getAttribute("href") || "";
        const m = href.match(/\/@([^/?#]+)/);
        if (m) {
          handle = m[1];
          break;
        }
      }
    }

    handle = handle.replace(/^@/, "");

    if (
      handle &&
      detailUser?.uniqueId &&
      String(detailUser.uniqueId).replace(/^@/, "").toLowerCase() === handle.toLowerCase()
    ) {
      if (!display_name && (detailUser.nickName || detailUser.nickname)) {
        display_name = String(detailUser.nickName || detailUser.nickname);
      }
      if (!bio && detailUser.signature) bio = String(detailUser.signature);
      if (!secUid && detailUser.secUid) secUid = String(detailUser.secUid);
      if (followingCount === null && detailStats) {
        const rawCount = detailStats.followingCount;
        const parsedCount = Number(rawCount);
        if (
          rawCount !== undefined &&
          rawCount !== null &&
          Number.isFinite(parsedCount) &&
          parsedCount >= 0
        ) {
          followingCount = Math.round(parsedCount);
        }
      }
    }

    if (handle) {
      const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
      if (pathMatch && pathMatch[1].toLowerCase() === handle.toLowerCase()) {
        if (!display_name) {
          const subEl = document.querySelector<HTMLElement>('[data-e2e="user-subtitle"]');
          if (subEl) display_name = (subEl.innerText || "").trim();
        }
        if (!bio) {
          const bioEl = document.querySelector<HTMLElement>('[data-e2e="user-bio"]');
          if (bioEl) bio = (bioEl.innerText || "").trim();
        }
        if (followingCount === null) {
          const countEl = document.querySelector<HTMLElement>('[data-e2e="following-count"]');
          if (countEl) {
            const parsed = parseCompactCount(countEl.innerText);
            if (parsed !== null) followingCount = parsed;
          }
        }
      }
    }

    return { platform: "tiktok", handle, display_name, bio, secUid, followingCount };
  }

  if (platform === "facebook") {
    let handle = "";
    let display_name = "";
    const bio = "";

    const scripts = Array.from(document.scripts || []);
    for (const s of scripts) {
      const text = s?.textContent || "";
      if (!text.includes("CurrentUserInitialData")) continue;
      const obj = extractJsonObjectAfter(text, '"CurrentUserInitialData"');
      if (!obj || typeof obj !== "object") continue;
      const uid = String(obj.USER_ID || obj.ACCOUNT_ID || "");
      if (/^[1-9]\d+$/.test(uid)) {
        handle = uid;
        display_name = String(obj.NAME || obj.SHORT_NAME || "").trim();
        break;
      }
    }

    if (!handle) {
      const cookie = document.cookie || "";
      const iMatch = cookie.match(/(?:^|;\s*)i_user=([1-9]\d+)/);
      const cMatch = cookie.match(/(?:^|;\s*)c_user=([1-9]\d+)/);
      if (iMatch) handle = iMatch[1];
      else if (cMatch) handle = cMatch[1];
    }

    if (handle && !display_name) {
      const selfLink = document.querySelector<HTMLElement>(`a[href*="profile.php?id=${handle}"]`);
      if (selfLink) {
        const text = (selfLink.innerText || "").trim();
        if (text) display_name = text;
      }
    }

    return { platform: "facebook", handle, display_name, bio };
  }

  return { platform: "", handle: "", display_name: "", bio: "" };
}

export async function detectFollowing(
  prof: Partial<DetectedProfile> = {}
): Promise<{ following: FollowingUser[]; following_count: number }> {
  if (platform !== "tiktok") return { following: [], following_count: 0 };
  const selfKey = String(prof.handle || "").trim().replace(/^@/, "").toLowerCase();
  resetFollowingIfOwnerChanged(prof.secUid || selfKey);

  if (followingMap.size === 0 && prof.secUid) {
    try {
      const url = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(prof.secUid)}`;
      const res = await fetch(url, { credentials: "include" });
      if (res.ok && isOwnFollowingListUrl(url, prof.secUid)) {
        const text = await res.text();
        ingestFollowingPayload(text, prof.handle || "");
      }
    } catch {
      // ignore network error
    }
  }

  if (followingMap.size === 0) {
    const nodes = document.querySelectorAll('[data-e2e="following-item"]');
    for (const node of Array.from(nodes)) {
      const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
      const href = link?.getAttribute("href") || "";
      const m = href.match(/\/@([^/?#]+)/);
      if (!m) continue;
      if (selfKey && m[1].toLowerCase() === selfKey) continue;
      const nameEl = node.querySelector<HTMLElement>('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
      recordFollowingUser({
        handle: m[1],
        name: nameEl ? (nameEl.innerText || "").trim() : ""
      });
    }
  }

  const following = Array.from(followingMap.values()).slice(0, 40);
  const fTotal = getFollowingTotal();
  const following_count =
    typeof prof.followingCount === "number" && prof.followingCount >= 0
      ? prof.followingCount
      : typeof fTotal === "number" && fTotal >= 0
        ? fTotal
        : following.length;
  return { following, following_count };
}

export async function scanPageProfile() {
  const reportProgress = (pct: number, message: string) => {
    void safeSendMessage({ type: "PROFILE_SCAN_PROGRESS", pct, message });
  };

  if (platform === "tiktok") {
    reportProgress(25, "Waiting for TikTok profile to render…");
    for (let i = 0; i < 16; i++) {
      if (
        document.querySelector(
          '[data-e2e="following-count"], [data-e2e="user-post-item"], [data-e2e="user-bio"]'
        )
      ) {
        break;
      }
      await sleep(250);
    }

    let handle = "";
    let display_name = "";
    let bio = "";
    let secUid = "";
    let followingCount: number | null = null;

    const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
    if (pathMatch) handle = pathMatch[1];

    const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
    if (rehyd?.textContent) {
      try {
        const data = JSON.parse(rehyd.textContent) as {
          __DEFAULT_SCOPE__?: Record<string, Record<string, unknown>>;
        };
        const scope = data?.__DEFAULT_SCOPE__ || {};
        const userInfo = (scope["webapp.user-detail"]?.userInfo || null) as Record<string, unknown> | null;
        const detailUser = (userInfo?.user || null) as Record<string, unknown> | null;
        const detailStats = (userInfo?.stats || userInfo?.statsV2 || null) as Record<string, unknown> | null;
        if (detailUser) {
          if (!handle && detailUser.uniqueId) handle = String(detailUser.uniqueId);
          if (detailUser.nickname || detailUser.nickName) {
            display_name = String(detailUser.nickname || detailUser.nickName);
          }
          if (detailUser.signature) bio = String(detailUser.signature);
          if (detailUser.secUid) secUid = String(detailUser.secUid);
        }
        if (
          detailStats &&
          detailStats.followingCount !== undefined &&
          detailStats.followingCount !== null
        ) {
          const parsed = Number(detailStats.followingCount);
          if (Number.isFinite(parsed) && parsed >= 0) followingCount = Math.round(parsed);
        }
      } catch {
        // ignore parse failure
      }
    }

    if (!display_name) {
      const subEl = document.querySelector<HTMLElement>('[data-e2e="user-subtitle"], [data-e2e="user-title"]');
      if (subEl) display_name = (subEl.innerText || "").trim();
    }
    if (!bio) {
      const bioEl = document.querySelector<HTMLElement>('[data-e2e="user-bio"]');
      if (bioEl) bio = (bioEl.innerText || "").trim();
    }
    if (followingCount === null) {
      const countEl = document.querySelector<HTMLElement>('[data-e2e="following-count"]');
      if (countEl) {
        const parsed = parseCompactCount(countEl.innerText);
        if (parsed !== null) followingCount = parsed;
      }
    }

    handle = handle.replace(/^@/, "");
    const selfKey = handle.toLowerCase();
    reportProgress(35, `Reading @${handle || "profile"} bio & recent posts…`);

    const recent_posts: RecentPost[] = [];
    const seenPosts = new Set<string>();
    const pushPost = (p: Partial<RecentPost>) => {
      if (!p || (!p.caption && (!p.hashtags || !p.hashtags.length))) return;
      const caption = String(p.caption || "").trim().replace(/\s+/g, " ").slice(0, 240);
      const key = caption.slice(0, 60).toLowerCase();
      if (key && seenPosts.has(key)) return;
      if (key) seenPosts.add(key);
      const hashtags = Array.isArray(p.hashtags) ? p.hashtags.slice(0, 12) : [];
      if (!hashtags.length) {
        const mTags = caption.match(/#[\p{L}\p{N}_]+/gu) || [];
        for (const t of mTags) {
          const clean = t.slice(1).toLowerCase();
          if (clean && !hashtags.includes(clean)) hashtags.push(clean);
        }
      }
      recent_posts.push({
        caption,
        hashtags,
        audio_title: String(p.audio_title || "").trim().slice(0, 100)
      });
    };

    for (const p of recentPagePosts) {
      if (recent_posts.length >= 20) break;
      if (!selfKey || !p.author || p.author === selfKey) pushPost(p);
    }
    const postNodes = document.querySelectorAll('[data-e2e="user-post-item"]');
    for (const node of Array.from(postNodes)) {
      if (recent_posts.length >= 20) break;
      const descEl = node.querySelector<HTMLElement>('[data-e2e="user-post-item-desc"]');
      const imgEl = node.querySelector("img[alt]");
      const linkEl = node.querySelector("a[title]");
      const caption =
        (descEl && (descEl.innerText || "").trim()) ||
        (imgEl && (imgEl.getAttribute("alt") || "").trim()) ||
        (linkEl && (linkEl.getAttribute("title") || "").trim()) ||
        "";
      if (caption) pushPost({ caption, hashtags: [], audio_title: "" });
    }

    reportProgress(45, `Found ${recent_posts.length} posts; opening Following list…`);

    const localMap = new Map<string, FollowingUser>();
    let apiTotal: number | null = null;
    let privateFollowing = false;
    const addUser = (u: Record<string, unknown> | null | undefined) => {
      if (!u || typeof u !== "object") return;
      const h = String(u.uniqueId || u.handle || "").trim().replace(/^@/, "");
      const k = h.toLowerCase();
      if (!k || k === selfKey || localMap.has(k)) return;
      localMap.set(k, {
        handle: h,
        name: String(u.nickname || u.nickName || u.name || "").trim().slice(0, 80),
        signature: String(u.signature || u.bio || "").trim().replace(/\s+/g, " ").slice(0, 120)
      });
    };

    const onHookMsg = (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
      if (event.data.platform !== "tiktok") return;
      const url = event.data.url;
      if (typeof url !== "string" || !url.includes("/api/user/list")) return;
      try {
        const parsed = new URL(url, location.origin);
        if (parsed.searchParams.get("scene") !== "21") return;
        const reqSecUid = parsed.searchParams.get("secUid") || "";
        if (reqSecUid && secUid && reqSecUid !== secUid) return;
      } catch {
        return;
      }
      try {
        const payload = JSON.parse(event.data.body) as Record<string, unknown>;
        if (!payload || typeof payload !== "object") return;
        const code = payload.statusCode !== undefined ? payload.statusCode : payload.status_code;
        const msg = String(payload.statusMsg || payload.status_msg || "").toLowerCase();
        if ((code !== undefined && code !== 0) || msg.includes("private")) {
          privateFollowing = true;
          return;
        }
        const list = payload.userList;
        if (Array.isArray(list)) {
          for (const item of list as Array<Record<string, unknown>>) {
            addUser((item?.user || item) as Record<string, unknown>);
          }
        }
        const t = Number(payload.total);
        if (
          Number.isFinite(t) &&
          t >= 0 &&
          (t > 0 || (Array.isArray(list) && list.length === 0 && payload.hasMore === false))
        ) {
          apiTotal = Math.round(t);
        }
      } catch {
        // ignore parse error
      }
    };

    const scrapeDialog = () => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"], [data-e2e="follow-info-popup"]');
      if (dialog) {
        const dText = (dialog.innerText || "").toLowerCase();
        if (dText.includes("private") || dText.includes("riêng tư")) {
          if (!dialog.querySelector('a[href^="/@"]')) privateFollowing = true;
        }
      }
      const nodes = document.querySelectorAll(
        '[role="dialog"] a[href^="/@"], [data-e2e="follow-info-popup"] a[href^="/@"], [data-e2e="user-list-item"], [data-e2e="following-item"]'
      );
      for (const node of Array.from(nodes)) {
        const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
        const href = link?.getAttribute("href") || "";
        const m = href.match(/\/@([^/?#]+)/);
        if (!m) continue;
        const container =
          node.closest('[data-e2e="user-list-item"], [data-e2e="following-item"], li, [role="listitem"]') ||
          node.parentElement ||
          node;
        const nameEl = container.querySelector<HTMLElement>('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
        addUser({ handle: m[1], name: nameEl ? (nameEl.innerText || "").trim() : "" });
      }
      return dialog;
    };

    const findDialogScroller = (dialog: HTMLElement | null) => {
      if (!dialog) return null;
      const cands = Array.from(dialog.querySelectorAll<HTMLElement>("div, ul")).filter((el) => {
        try {
          const st = getComputedStyle(el);
          return (
            (st.overflowY === "auto" || st.overflowY === "scroll") &&
            el.scrollHeight > el.clientHeight + 20
          );
        } catch {
          return false;
        }
      });
      cands.sort((a, b) => b.scrollHeight - a.scrollHeight);
      return cands[0] || dialog;
    };

    window.addEventListener("message", onHookMsg);
    let openedDialog: HTMLElement | null = null;
    try {
      const trigger =
        document.querySelector<HTMLElement>('[data-e2e="following-count"]') ||
        document.querySelector<HTMLElement>('[data-e2e="following"]');
      if (trigger) {
        try {
          trigger.click();
        } catch {
          // ignore
        }
        await sleep(800);
        openedDialog = document.querySelector<HTMLElement>('[role="dialog"], [data-e2e="follow-info-popup"]');
        if (!openedDialog && localMap.size === 0 && !privateFollowing) {
          const parentBtn =
            (typeof trigger.closest === "function" &&
              trigger.closest<HTMLElement>('button, [role="button"], a')) ||
            trigger.parentElement;
          if (parentBtn && parentBtn !== trigger && typeof parentBtn.click === "function") {
            try {
              parentBtn.click();
            } catch {
              // ignore
            }
          }
        }
      }

      reportProgress(55, "Loading Following list…");
      for (let i = 0; i < 15; i++) {
        openedDialog = scrapeDialog();
        if (localMap.size > 0 || privateFollowing) break;
        await sleep(300);
      }

      if (openedDialog && !privateFollowing) {
        for (let i = 0; i < 3; i++) {
          const scroller = findDialogScroller(openedDialog);
          if (!scroller) break;
          try {
            scroller.scrollTop = scroller.scrollHeight;
          } catch {
            // ignore
          }
          reportProgress(62 + i * 6, `Scrolling Following list (${i + 1}/3, ${localMap.size} found)…`);
          await sleep(700);
          scrapeDialog();
        }
      }
      scrapeDialog();
    } finally {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("message", onHookMsg);
      }
      const closeBtn = document.querySelector<HTMLElement>(
        '[role="dialog"] [data-e2e="modal-close-inner-button"], [role="dialog"] button[aria-label*="Close" i]'
      );
      if (closeBtn && typeof closeBtn.click === "function") {
        try {
          closeBtn.click();
        } catch {
          // ignore
        }
      } else if (openedDialog && typeof document.dispatchEvent === "function") {
        try {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true })
          );
        } catch {
          // ignore
        }
      }
    }

    if (localMap.size === 0 && secUid && !privateFollowing) {
      try {
        const apiUrl = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(secUid)}`;
        const res = await fetch(apiUrl, { credentials: "include" });
        if (res.ok) {
          const payload = JSON.parse(await res.text()) as Record<string, unknown>;
          const list = (payload?.userList || []) as Array<Record<string, unknown>>;
          if (Array.isArray(list)) {
            for (const item of list) addUser((item?.user || item) as Record<string, unknown>);
          }
          const t = Number(payload?.total);
          if (Number.isFinite(t) && t > 0) apiTotal = Math.round(t);
        }
      } catch {
        // ignore fallback error
      }
    }

    const following = Array.from(localMap.values()).slice(0, 40);
    reportProgress(
      82,
      privateFollowing
        ? `Following is private; collected ${recent_posts.length} posts`
        : `Collected ${following.length} following & ${recent_posts.length} posts`
    );
    const finalCount =
      typeof followingCount === "number" && followingCount >= 0
        ? followingCount
        : typeof apiTotal === "number" && apiTotal >= 0
          ? apiTotal
          : following.length;
    return {
      platform: "tiktok",
      handle,
      display_name,
      bio,
      following,
      following_count: finalCount,
      following_private: privateFollowing,
      recent_posts
    };
  }

  if (platform === "facebook") {
    reportProgress(35, "Reading Facebook profile…");
    const href = location.href || "";
    let handle = "";
    const idMatch = href.match(/profile\.php\?id=(\d+)/);
    if (idMatch) {
      handle = idMatch[1];
    } else {
      const slugMatch = href.match(/facebook\.com\/([A-Za-z0-9._-]{3,})\/?(?:\?|\/|$)/);
      if (
        slugMatch &&
        !["reel", "reels", "watch", "groups", "marketplace", "friends", "notifications", "messages", "home", "gaming", "bookmarks", "events"].includes(
          slugMatch[1].toLowerCase()
        )
      ) {
        handle = slugMatch[1];
      }
    }
    const h1 = document.querySelector<HTMLElement>("h1");
    const display_name = h1 ? (h1.innerText || "").trim() : "";
    reportProgress(70, "Scanning visible profile links…");
    const localMap = new Map<string, FollowingUser>();
    const selfKey = handle.toLowerCase();
    const links = document.querySelectorAll<HTMLElement>('div[role="main"] a[href*="facebook.com/"]');
    for (const a of Array.from(links)) {
      const lhref = a.getAttribute("href") || "";
      const m = lhref.match(/facebook\.com\/([A-Za-z0-9._-]{3,})\/?(?:\?|$)/);
      if (!m) continue;
      const h = m[1];
      const k = h.toLowerCase();
      if (
        k === selfKey ||
        ["reel", "reels", "watch", "groups", "photo", "videos", "posts", "about", "friends", "following"].includes(k)
      ) {
        continue;
      }
      const name = (a.innerText || "").trim();
      if (!name || name.length > 60) continue;
      if (!localMap.has(k)) localMap.set(k, { handle: h, name, signature: "" });
      if (localMap.size >= 40) break;
    }
    const following = Array.from(localMap.values());
    reportProgress(82, `Collected ${following.length} links from Facebook profile`);
    return {
      platform: "facebook",
      handle,
      display_name,
      bio: "",
      following,
      following_count: following.length
    };
  }

  return { platform: "", handle: "", display_name: "", bio: "", following: [], following_count: 0 };
}
