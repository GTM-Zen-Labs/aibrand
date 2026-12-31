import { feedPostsByAuthor, feedPostsById } from "./payloads";
import { isVisible, platform } from "./platform";

export interface ExtractedPost {
  url: string;
  video_id?: string;
  caption: string;
  author_handle: string;
  author_name: string;
  audio_title: string;
}

const LIVE_URL_RE = /\/live(?:\/|$|\?)/i;

export function isLiveUrl(url: string = location.href): boolean {
  return LIVE_URL_RE.test(String(url || ""));
}

export function isLiveCard(card: ParentNode | null): boolean {
  if (platform !== "tiktok" || !card || card === document) return false;
  if (typeof card.querySelector !== "function") return false;
  return Boolean(
    card.querySelector('a[href*="/live"], [data-e2e*="live" i], [class*="LiveBadge" i]')
  );
}

function isUnsafeClickTarget(el: HTMLElement): boolean {
  if (typeof el.closest !== "function") return false;
  return Boolean(
    el.closest('a[href*="/live"], [data-e2e*="live" i], nav, header, [data-e2e="nav-following"]')
  );
}

export function findActiveVideoCard(): ParentNode {
  const videos = Array.from(document.querySelectorAll("video")).filter(isVisible);
  if (!videos.length) return document;
  const midY = window.innerHeight / 2;
  videos.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return Math.abs(ra.top + ra.height / 2 - midY) - Math.abs(rb.top + rb.height / 2 - midY);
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

export function extractVisiblePost(
  assessedKeys: Set<string>,
  root: ParentNode | null = null
): ExtractedPost {
  if (platform === "tiktok") {
    const scope = root || findActiveVideoCard() || document;
    let videoId = "";

    const videoLink = scope.querySelector<HTMLAnchorElement>('a[href*="/video/"]');
    if (videoLink) {
      const href = videoLink.href || videoLink.getAttribute?.("href") || "";
      const m = href.match(/\/video\/(\d{15,22})/);
      if (m) videoId = m[1];
    }
    if (!videoId) {
      const idNodes: Element[] = Array.from(scope.querySelectorAll("[id]"));
      if ((scope as { id?: string }).id) idNodes.unshift(scope as Element);
      for (const node of idNodes) {
        const m = String(node.id || "").match(/(?:^|[-_])(\d{18,20})(?:$|[-_])/);
        if (m) {
          videoId = m[1];
          break;
        }
      }
    }

    if (videoId && feedPostsById.has(videoId)) {
      return feedPostsById.get(videoId)!;
    }

    const capEl =
      Array.from(
        scope.querySelectorAll<HTMLElement>(
          '[data-e2e="video-desc"], [data-e2e="new-desc-span"], [data-e2e="browse-video-desc"]'
        )
      ).find(isVisible) ||
      scope.querySelector<HTMLElement>(
        '[data-e2e="video-desc"], [data-e2e="new-desc-span"], [data-e2e="browse-video-desc"]'
      );
    const authorEl =
      Array.from(
        scope.querySelectorAll<HTMLElement>(
          '[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"], a[href^="/@"]'
        )
      ).find(isVisible) ||
      scope.querySelector<HTMLElement>(
        '[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"], a[href^="/@"]'
      );
    const musicEl =
      Array.from(
        scope.querySelectorAll<HTMLElement>('[data-e2e="video-music"], [data-e2e="browse-music"]')
      ).find(isVisible) ||
      scope.querySelector<HTMLElement>('[data-e2e="video-music"], [data-e2e="browse-music"]');

    const caption = capEl ? (capEl.innerText || "").trim() : "";
    let author_handle = "";
    if (authorEl) {
      const rawAuthor = (authorEl.innerText || "").trim().replace(/^@/, "");
      if (rawAuthor) author_handle = rawAuthor;
      else if (authorEl.getAttribute) {
        const hm = (authorEl.getAttribute("href") || "").match(/\/@([^/?#]+)/);
        if (hm) author_handle = hm[1];
      }
    }
    const audio_title = musicEl ? (musicEl.innerText || "").trim() : "";
    const url =
      videoId && author_handle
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

    return { url, video_id: videoId, caption, author_handle, author_name: author_handle, audio_title };
  }

  if (platform === "facebook") {
    const url = location.href.split("?")[0];
    const authorLink = Array.from(document.querySelectorAll<HTMLElement>('a[role="link"]')).find((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      const t = (el.innerText || "").trim();
      return t.length >= 2 && t.length <= 60 && r.left < window.innerWidth * 0.7;
    });
    const captionEl = Array.from(
      document.querySelectorAll<HTMLElement>('span[dir="auto"], div[dir="auto"]')
    ).find((el) => {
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

export function findLikeButton(root: ParentNode = document): HTMLElement | null {
  const unlikePrefixes = ["remove like", "unlike", "bỏ thích"];
  const likePrefixes = ["like", "thích"];
  const scopes = root && root !== document ? [root, document] : [document];

  for (const scope of scopes) {
    const all = Array.from(scope.querySelectorAll<HTMLElement>('[role="button"], button')).filter(isVisible);
    for (const el of all) {
      const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
      const pressed = String(el.getAttribute("aria-pressed") || "").toLowerCase();
      const e2e = (el.getAttribute("data-e2e") || "").trim();
      const hasLikeIcon =
        e2e === "like-icon" ||
        e2e === "browse-like-icon" ||
        Boolean(el.querySelector('[data-e2e="like-icon"], [data-e2e="browse-like-icon"]'));
      if (isUnsafeClickTarget(el)) continue;
      if (pressed === "true" || unlikePrefixes.some((p) => aria.startsWith(p))) continue;
      if (hasLikeIcon || likePrefixes.some((p) => aria.startsWith(p))) {
        return el;
      }
    }
  }
  return null;
}

export function findFollowButton(root: ParentNode = document): HTMLElement | null {
  const followLabels = new Set(["follow", "theo dõi"]);
  const scopes = root && root !== document ? [root] : [document];

  for (const scope of scopes) {
    const all = Array.from(scope.querySelectorAll<HTMLElement>('[role="button"], button')).filter(isVisible);
    for (const el of all) {
      if (isUnsafeClickTarget(el)) continue;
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

function findScrollableContainer(): HTMLElement | null {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>("div, main, section")).filter((el) => {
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

export function advanceFeed(): void {
  if (platform === "tiktok") {
    const nextBtn = Array.from(
      document.querySelectorAll<HTMLElement>(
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
      document.querySelectorAll<HTMLElement>(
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

export function captureVideoFrame(card: ParentNode | null): string {
  try {
    const scope = card && typeof card.querySelector === "function" ? card : document;
    const video =
      scope.querySelector<HTMLVideoElement>("video") ||
      Array.from(document.querySelectorAll<HTMLVideoElement>("video")).find(isVisible);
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
    return canvas.toDataURL("image/jpeg", 0.65);
  } catch {
    return "";
  }
}
