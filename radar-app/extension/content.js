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

  function ingestFollowingPayload(rawBody) {
    if (!rawBody || typeof rawBody !== "string") return;
    try {
      const data = JSON.parse(rawBody);
      const list = (data && data.userList) || [];
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item && item.user) recordFollowingUser(item.user);
        else recordFollowingUser(item);
      }
    } catch (_) {}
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

  function detectProfile() {
    if (platform === "tiktok") {
      let handle = "";
      let display_name = "";
      let bio = "";
      let secUid = "";

      const navLink = document.querySelector(
        'a[data-e2e="nav-profile"], [data-e2e="nav-profile"] a, a[data-e2e="profile-icon"], a[aria-label*="Profile" i], a[aria-label*="Hồ sơ" i]'
      );
      if (navLink) {
        const href = navLink.getAttribute("href") || "";
        const m = href.match(/\/@([^/?#]+)/);
        if (m) handle = m[1];
      }

      if (!handle) {
        const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
        if (pathMatch) {
          handle = pathMatch[1];
          const subEl = document.querySelector('[data-e2e="user-subtitle"]');
          const bioEl = document.querySelector('[data-e2e="user-bio"]');
          if (subEl) display_name = (subEl.innerText || "").trim();
          if (bioEl) bio = (bioEl.innerText || "").trim();
        }
      }

      const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      if (rehyd && rehyd.textContent) {
        try {
          const data = JSON.parse(rehyd.textContent);
          const scope = (data && data.__DEFAULT_SCOPE__) || {};
          const appUser =
            (scope["webapp.app-context"] && scope["webapp.app-context"].user) || null;
          const detailUser =
            (scope["webapp.user-detail"] &&
              scope["webapp.user-detail"].userInfo &&
              scope["webapp.user-detail"].userInfo.user) ||
            null;
          for (const user of [appUser, detailUser]) {
            if (!user) continue;
            if (!handle && user.uniqueId) handle = String(user.uniqueId);
            if (!display_name && (user.nickName || user.nickname)) {
              display_name = String(user.nickName || user.nickname);
            }
            if (!bio && user.signature) bio = String(user.signature);
            if (!secUid && user.secUid) secUid = String(user.secUid);
          }
        } catch (_) {}
      }

      return { platform: "tiktok", handle: handle.replace(/^@/, ""), display_name, bio, secUid };
    }

    if (platform === "facebook") {
      let handle = "";
      let display_name = "";
      let bio = "";

      const candidates = Array.from(
        document.querySelectorAll(
          'a[aria-label*="Profile" i], a[aria-label*="Trang cá nhân" i], div[role="navigation"] a[href]'
        )
      );
      for (const a of candidates) {
        const href = a.getAttribute("href") || "";
        const aria = (a.getAttribute("aria-label") || "").trim();
        const idMatch = href.match(/profile\.php\?id=(\d+)/);
        if (idMatch) {
          handle = idMatch[1];
          display_name = aria || (a.innerText || "").trim();
          break;
        }
        const slugMatch = href.match(/facebook\.com\/([A-Za-z0-9._-]{3,})\/?(?:\?|$)/);
        if (
          slugMatch &&
          !["reel", "reels", "watch", "groups", "marketplace", "friends", "notifications", "messages", "home", "gaming", "bookmarks", "events"].includes(
            slugMatch[1].toLowerCase()
          )
        ) {
          handle = slugMatch[1];
          display_name = aria || (a.innerText || "").trim();
          break;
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

  async function detectFollowing(secUid = "") {
    if (platform !== "tiktok") return [];

    // 1. Scrape DOM following items (sidebar, following tab, or modal)
    const nodes = document.querySelectorAll(
      '[data-e2e="following-item"], [data-e2e="user-list-item"], [data-e2e*="following" i] a[href^="/@"], [class*="Following"] a[href^="/@"]'
    );
    for (const node of nodes) {
      const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
      const href = (link && link.getAttribute("href")) || "";
      const m = href.match(/\/@([^/?#]+)/);
      if (!m) continue;
      const nameEl = node.querySelector('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
      recordFollowingUser({
        handle: m[1],
        name: nameEl ? (nameEl.innerText || "").trim() : ""
      });
    }

    // 2. If still empty and we have secUid, fetch TikTok following list with session cookies
    if (followingMap.size === 0 && secUid) {
      try {
        const apiUrl = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(secUid)}`;
        const res = await fetch(apiUrl, { credentials: "include" });
        if (res.ok) {
          const text = await res.text();
          ingestFollowingPayload(text);
        }
      } catch (_) {}
    }

    return Array.from(followingMap.values()).slice(0, 40);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
    if (
      event.data.platform === "tiktok" &&
      typeof event.data.url === "string" &&
      event.data.url.includes("/api/user/list")
    ) {
      ingestFollowingPayload(event.data.body);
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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "DETECT_PROFILE") {
      const prof = detectProfile();
      detectFollowing(prof.secUid || "")
        .then((following) => {
          sendResponse({
            ok: true,
            profile: {
              platform: prof.platform,
              handle: prof.handle,
              display_name: prof.display_name,
              bio: prof.bio,
              following
            }
          });
        })
        .catch(() => {
          sendResponse({
            ok: true,
            profile: {
              platform: prof.platform,
              handle: prof.handle,
              display_name: prof.display_name,
              bio: prof.bio,
              following: Array.from(followingMap.values()).slice(0, 40)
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
