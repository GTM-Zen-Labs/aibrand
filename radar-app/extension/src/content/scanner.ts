import { isContextValid, safeSendMessage } from "../shared/runtime";
import {
  advanceFeed,
  captureVideoFrame,
  extractVisiblePost,
  findActiveVideoCard,
  findFollowButton,
  findLikeButton,
  isLiveCard,
  isLiveUrl
} from "./feed";
import { isCheckpoint, platform, sleep } from "./platform";

let scrolling = false;
let autoEngage = true;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let stepBusy = false;
const assessedKeys = new Set<string>();

export function isScrolling(): boolean {
  return scrolling;
}

export function stopScroll(): void {
  scrolling = false;
  if (scrollTimer) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
}

export function startScroll(engage: boolean): void {
  autoEngage = engage;
  if (!scrolling) {
    assessedKeys.clear();
    scrolling = true;
    void scrollStep();
  }
}

async function maybeAssessAndEngage(): Promise<void> {
  const card = findActiveVideoCard();
  if (isLiveCard(card)) return;
  const post = extractVisiblePost(assessedKeys, card);
  if (isLiveUrl(post.url)) return;
  const key = post.video_id
    ? `id:${post.video_id}`
    : `${post.url}|${post.author_handle}|${post.caption.slice(0, 40)}`;
  if (!post.url || (!post.caption && !post.author_handle) || assessedKeys.has(key)) return;
  assessedKeys.add(key);

  await sleep(3000);
  if (!scrolling) return;

  let frameDataUrl = captureVideoFrame(card);
  const capRes = await safeSendMessage<{ frame_data_url?: string }>({
    type: "CAPTURE_FRAME",
    url: post.url,
    frame_data_url: frameDataUrl
  });
  if (
    typeof capRes?.frame_data_url === "string" &&
    capRes.frame_data_url.startsWith("data:image/")
  ) {
    frameDataUrl = capRes.frame_data_url;
  }

  if (!autoEngage) return;

  const verdict = await safeSendMessage<{
    should_like?: boolean;
    should_follow?: boolean;
    score?: number;
  }>({
    type: "ASSESS_CURRENT_POST",
    post,
    frame_data_url: frameDataUrl
  });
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
    await safeSendMessage({
      type: "RECORD_INTERACTION",
      url: post.url,
      vibe_score: typeof verdict.score === "number" ? verdict.score : null,
      liked,
      followed
    });
  }
}

async function scrollStep(): Promise<void> {
  if (!isContextValid()) {
    stopScroll();
    return;
  }
  if (!scrolling || stepBusy) return;
  stepBusy = true;
  try {
    if (isCheckpoint()) {
      stopScroll();
      void safeSendMessage({
        type: "CHECKPOINT_DETECTED",
        url: location.href
      });
      return;
    }
    if (platform === "tiktok" && isLiveUrl(location.href)) {
      stopScroll();
      void safeSendMessage({
        type: "OFF_FEED_REDIRECT",
        url: location.href
      });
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
    scrollTimer = setTimeout(() => void scrollStep(), delay);
  }
}
