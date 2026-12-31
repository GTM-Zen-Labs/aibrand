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
  const recentPagePosts = [];
  const feedPostsById = new Map();
  const feedPostsByAuthor = new Map();

  function recordFeedPostsFromPayload(rawBody) {
    if (!rawBody || typeof rawBody !== "string") return;
    try {
      const data = JSON.parse(rawBody);
      const list = (data && (data.itemList || data.items)) || [];
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const id = String(item.id || item.aweme_id || "").trim();
        const authorObj = item.author || {};
        const author_handle = String(authorObj.uniqueId || authorObj.unique_id || "").trim().replace(/^@/, "");
        const author_name = String(authorObj.nickname || authorObj.nickName || author_handle).trim();
        if (!id || !author_handle) continue;
        const caption = String(item.desc || "").trim().replace(/\s+/g, " ");
        const audio_title = String((item.music && item.music.title) || "").trim();
        const post = {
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
          feedPostsById.delete(oldest);
        }
        const aKey = author_handle.toLowerCase();
        const bucket = feedPostsByAuthor.get(aKey) || [];
        if (!bucket.some((p) => p.video_id === id)) {
          bucket.push(post);
          if (bucket.length > 20) bucket.shift();
          feedPostsByAuthor.set(aKey, bucket);
        }
      }
    } catch (_) {}
  }

  function recordRecentPostsFromPayload(rawBody) {
    if (!rawBody || typeof rawBody !== "string") return;
    try {
      const data = JSON.parse(rawBody);
      const list = (data && (data.itemList || data.items)) || [];
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const author = String((item.author && item.author.uniqueId) || "").trim().replace(/^@/, "").toLowerCase();
        const caption = String(item.desc || "").trim().replace(/\s+/g, " ").slice(0, 240);
        if (!caption && !author) continue;
        const hashtags = [];
        if (Array.isArray(item.textExtra)) {
          for (const te of item.textExtra) {
            if (te && te.hashtagName) hashtags.push(String(te.hashtagName).replace(/^#/, "").toLowerCase());
          }
        }
        const mTags = caption.match(/#[\p{L}\p{N}_]+/gu) || [];
        for (const t of mTags) {
          const clean = t.slice(1).toLowerCase();
          if (clean && !hashtags.includes(clean)) hashtags.push(clean);
        }
        const audio_title = String((item.music && item.music.title) || "").trim().slice(0, 100);
        const views = Number((item.stats && item.stats.playCount) || 0) || 0;
        const sig = `${author}|${caption.slice(0, 60)}`;
        if (recentPagePosts.some((p) => `${p.author}|${p.caption.slice(0, 60)}` === sig)) continue;
        recentPagePosts.push({ author, caption, hashtags: hashtags.slice(0, 12), audio_title, views });
        if (recentPagePosts.length > 40) recentPagePosts.shift();
      }
    } catch (_) {}
  }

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

  function findActiveVideoCard() {
    const videos = Array.from(document.querySelectorAll("video")).filter(isVisible);
    if (!videos.length) return document;
    const midY = window.innerHeight / 2;
    videos.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const ca = ra.top + ra.height / 2;
      const cb = rb.top + rb.height / 2;
      return Math.abs(ca - midY) - Math.abs(cb - midY);
    });
    const activeVideo = videos[0];
    if (typeof activeVideo.closest === "function") {
      return (
        activeVideo.closest(
          'article, [data-e2e="recommend-list-item-container"], [class*="DivItemContainer"], [class*="ItemContainer"]'
        ) || document
      );
    }
    return document;
  }

  function extractVisiblePost(root = null) {
    if (platform === "tiktok") {
      const scope = root || findActiveVideoCard() || document;
      let videoId = "";

      const videoLink = scope.querySelector('a[href*="/video/"]');
      if (videoLink) {
        const href = (videoLink.href || (videoLink.getAttribute && videoLink.getAttribute("href")) || "");
        const m = href.match(/\/video\/(\d{15,22})/);
        if (m) videoId = m[1];
      }
      if (!videoId) {
        const idNodes = Array.from(scope.querySelectorAll("[id]"));
        if (scope.id) idNodes.unshift(scope);
        for (const node of idNodes) {
          const nid = String(node.id || "");
          const m = nid.match(/(?:^|[-_])(\d{18,20})(?:$|[-_])/);
          if (m) {
            videoId = m[1];
            break;
          }
        }
      }

      if (videoId && feedPostsById.has(videoId)) {
        return feedPostsById.get(videoId);
      }

      const capEl =
        Array.from(
          scope.querySelectorAll('[data-e2e="video-desc"], [data-e2e="new-desc-span"], [data-e2e="browse-video-desc"]')
        ).find(isVisible) ||
        scope.querySelector('[data-e2e="video-desc"], [data-e2e="new-desc-span"], [data-e2e="browse-video-desc"]');
      const authorEl =
        Array.from(
          scope.querySelectorAll('[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"], a[href^="/@"]')
        ).find(isVisible) ||
        scope.querySelector('[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"], a[href^="/@"]');
      const musicEl =
        Array.from(scope.querySelectorAll('[data-e2e="video-music"], [data-e2e="browse-music"]')).find(isVisible) ||
        scope.querySelector('[data-e2e="video-music"], [data-e2e="browse-music"]');

      let caption = capEl ? (capEl.innerText || "").trim() : "";
      let author_handle = "";
      if (authorEl) {
        const rawAuthor = (authorEl.innerText || "").trim().replace(/^@/, "");
        if (rawAuthor) author_handle = rawAuthor;
        else if (authorEl.getAttribute) {
          const hm = (authorEl.getAttribute("href") || "").match(/\/@([^/?#]+)/);
          if (hm) author_handle = hm[1];
        }
      }
      let audio_title = musicEl ? (musicEl.innerText || "").trim() : "";
      let url = videoId && author_handle
        ? `https://www.tiktok.com/@${author_handle}/video/${videoId}`
        : location.href;

      if (author_handle) {
        const bucket = feedPostsByAuthor.get(author_handle.toLowerCase()) || [];
        if (bucket.length) {
          const capPrefix = caption.slice(0, 25).toLowerCase();
          const match =
            (capPrefix && bucket.find((p) => p.caption.slice(0, 25).toLowerCase() === capPrefix)) ||
            bucket.find((p) => !assessedKeys.has(`id:${p.video_id}`) && !assessedKeys.has(p.url)) ||
            bucket[0];
          if (match) {
            return {
              url: match.url,
              video_id: match.video_id,
              caption: caption || match.caption,
              author_handle: match.author_handle,
              author_name: match.author_name,
              audio_title: audio_title || match.audio_title
            };
          }
        }
      }

      return {
        url,
        video_id: videoId,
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

  function findLikeButton(root = document) {
    const unlikePrefixes = ["remove like", "unlike", "bỏ thích"];
    const likePrefixes = ["like", "thích"];
    const scopes = root && root !== document ? [root, document] : [document];

    for (const scope of scopes) {
      const all = Array.from(scope.querySelectorAll('[role="button"], button')).filter(isVisible);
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
    }
    return null;
  }

  function findFollowButton(root = document) {
    const followLabels = new Set(["follow", "theo dõi"]);
    const scopes = root && root !== document ? [root, document] : [document];

    for (const scope of scopes) {
      const all = Array.from(scope.querySelectorAll('[role="button"], button')).filter(isVisible);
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

  function captureVideoFrame(card) {
    try {
      const scope = card && typeof card.querySelector === "function" ? card : document;
      const video =
        (scope && scope.querySelector("video")) ||
        Array.from(document.querySelectorAll("video")).find(isVisible);
      if (!video || !video.videoWidth || !video.videoHeight) return "";
      const maxW = 480;
      const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(video, 0, 0, w, h);
      return canvas.toDataURL("image/jpeg", 0.72);
    } catch (_) {
      return "";
    }
  }

  async function maybeAssessAndEngage() {
    const card = findActiveVideoCard() || document;
    const post = extractVisiblePost(card);
    const key = post.video_id
      ? `id:${post.video_id}`
      : `${post.url}|${post.author_handle}|${post.caption.slice(0, 40)}`;
    if (!post.url || (!post.caption && !post.author_handle) || assessedKeys.has(key)) return;
    assessedKeys.add(key);

    // Wait 3s so video renders, then capture a 3s frame (<canvas> first, captureVisibleTab fallback)
    await sleep(3000);
    if (!scrolling) return;
    let frameDataUrl = captureVideoFrame(card);
    try {
      const capRes = await chrome.runtime.sendMessage({
        type: "CAPTURE_FRAME",
        url: post.url,
        frame_data_url: frameDataUrl
      });
      if (capRes && typeof capRes.frame_data_url === "string" && capRes.frame_data_url.startsWith("data:image/")) {
        frameDataUrl = capRes.frame_data_url;
      }
    } catch (_) {}

    if (!autoEngage) return;

    let verdict = null;
    try {
      verdict = await chrome.runtime.sendMessage({
        type: "ASSESS_CURRENT_POST",
        post,
        frame_data_url: frameDataUrl
      });
    } catch (_) {
      return;
    }
    if (!verdict || !scrolling) return;

    let liked = false;
    let followed = false;

    if (verdict.should_like) {
      const likeBtn = findLikeButton(card);
      if (likeBtn) {
        await sleep(500 + Math.floor(Math.random() * 600));
        if (!scrolling) return;
        likeBtn.click();
        liked = true;
      }
    }

    if (verdict.should_follow) {
      const followBtn = findFollowButton(card);
      if (followBtn) {
        await sleep(500 + Math.floor(Math.random() * 600));
        if (!scrolling) return;
        followBtn.click();
        followed = true;
      }
    }

    if (liked || followed || typeof verdict.score === "number") {
      try {
        await chrome.runtime.sendMessage({
          type: "RECORD_INTERACTION",
          url: post.url,
          vibe_score: typeof verdict.score === "number" ? verdict.score : null,
          liked,
          followed
        });
      } catch (_) {}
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
    if (
      event.data.platform === "tiktok" &&
      typeof event.data.url === "string" &&
      (event.data.url.includes("/api/recommend/item_list") ||
        event.data.url.includes("/api/post/item_list") ||
        event.data.url.includes("/api/creator/item_list") ||
        event.data.url.includes("/api/search/"))
    ) {
      recordFeedPostsFromPayload(event.data.body);
    }
    if (
      event.data.platform === "tiktok" &&
      typeof event.data.url === "string" &&
      event.data.url.includes("/api/post/item_list")
    ) {
      recordRecentPostsFromPayload(event.data.body);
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
    const reportProgress = (pct, message) => {
      chrome.runtime.sendMessage({ type: "PROFILE_SCAN_PROGRESS", pct, message }).catch(() => {});
    };

    if (platform === "tiktok") {
      reportProgress(25, "Waiting for TikTok profile to render…");
      // Wait briefly for SPA hydration of profile elements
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
      let followingCount = null;

      const pathMatch = (location.pathname || "").match(/^\/@([^/?#]+)/);
      if (pathMatch) handle = pathMatch[1];

      const rehyd = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      if (rehyd && rehyd.textContent) {
        try {
          const data = JSON.parse(rehyd.textContent);
          const scope = (data && data.__DEFAULT_SCOPE__) || {};
          const userInfo =
            (scope["webapp.user-detail"] && scope["webapp.user-detail"].userInfo) || null;
          const detailUser = (userInfo && userInfo.user) || null;
          const detailStats = (userInfo && (userInfo.stats || userInfo.statsV2)) || null;
          if (detailUser) {
            if (!handle && detailUser.uniqueId) handle = String(detailUser.uniqueId);
            if (detailUser.nickname || detailUser.nickName) {
              display_name = String(detailUser.nickname || detailUser.nickName);
            }
            if (detailUser.signature) bio = String(detailUser.signature);
            if (detailUser.secUid) secUid = String(detailUser.secUid);
          }
          if (detailStats && detailStats.followingCount !== undefined && detailStats.followingCount !== null) {
            const parsed = Number(detailStats.followingCount);
            if (Number.isFinite(parsed) && parsed >= 0) followingCount = Math.round(parsed);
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
      if (followingCount === null) {
        const countEl = document.querySelector('[data-e2e="following-count"]');
        if (countEl) {
          const parsed = parseCompactCount(countEl.innerText);
          if (parsed !== null) followingCount = parsed;
        }
      }

      handle = handle.replace(/^@/, "");
      const selfKey = handle.toLowerCase();
      reportProgress(35, `Reading @${handle || "profile"} bio & recent posts…`);

      // Collect recent posts (from buffered /api/post/item_list + DOM grid)
      const recent_posts = [];
      const seenPosts = new Set();
      const pushPost = (p) => {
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
      for (const node of postNodes) {
        if (recent_posts.length >= 20) break;
        const descEl = node.querySelector('[data-e2e="user-post-item-desc"]');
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

      const localMap = new Map();
      let apiTotal = null;
      let privateFollowing = false;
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

      const onHookMsg = (event) => {
        if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
        if (event.data.platform !== "tiktok") return;
        const url = event.data.url;
        if (typeof url !== "string" || !url.includes("/api/user/list")) return;
        try {
          const parsed = new URL(url, location.origin);
          if (parsed.searchParams.get("scene") !== "21") return;
          const reqSecUid = parsed.searchParams.get("secUid") || "";
          if (reqSecUid && secUid && reqSecUid !== secUid) return;
        } catch (_) {
          return;
        }
        try {
          const payload = JSON.parse(event.data.body);
          if (!payload || typeof payload !== "object") return;
          const code = payload.statusCode !== undefined ? payload.statusCode : payload.status_code;
          const msg = String(payload.statusMsg || payload.status_msg || "").toLowerCase();
          if ((code !== undefined && code !== 0) || msg.includes("private")) {
            privateFollowing = true;
            return;
          }
          const list = payload.userList;
          if (Array.isArray(list)) {
            for (const item of list) addUser(item && item.user ? item.user : item);
          }
          const t = Number(payload.total);
          if (Number.isFinite(t) && t >= 0 && (t > 0 || (Array.isArray(list) && list.length === 0 && payload.hasMore === false))) {
            apiTotal = Math.round(t);
          }
        } catch (_) {}
      };

      const scrapeDialog = () => {
        const dialog = document.querySelector('[role="dialog"], [data-e2e="follow-info-popup"]');
        if (dialog) {
          const dText = (dialog.innerText || "").toLowerCase();
          if (dText.includes("private") || dText.includes("riêng tư")) {
            if (!dialog.querySelector('a[href^="/@"]')) privateFollowing = true;
          }
        }
        const nodes = document.querySelectorAll(
          '[role="dialog"] a[href^="/@"], [data-e2e="follow-info-popup"] a[href^="/@"], [data-e2e="user-list-item"], [data-e2e="following-item"]'
        );
        for (const node of nodes) {
          const link = node.tagName === "A" ? node : node.querySelector('a[href^="/@"]');
          const href = (link && link.getAttribute("href")) || "";
          const m = href.match(/\/@([^/?#]+)/);
          if (!m) continue;
          const container =
            node.closest('[data-e2e="user-list-item"], [data-e2e="following-item"], li, [role="listitem"]') ||
            node.parentElement ||
            node;
          const nameEl = container.querySelector('[data-e2e*="title" i], [data-e2e*="name" i], span, p');
          addUser({ handle: m[1], name: nameEl ? (nameEl.innerText || "").trim() : "" });
        }
        return dialog;
      };

      const findDialogScroller = (dialog) => {
        if (!dialog) return null;
        const cands = Array.from(dialog.querySelectorAll("div, ul")).filter((el) => {
          try {
            const st = getComputedStyle(el);
            return (
              (st.overflowY === "auto" || st.overflowY === "scroll") &&
              el.scrollHeight > el.clientHeight + 20
            );
          } catch (_) {
            return false;
          }
        });
        cands.sort((a, b) => b.scrollHeight - a.scrollHeight);
        return cands[0] || dialog;
      };

      // Live modal click + page_hook capture
      window.addEventListener("message", onHookMsg);
      let openedDialog = null;
      try {
        const trigger =
          document.querySelector('[data-e2e="following-count"]') ||
          document.querySelector('[data-e2e="following"]');
        if (trigger) {
          try {
            trigger.click();
          } catch (_) {}
          await sleep(800);
          openedDialog = document.querySelector('[role="dialog"], [data-e2e="follow-info-popup"]');
          if (!openedDialog && localMap.size === 0 && !privateFollowing) {
            const parentBtn =
              (typeof trigger.closest === "function" && trigger.closest('button, [role="button"], a')) ||
              trigger.parentElement;
            if (parentBtn && parentBtn !== trigger && typeof parentBtn.click === "function") {
              try {
                parentBtn.click();
              } catch (_) {}
            }
          }
        }

        reportProgress(55, "Loading Following list…");
        // Poll up to 4.5s for API response, private flag, or dialog links
        for (let i = 0; i < 15; i++) {
          openedDialog = scrapeDialog();
          if (localMap.size > 0 || privateFollowing) break;
          await sleep(300);
        }

        // Scroll dialog up to 3 times to load more following accounts
        if (openedDialog && !privateFollowing) {
          for (let i = 0; i < 3; i++) {
            const scroller = findDialogScroller(openedDialog);
            if (!scroller) break;
            try {
              scroller.scrollTop = scroller.scrollHeight;
            } catch (_) {}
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
        // Close the modal if we opened it
        const closeBtn = document.querySelector(
          '[role="dialog"] [data-e2e="modal-close-inner-button"], [role="dialog"] button[aria-label*="Close" i]'
        );
        if (closeBtn && typeof closeBtn.click === "function") {
          try {
            closeBtn.click();
          } catch (_) {}
        } else if (openedDialog && document.dispatchEvent) {
          try {
            document.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true })
            );
          } catch (_) {}
        }
      }

      // Fallback: direct API fetch only if modal/hook yielded nothing and not private
      if (localMap.size === 0 && secUid && !privateFollowing) {
        try {
          const apiUrl = `/api/user/list/?count=30&minCursor=0&maxCursor=0&scene=21&secUid=${encodeURIComponent(secUid)}`;
          const res = await fetch(apiUrl, { credentials: "include" });
          if (res.ok) {
            const payload = JSON.parse(await res.text());
            const list = (payload && payload.userList) || [];
            if (Array.isArray(list)) {
              for (const item of list) addUser(item && item.user ? item.user : item);
            }
            const t = Number(payload && payload.total);
            if (Number.isFinite(t) && t >= 0 && t > 0) apiTotal = Math.round(t);
          }
        } catch (_) {}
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
      const h1 = document.querySelector("h1");
      const display_name = h1 ? (h1.innerText || "").trim() : "";
      reportProgress(70, "Scanning visible profile links…");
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
      if (typeof window.postMessage === "function") {
        window.postMessage({ source: "radar_content_ready" }, "*");
      }
      if (!scrolling) {
        assessedKeys.clear();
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

  if (typeof window.postMessage === "function") {
    window.postMessage({ source: "radar_content_ready" }, "*");
  }
})();
