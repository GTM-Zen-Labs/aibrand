(() => {
  const CHECKPOINT_URL_MARKERS = [
    "/checkpoint",
    "/login",
    "two_step_verification",
    "/challenge/",
    "/verify"
  ];
  const CHECKPOINT_TEXT_MARKERS = [
    "verify you are human",
    "drag the slider",
    "security check",
    "confirm your identity",
    "captcha",
    "xác minh danh tính",
    "kéo thanh trượt",
    "kiểm tra bảo mật"
  ];

  const host = location.hostname || "";
  const platform = host.includes("facebook.com")
    ? "facebook"
    : host.includes("tiktok.com")
      ? "tiktok"
      : "";

  let scrolling = false;
  let autoEngage = true;
  let scrollTimer = null;
  let stepBusy = false;
  const assessedKeys = new Set();
  const followingMap = new Map();
  let followingOwner = "";
  let followingTotal = null;

  function resetFollowingIfOwnerChanged(ownerKey) {
    const key = String(ownerKey || "").trim();
    if (key && followingOwner && key !== followingOwner) {
      followingMap.clear();
      followingTotal = null;
    }
    if (key) followingOwner = key;
  }

  function isOwnFollowingListUrl(url, mySecUid) {
    if (!url || typeof url !== "string" || !url.includes("/api/user/list")) return false;
    try {
      const parsed = new URL(url, location.origin);
      if (parsed.searchParams.get("scene") !== "21") return false;
      const reqSecUid = parsed.searchParams.get("secUid") || "";
      if (reqSecUid) {
        return Boolean(mySecUid) && reqSecUid === mySecUid;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function parseCompactCount(raw) {
    const text = String(raw || "").trim().replace(/,/g, "");
    const m = text.match(/^(\d+(?:\.\d+)?)([KMB])?$/i);
    if (!m) return null;
    const base = Number(m[1]);
    if (!Number.isFinite(base)) return null;
    const suffix = (m[2] || "").toUpperCase();
    const mult = suffix === "K" ? 1e3 : suffix === "M" ? 1e6 : suffix === "B" ? 1e9 : 1;
    return Math.round(base * mult);
  }

  function recordFollowingUser(user) {
    if (!user || typeof user !== "object") return;
    const handle = String(user.uniqueId || user.handle || "").trim().replace(/^@/, "");
    if (!handle) return;
    const key = handle.toLowerCase();
    const existing = followingMap.get(key) || { handle, name: "", signature: "" };
    const name = String(user.nickname || user.nickName || user.name || existing.name || "").trim().slice(0, 80);
    const signature = String(user.signature || user.bio || existing.signature || "").trim().replace(/\s+/g, " ").slice(0, 120);
    followingMap.set(key, { handle, name, signature });
  }

  function ingestFollowingPayload(rawBody, selfHandle = "") {
    if (!rawBody || typeof rawBody !== "string") return false;
    try {
      const data = JSON.parse(rawBody);
      if (!data || typeof data !== "object") return false;
      if (data.statusCode !== undefined && data.statusCode !== 0) return false;
      if (data.status_code !== undefined && data.status_code !== 0) return false;
      const list = data.userList;
      if (!Array.isArray(list)) return false;
      const selfKey = String(selfHandle || "").trim().replace(/^@/, "").toLowerCase();
      for (const item of list) {
        const u = item && item.user ? item.user : item;
        const h = String((u && (u.uniqueId || u.handle)) || "").trim().replace(/^@/, "").toLowerCase();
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
    } catch (_) {
      return false;
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
  }

  function isCheckpoint() {
    const href = (location.href || "").toLowerCase();
    if (CHECKPOINT_URL_MARKERS.some((m) => href.includes(m))) return true;
    const text = ((document.body && document.body.innerText) || "").slice(0, 4000).toLowerCase();
    return CHECKPOINT_TEXT_MARKERS.some((m) => text.includes(m));
  }

  function extractJsonObjectAfter(text, marker) {
    const idx = text.indexOf(marker);
    if (idx === -1) return null;
    const start = text.indexOf("{", idx + marker.length);
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch (_) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function detectProfile() {
    if (platform === "tiktok") {
      let handle = "";
      let display_name = "";
      let bio = "";
      let secUid = "";
      let followingCount = null;
      let detailUser = null;
      let detailStats = null;

      const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      if (rehyd && rehyd.textContent) {
        try {
          const data = JSON.parse(rehyd.textContent);
          const scope = (data && data.__DEFAULT_SCOPE__) || {};
          const appUser =
            (scope["webapp.app-context"] && scope["webapp.app-context"].user) || null;
          const userInfo =
            (scope["webapp.user-detail"] && scope["webapp.user-detail"].userInfo) || null;
          detailUser = (userInfo && userInfo.user) || null;
          detailStats = (userInfo && (userInfo.stats || userInfo.statsV2)) || null;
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
        } catch (_) {}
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
        detailUser &&
        detailUser.uniqueId &&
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
          if (rawCount !== undefined && rawCount !== null && Number.isFinite(parsedCount) && parsedCount >= 0) {
            followingCount = Math.round(parsedCount);
          }
        }
      }

      if (handle) {
        const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
        if (pathMatch && pathMatch[1].toLowerCase() === handle.toLowerCase()) {
          if (!display_name) {
            const subEl = document.querySelector('[data-e2e="user-subtitle"]');
            if (subEl) display_name = (subEl.innerText || "").trim();
          }
          if (!bio) {
            const bioEl = document.querySelector('[data-e2e="user-bio"]');
            if (bioEl) bio = (bioEl.innerText || "").trim();
          }
          if (followingCount === null) {
            const countEl = document.querySelector('[data-e2e="following-count"]');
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
        const text = (s && s.textContent) || "";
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
        const selfLink = document.querySelector(`a[href*="profile.php?id=${handle}"]`);
        if (selfLink) {
          const text = (selfLink.innerText || "").trim();
          if (text) display_name = text;
        }
      }

      return { platform: "facebook", handle, display_name, bio };
    }

    return { platform: "", handle: "", display_name: "", bio: "" };
  }

  function extractVisiblePost() {
    if (platform === "tiktok") {
      const capEl =
        Array.from(document.querySelectorAll('[data-e2e="video-desc"], [data-e2e="browse-video-desc"]')).find(isVisible) ||
        null;
      const authorEl =
        Array.from(document.querySelectorAll('[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"]')).find(isVisible) ||
        null;
      const musicEl =
        Array.from(document.querySelectorAll('[data-e2e="video-music"], [data-e2e="browse-music"]')).find(isVisible) ||
        null;
      const caption = capEl ? (capEl.innerText || "").trim() : "";
      const author_handle = authorEl ? (authorEl.innerText || "").trim().replace(/^@/, "") : "";
      const audio_title = musicEl ? (musicEl.innerText || "").trim() : "";

      let url = location.href;
      const videoLink = Array.from(document.querySelectorAll('a[href*="/video/"]')).find(isVisible);
      if (videoLink && videoLink.href) {
        url = videoLink.href.split("?")[0];
      }
      return {
        url,
        caption,
        author_handle,
        author_name: author_handle,
        audio_title
      };
    }

    if (platform === "facebook") {
      const url = location.href.split("?")[0];
      const authorLink = Array.from(document.querySelectorAll('a[role="link"]')).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        const t = (el.innerText || "").trim();
        return t.length >= 2 && t.length <= 60 && r.left < window.innerWidth * 0.7;
      });
      const captionEl = Array.from(document.querySelectorAll('span[dir="auto"], div[dir="auto"]')).find((el) => {
        if (!isVisible(el)) return false;
        const t = (el.innerText || "").trim();
        return t.length >= 18 && t.length <= 400;
      });
      return {
        url,
        caption: captionEl ? (captionEl.innerText || "").trim() : "",
        author_handle: authorLink ? (authorLink.innerText || "").trim() : "",
        author_name: authorLink ? (authorLink.innerText || "").trim() : "",
        audio_title: ""
      };
    }

    return { url: location.href, caption: "", author_handle: "", author_name: "", audio_title: "" };
  }

  function findLikeButton() {
    const all = Array.from(document.querySelectorAll('[role="button"], button')).filter(isVisible);
    const unlikePrefixes = ["remove like", "unlike", "bỏ thích"];
    const likePrefixes = ["like", "thích"];

    for (const el of all) {
      const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
      const pressed = String(el.getAttribute("aria-pressed") || "").toLowerCase();
      const e2e = (el.getAttribute("data-e2e") || "").trim();
      const hasLikeIcon =
        e2e === "like-icon" ||
        e2e === "browse-like-icon" ||
        Boolean(el.querySelector('[data-e2e="like-icon"], [data-e2e="browse-like-icon"]'));

      if (pressed === "true" || unlikePrefixes.some((p) => aria.startsWith(p))) continue;
      if (hasLikeIcon || likePrefixes.some((p) => aria.startsWith(p))) {
        return el;
      }
    }
    return null;
  }

  function findFollowButton() {
    const all = Array.from(document.querySelectorAll('[role="button"], button')).filter(isVisible);
    const followLabels = new Set(["follow", "theo dõi"]);

    for (const el of all) {
      const e2e = (el.getAttribute("data-e2e") || "").trim();
      const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
      const text = (el.innerText || "").trim().toLowerCase();
      if (e2e === "follow-button" && (followLabels.has(text) || followLabels.has(aria) || text === "")) {
        return el;
      }
      if (followLabels.has(aria) || followLabels.has(text)) {
        return el;
      }
    }
    return null;
  }

  function findScrollableContainer() {
    const candidates = Array.from(document.querySelectorAll("div, main, section")).filter((el) => {
      const st = getComputedStyle(el);
      return (
        (st.overflowY === "auto" || st.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight + 200 &&
        el.clientHeight > 300
      );
    });
    candidates.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
    return candidates[0] || null;
  }

  function advanceFeed() {
    if (platform === "tiktok") {
      const nextBtn = Array.from(
        document.querySelectorAll(
          'button[data-e2e="arrow-right"], button[aria-label*="next" i], button[aria-label*="Tiếp" i]'
        )
      ).find(isVisible);
      if (nextBtn) {
        nextBtn.click();
        return;
      }
      const scroller = findScrollableContainer();
      if (scroller) {
        scroller.scrollBy({ top: Math.round(window.innerHeight * 0.92), behavior: "smooth" });
      }
      window.scrollBy({ top: 820 + Math.floor(Math.random() * 320), behavior: "smooth" });
      (document.activeElement || document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true })
      );
      return;
    }

    if (platform === "facebook") {
      const nextBtn = Array.from(
        document.querySelectorAll(
          '[aria-label="Next card"], [aria-label="Thẻ tiếp theo"], [aria-label*="Next" i]'
        )
      ).find(isVisible);
      if (nextBtn) {
        nextBtn.click();
        return;
      }
      window.scrollBy({ top: 820 + Math.floor(Math.random() * 320), behavior: "smooth" });
      (document.activeElement || document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true })
      );
    }
  }

  function stopScroll() {
    scrolling = false;
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
  }

  async function maybeAssessAndEngage() {
    const post = extractVisiblePost();
    const key = `${post.url}|${post.author_handle}|${post.caption.slice(0, 40)}`;
    if (!post.url || (!post.caption && !post.author_handle) || assessedKeys.has(key)) return;
    assessedKeys.add(key);

    // Wait briefly so video renders, then capture a 3s frame via background captureVisibleTab
    await sleep(3000);
    if (!scrolling) return;
    chrome.runtime
      .sendMessage({
        type: "CAPTURE_FRAME",
        url: post.url
      })
      .catch(() => {});

    if (!autoEngage) return;

    let verdict = null;
    try {
      verdict = await chrome.runtime.sendMessage({
        type: "ASSESS_CURRENT_POST",
        post
      });
    } catch (_) {
      return;
    }
    if (!verdict || !scrolling) return;

    let liked = false;
    let followed = false;

    if (verdict.should_like) {
      const likeBtn = findLikeButton();
      if (likeBtn) {
        await sleep(500 + Math.floor(Math.random() * 600));
        if (!scrolling) return;
        likeBtn.click();
        liked = true;
      }
    }

    if (verdict.should_follow) {
      const followBtn = findFollowButton();
      if (followBtn) {
        await sleep(500 + Math.floor(Math.random() * 600));
        if (!scrolling) return;
        followBtn.click();
        followed = true;
      }
    }

    if (liked || followed || typeof verdict.score === "number") {
      chrome.runtime
        .sendMessage({
          type: "RECORD_INTERACTION",
          url: post.url,
          vibe_score: typeof verdict.score === "number" ? verdict.score : null,
          liked,
          followed
        })
        .catch(() => {});
    }
  }

  async function scrollStep() {
    if (!scrolling || stepBusy) return;
    stepBusy = true;
    try {
      if (isCheckpoint()) {
        stopScroll();
        chrome.runtime
          .sendMessage({
            type: "CHECKPOINT_DETECTED",
            url: location.href
          })
          .catch(() => {});
        return;
      }

      await maybeAssessAndEngage();
      if (!scrolling) return;

      advanceFeed();
    } finally {
      stepBusy = false;
    }

    if (scrolling) {
      const delay = 3500 + Math.floor(Math.random() * 3000);
      scrollTimer = setTimeout(scrollStep, delay);
    }
  }

  async function detectFollowing(prof = {}) {
    if (platform !== "tiktok") return { following: [], following_count: 0 };

    const handle = String(prof.handle || "").trim().replace(/^@/, "");
    const secUid = String(prof.secUid || "").trim();
    const selfKey = handle.toLowerCase();
    resetFollowingIfOwnerChanged(secUid || selfKey);

    // 1. API first: fetch TikTok following list for the logged-in secUid
    if (followingMap.size === 0 && secUid) {
      try {
        const apiUrl = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(secUid)}`;
        const res = await fetch(apiUrl, { credentials: "include" });
        if (res.ok) {
          const text = await res.text();
          ingestFollowingPayload(text, handle);
        }
      } catch (_) {}
    }

    // 2. Narrow DOM fallback only if API yielded nothing
    if (followingMap.size === 0) {
      const nodes = document.querySelectorAll('[data-e2e="following-item"]');
      for (const node of nodes) {
        const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
        const href = (link && link.getAttribute("href")) || "";
        const m = href.match(/\/@([^/?#]+)/);
        if (!m) continue;
        if (selfKey && m[1].toLowerCase() === selfKey) continue;
        const nameEl = node.querySelector('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
        recordFollowingUser({
          handle: m[1],
          name: nameEl ? (nameEl.innerText || "").trim() : ""
        });
      }
    }

    const following = Array.from(followingMap.values()).slice(0, 40);
    const following_count =
      typeof prof.followingCount === "number" && prof.followingCount >= 0
        ? prof.followingCount
        : typeof followingTotal === "number" && followingTotal >= 0
          ? followingTotal
          : following.length;
    return { following, following_count };
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
    if (
      event.data.platform === "tiktok" &&
      typeof event.data.url === "string" &&
      event.data.url.includes("/api/user/list")
    ) {
      const prof = detectProfile();
      resetFollowingIfOwnerChanged(prof.secUid || (prof.handle || "").toLowerCase());
      if (isOwnFollowingListUrl(event.data.url, prof.secUid)) {
        ingestFollowingPayload(event.data.body, prof.handle);
      }
    }
    chrome.runtime
      .sendMessage({
        type: "RAW_PAYLOAD",
        platform: event.data.platform,
        url: event.data.url,
        body: event.data.body
      })
      .catch(() => {});
  });

  async function scanPageProfile() {
    if (platform === "tiktok") {
      let handle = "";
      let display_name = "";
      let bio = "";
      let secUid = "";

      const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
      if (pathMatch) handle = pathMatch[1];

      const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      if (rehyd && rehyd.textContent) {
        try {
          const data = JSON.parse(rehyd.textContent);
          const scope = (data && data.__DEFAULT_SCOPE__) || {};
          const detailUser =
            (scope["webapp.user-detail"] &&
              scope["webapp.user-detail"].userInfo &&
              scope["webapp.user-detail"].userInfo.user) ||
            null;
          if (detailUser) {
            if (!handle && detailUser.uniqueId) handle = String(detailUser.uniqueId);
            if (detailUser.nickname || detailUser.nickName) {
              display_name = String(detailUser.nickname || detailUser.nickName);
            }
            if (detailUser.signature) bio = String(detailUser.signature);
            if (detailUser.secUid) secUid = String(detailUser.secUid);
          }
        } catch (_) {}
      }

      if (!display_name) {
        const subEl = document.querySelector('[data-e2e="user-subtitle"], [data-e2e="user-title"]');
        if (subEl) display_name = (subEl.innerText || "").trim();
      }
      if (!bio) {
        const bioEl = document.querySelector('[data-e2e="user-bio"]');
        if (bioEl) bio = (bioEl.innerText || "").trim();
      }

      const selfKey = handle.toLowerCase();
      const localMap = new Map();
      const addUser = (u) => {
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

      // 1. API fetch for this profile's secUid (does not mutate logged-in user's followingMap)
      if (secUid) {
        try {
          const apiUrl = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(secUid)}`;
          const res = await fetch(apiUrl, { credentials: "include" });
          if (res.ok) {
            const payload = JSON.parse(await res.text());
            const list = (payload && payload.userList) || [];
            if (Array.isArray(list)) {
              for (const item of list) addUser(item && item.user ? item.user : item);
            }
          }
        } catch (_) {}
      }

      // 2. DOM fallback: click Following tab/count and scrape modal list
      if (localMap.size === 0) {
        const trigger = document.querySelector('[data-e2e="following-count"], [data-e2e="following"]');
        if (trigger) {
          try {
            trigger.click();
            await sleep(1500);
          } catch (_) {}
        }
        const nodes = document.querySelectorAll('[data-e2e="user-list-item"], [data-e2e="following-item"]');
        for (const node of nodes) {
          const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
          const href = (link && link.getAttribute("href")) || "";
          const m = href.match(/\/@([^/?#]+)/);
          if (!m) continue;
          const nameEl = node.querySelector('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
          addUser({ handle: m[1], name: nameEl ? (nameEl.innerText || "").trim() : "" });
        }
      }

      const following = Array.from(localMap.values()).slice(0, 40);
      return {
        platform: "tiktok",
        handle: handle.replace(/^@/, ""),
        display_name,
        bio,
        following,
        following_count: following.length
      };
    }

    if (platform === "facebook") {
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
      const h1 = document.querySelector("h1");
      const display_name = h1 ? (h1.innerText || "").trim() : "";
      const localMap = new Map();
      const selfKey = handle.toLowerCase();
      const links = document.querySelectorAll('div[role="main"] a[href*="facebook.com/"]');
      for (const a of links) {
        const lhref = a.getAttribute("href") || "";
        const m = lhref.match(/facebook\.com\/([A-Za-z0-9._-]{3,})\/?(?:\?|$)/);
        if (!m) continue;
        const h = m[1];
        const k = h.toLowerCase();
        if (k === selfKey || ["reel", "reels", "watch", "groups", "photo", "videos", "posts", "about", "friends", "following"].includes(k)) continue;
        const name = (a.innerText || "").trim();
        if (!name || name.length > 60) continue;
        if (!localMap.has(k)) localMap.set(k, { handle: h, name, signature: "" });
        if (localMap.size >= 40) break;
      }
      const following = Array.from(localMap.values());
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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "SCAN_PAGE_PROFILE") {
      scanPageProfile()
        .then((profile) => sendResponse({ ok: true, profile }))
        .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
      return true;
    }

    if (msg.type === "DETECT_PROFILE") {
      const prof = detectProfile();
      detectFollowing(prof)
        .then(({ following, following_count }) => {
          sendResponse({
            ok: true,
            profile: {
              platform: prof.platform,
              handle: prof.handle,
              display_name: prof.display_name,
              bio: prof.bio,
              following,
              following_count
            }
          });
        })
        .catch(() => {
          const fallbackCount =
            typeof prof.followingCount === "number" && prof.followingCount >= 0
              ? prof.followingCount
              : typeof followingTotal === "number" && followingTotal >= 0
                ? followingTotal
                : followingMap.size;
          sendResponse({
            ok: true,
            profile: {
              platform: prof.platform,
              handle: prof.handle,
              display_name: prof.display_name,
              bio: prof.bio,
              following: Array.from(followingMap.values()).slice(0, 40),
              following_count: fallbackCount
            }
          });
        });
      return true;
    }

    if (msg.type === "START_SCROLL") {
      autoEngage = msg.autoEngage !== false;
      if (!scrolling) {
        scrolling = true;
        scrollStep();
      }
      sendResponse({ ok: true, scrolling: true, autoEngage });
      return true;
    }

    if (msg.type === "STOP_SCROLL") {
      stopScroll();
      sendResponse({ ok: true, scrolling: false });
      return true;
    }

    if (msg.type === "PING_CONTENT") {
      sendResponse({ ok: true, scrolling, url: location.href, profile: detectProfile() });
      return true;
    }
  });
})();
