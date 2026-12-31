import { installWindowBugReporter, isContextValid, safeSendMessage } from "../shared/runtime";
import {
  followingMap,
  getFollowingTotal,
  ingestFollowingPayload,
  isOwnFollowingListUrl,
  recordFeedPostsFromPayload,
  recordRecentPostsFromPayload,
  resetFollowingIfOwnerChanged
} from "./payloads";
import { detectFollowing, detectProfile, scanPageProfile } from "./profile";
import { isScrolling, startScroll, stopScroll } from "./scanner";

installWindowBugReporter("extension:content");

function onPageHookMessage(event: MessageEvent): void {
  if (!isContextValid()) {
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("message", onPageHookMessage);
    }
    return;
  }
  if (event.source !== window || !event.data || event.data.source !== "radar_page_hook") return;
  const data = event.data as { platform?: string; url?: string; body?: string };

  if (data.platform === "tiktok" && typeof data.url === "string") {
    if (data.url.includes("/api/user/list")) {
      const prof = detectProfile();
      resetFollowingIfOwnerChanged(prof.secUid || (prof.handle || "").toLowerCase());
      if (isOwnFollowingListUrl(data.url, prof.secUid)) {
        ingestFollowingPayload(data.body, prof.handle);
      }
    }
    if (
      data.url.includes("/api/recommend/item_list") ||
      data.url.includes("/api/post/item_list") ||
      data.url.includes("/api/creator/item_list") ||
      data.url.includes("/api/search/")
    ) {
      recordFeedPostsFromPayload(data.body);
    }
    if (data.url.includes("/api/post/item_list")) {
      recordRecentPostsFromPayload(data.body);
    }
  }

  void safeSendMessage({
    type: "RAW_PAYLOAD",
    platform: data.platform,
    url: data.url,
    body: data.body
  });
}

window.addEventListener("message", onPageHookMessage);

chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  if (!msg?.type) return;

  if (msg.type === "SCAN_PAGE_PROFILE") {
    scanPageProfile()
      .then((profile) => sendResponse({ ok: true, profile }))
      .catch((err) =>
        sendResponse({ ok: false, error: String((err as Error)?.message || err) })
      );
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
        const fTotal = getFollowingTotal();
        const fallbackCount =
          typeof prof.followingCount === "number" && prof.followingCount >= 0
            ? prof.followingCount
            : typeof fTotal === "number" && fTotal >= 0
              ? fTotal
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
    const engage = msg.autoEngage !== false;
    if (typeof window.postMessage === "function") {
      window.postMessage({ source: "radar_content_ready" }, "*");
    }
    startScroll(engage);
    sendResponse({ ok: true, scrolling: true, autoEngage: engage });
    return true;
  }

  if (msg.type === "STOP_SCROLL") {
    stopScroll();
    sendResponse({ ok: true, scrolling: false });
    return true;
  }

  if (msg.type === "PING_CONTENT") {
    sendResponse({
      ok: true,
      scrolling: isScrolling(),
      url: location.href,
      profile: detectProfile()
    });
    return true;
  }
});

if (typeof window.postMessage === "function") {
  window.postMessage({ source: "radar_content_ready" }, "*");
}
