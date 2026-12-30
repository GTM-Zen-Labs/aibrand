"""TikTok browser CDP interaction helpers (follow accounts, like videos)."""

from __future__ import annotations

import base64
import json
from pathlib import Path
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from loop.viral_analyzer import runtime
from loop.viral_analyzer.collect import normalize
from loop.viral_analyzer.collect.cdp import (
    CDPClient,
    detect_auth_or_challenge,
    ensure_browser,
)

_BUTTON_QUERY_JS = """(() => {
  const body = (document.body && document.body.innerText) || '';
  const btns = Array.from(document.querySelectorAll('[role="button"], button')).filter(el => {
    const r = el.getBoundingClientRect();
    const a = (el.getAttribute('aria-label') || '').trim();
    const t = (el.innerText || '').trim();
    const e2e = (el.getAttribute('data-e2e') || '').trim();
    return r.width > 0 && r.height > 0 && (
      e2e === 'follow-button' || /^(Follow|Following|Friends|Theo dõi|Đang theo dõi|Bạn bè)$/i.test(a || t)
    );
  }).map(el => ({
    aria: (el.getAttribute('aria-label') || '').trim(),
    text: (el.innerText || '').trim(),
    e2e: (el.getAttribute('data-e2e') || '').trim(),
    rect: el.getBoundingClientRect().toJSON()
  }));
  return {url: location.href, body: body.slice(0, 2000), btns};
})()"""

_FOLLOW_LABELS = {"follow", "theo dõi"}
_FOLLOWING_LABELS = {"following", "đang theo dõi", "friends", "bạn bè"}

_LIKE_QUERY_JS = r"""(() => {
  const body = (document.body && document.body.innerText) || '';
  const all = Array.from(document.querySelectorAll('[role="button"], button')).filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.top < 900;
  });
  const btns = all.filter(el => {
    const a = (el.getAttribute('aria-label') || '').trim();
    const e2e = (el.getAttribute('data-e2e') || '').trim();
    return /^(Like|Unlike|Remove Like|Thích|Bỏ thích)\b/i.test(a)
      || e2e === 'like-icon'
      || e2e === 'browse-like-icon'
      || !!el.querySelector('[data-e2e="like-icon"], [data-e2e="browse-like-icon"]');
  }).map(el => ({
    aria: (el.getAttribute('aria-label') || '').trim(),
    pressed: el.getAttribute('aria-pressed'),
    e2e: (el.getAttribute('data-e2e') || (el.querySelector('[data-e2e*="like-icon"]') ? 'like-icon' : '')).trim(),
    rect: el.getBoundingClientRect().toJSON()
  }));
  return {url: location.href, body: body.slice(0, 2000), btns};
})()"""

_UNLIKE_PREFIXES = ("remove like", "unlike", "bỏ thích")
_LIKE_PREFIXES = ("like", "thích")

_VIDEO_CLIP_JS = """(() => {
  const toClip = (r) => {
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const width = Math.max(0, Math.min(r.right, window.innerWidth) - x);
    const height = Math.max(0, Math.min(r.bottom, window.innerHeight) - y);
    return (width >= 120 && height >= 160) ? {x, y, width, height, scale: 1} : null;
  };
  const pickLargest = (selector, maxWidthRatio = 1.0) => {
    const clips = Array.from(document.querySelectorAll(selector))
      .map(el => el.getBoundingClientRect())
      .filter(r => r.width < window.innerWidth * maxWidthRatio)
      .map(toClip)
      .filter(Boolean);
    if (!clips.length) return null;
    clips.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    return clips[0];
  };
  return pickLargest('video') || pickLargest('[data-e2e="feed-video"], [data-e2e="detail-video"], [data-e2e="detail-photo"], [class*="DivVideoWrapper"], [class*="Swiper"], canvas', 0.7);
})()"""

_OPEN_COMMENTS_JS = """(() => {
  const els = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"], div[data-e2e="comment-icon"], span[data-e2e="comment-icon"]'));
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const t = (el.innerText || '').trim();
    const e2e = (el.getAttribute('data-e2e') || '').trim();
    if (/^(Comments|Bình luận)$/i.test(t) || e2e === 'comment-icon') {
      el.click();
      return t || e2e;
    }
  }
  return '';
})()"""

_DOM_COMMENTS_JS = """(() => {
  const items = Array.from(document.querySelectorAll('[data-e2e="comment-level-1"]'));
  return items.slice(0, 30).map(el => {
    const container = el.closest('[class*="CommentItem"], [class*="DivCommentItem"]') || el.parentElement || el;
    const authorEl = container.querySelector('[data-e2e="comment-username-1"], a[href^="/@"]');
    const likeEl = container.querySelector('[data-e2e="comment-like-count"]');
    const href = authorEl ? (authorEl.getAttribute('href') || '') : '';
    const m = href.match(/\\/@([^/?#]+)/);
    return {
      author: authorEl ? (authorEl.innerText || '').trim() : '',
      handle: m ? m[1] : '',
      text: (el.innerText || '').trim(),
      likes: likeEl ? (likeEl.innerText || '').trim() : '0',
      replies: 0,
      created_at: ''
    };
  }).filter(c => c.text);
})()"""


def parse_comments_payload(raw_text: str) -> List[Dict[str, Any]]:
    """Parse TikTok `/api/comment/list/` JSON into deduplicated, heat-ranked comment dicts."""
    if not raw_text or not raw_text.strip():
        return []
    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError:
        return []
    items = data.get("comments") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out: List[Dict[str, Any]] = []
    seen: set[Tuple[str, str]] = set()
    for it in items:
        if not isinstance(it, dict):
            continue
        text = " ".join(str(it.get("text") or "").split())
        if not text:
            continue
        user = it.get("user") if isinstance(it.get("user"), dict) else {}
        handle = str(user.get("unique_id") or user.get("uniqueId") or "").strip().lstrip("@")
        author = str(user.get("nickname") or user.get("name") or handle or "unknown").strip()
        key = ((handle or author).lower(), text)
        if key in seen:
            continue
        seen.add(key)
        likes = normalize.parse_int(it.get("digg_count") or it.get("like_count") or it.get("likes")) or 0
        replies = normalize.parse_int(it.get("reply_comment_total") or it.get("reply_count") or it.get("replies")) or 0
        out.append({
            "author": author,
            "handle": handle,
            "text": text,
            "likes": likes,
            "replies": replies,
            "created_at": it.get("create_time") or "",
        })
    out.sort(key=lambda c: (-(c["likes"] + 2 * c["replies"]), -c["replies"], -c["likes"]))
    return out


def _collect_comments_from_cdp(
    client: Any,
    req_urls: Dict[str, str],
    *,
    max_comments: int = 20,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> List[Dict[str, Any]]:
    collected: List[Dict[str, Any]] = []
    seen: set[Tuple[str, str]] = set()

    def _drain_batch(wait_sec: float = 0.25) -> None:
        events = client.poll_events(wait_sec=wait_sec) if hasattr(client, "poll_events") else (
            client.drain_events() if hasattr(client, "drain_events") else []
        )
        for ev in events:
            method = ev.get("method")
            params = ev.get("params") or {}
            if method == "Network.responseReceived":
                req_id = str(params.get("requestId") or "")
                url = str((params.get("response") or {}).get("url") or "")
                if req_id and "/api/comment/list" in url:
                    req_urls[req_id] = url
            elif method == "Network.loadingFinished":
                req_id = str(params.get("requestId") or "")
                if req_id not in req_urls:
                    continue
                try:
                    body_res = client.call("Network.getResponseBody", {"requestId": req_id})
                    body_text = body_res.get("body") or ""
                    if body_res.get("base64Encoded"):
                        body_text = base64.b64decode(body_text).decode("utf-8", errors="replace")
                    for c in parse_comments_payload(body_text):
                        key = ((c.get("handle") or c.get("author") or "").lower(), c["text"])
                        if key not in seen:
                            seen.add(key)
                            collected.append(c)
                except Exception:
                    continue

    _drain_batch(0.25)
    if not collected:
        try:
            client.call("Runtime.evaluate", {"expression": _OPEN_COMMENTS_JS, "returnByValue": True})
            sleep_fn(2.0)
            _drain_batch(0.5)
        except Exception:
            pass
    if not collected:
        try:
            dom_res = client.call("Runtime.evaluate", {"expression": _DOM_COMMENTS_JS, "returnByValue": True})
            raw_dom = (dom_res.get("result") or {}).get("value") or []
            for it in raw_dom:
                if not isinstance(it, dict):
                    continue
                text = " ".join(str(it.get("text") or "").split())
                if not text:
                    continue
                handle = str(it.get("handle") or "").strip().lstrip("@")
                author = str(it.get("author") or handle or "unknown").strip()
                key = ((handle or author).lower(), text)
                if key in seen:
                    continue
                seen.add(key)
                raw_likes = it.get("likes")
                likes = (
                    normalize.parse_compact_count(raw_likes)
                    if isinstance(raw_likes, str) and any(ch in raw_likes.upper() for ch in ("K", "M", "B"))
                    else (normalize.parse_int(raw_likes) or 0)
                )
                collected.append({
                    "author": author,
                    "handle": handle,
                    "text": text,
                    "likes": likes,
                    "replies": 0,
                    "created_at": "",
                })
        except Exception:
            pass

    collected.sort(key=lambda c: (-(int(c.get("likes") or 0) + 2 * int(c.get("replies") or 0)), -int(c.get("replies") or 0), -int(c.get("likes") or 0)))
    return collected[:max_comments]


def _is_label(btn: Dict[str, Any], labels: set[str]) -> bool:
    return (
        str(btn.get("aria") or "").strip().lower() in labels
        or str(btn.get("text") or "").strip().lower() in labels
    )


def _is_already_liked(btn: Dict[str, Any]) -> bool:
    aria = str(btn.get("aria") or "").strip().lower()
    return str(btn.get("pressed") or "").lower() == "true" or aria.startswith(_UNLIKE_PREFIXES)


def _is_unliked_like_btn(btn: Dict[str, Any]) -> bool:
    aria = str(btn.get("aria") or "").strip().lower()
    e2e = str(btn.get("e2e") or "").strip().lower()
    return not _is_already_liked(btn) and (
        aria.startswith(_LIKE_PREFIXES) or e2e in {"like-icon", "browse-like-icon"}
    )


def follow_page_via_cdp(
    channel: Any,
    target_url: str,
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> Dict[str, Any]:
    """Open `target_url` in `channel`'s Chrome CDP session and follow if not already following."""
    url = (target_url or "").strip()
    if not url:
        return {"channel_id": channel.channel_id, "target_url": url, "status": "invalid_url"}

    with runtime.SINGLE_FLIGHT.acquire(f"inflow_profile:{channel.profile_key}"):
        spawned_proc = None
        client = None
        try:
            if cdp_factory is not None:
                ws_url = channel.cdp_url or f"ws://127.0.0.1:{channel.cdp_port or 9224}/devtools/page/mock"
                client = cdp_factory(ws_url)
            else:
                ws_url, spawned_proc = ensure_browser(channel, config)
                client = CDPClient(ws_url, timeout=15.0)

            client.call("Page.enable")
            client.call("Runtime.enable")
            client.call("Page.navigate", {"url": url}, timeout=25.0)
            sleep_fn(3.5)

            before = (
                client.call("Runtime.evaluate", {"expression": _BUTTON_QUERY_JS, "returnByValue": True}).get("result")
                or {}
            ).get("value") or {}
            cur_url = str(before.get("url") or url)
            chal = detect_auth_or_challenge(cur_url, str(before.get("body") or ""))
            if chal:
                return {"channel_id": channel.channel_id, "target_url": url, "status": chal}

            btns = before.get("btns") or []
            header_btns = [b for b in btns if float((b.get("rect") or {}).get("top", 0)) < 450] or btns
            if any(_is_label(b, _FOLLOWING_LABELS) for b in header_btns):
                return {"channel_id": channel.channel_id, "target_url": url, "status": "already_following"}

            follow_btns = [b for b in header_btns if _is_label(b, _FOLLOW_LABELS)]
            if not follow_btns:
                return {"channel_id": channel.channel_id, "target_url": url, "status": "button_not_found"}

            rect = follow_btns[0]["rect"]
            cx = float(rect["left"]) + float(rect["width"]) / 2.0
            cy = float(rect["top"]) + float(rect["height"]) / 2.0
            for ev_type in ("mousePressed", "mouseReleased"):
                client.call(
                    "Input.dispatchMouseEvent",
                    {"type": ev_type, "x": cx, "y": cy, "button": "left", "clickCount": 1},
                )
            sleep_fn(2.5)

            after = (
                client.call("Runtime.evaluate", {"expression": _BUTTON_QUERY_JS, "returnByValue": True}).get("result")
                or {}
            ).get("value") or {}
            after_btns = after.get("btns") or []
            after_header = [b for b in after_btns if float((b.get("rect") or {}).get("top", 0)) < 450] or after_btns
            status = "followed" if any(_is_label(b, _FOLLOWING_LABELS) for b in after_header) else "clicked"
            return {"channel_id": channel.channel_id, "target_url": url, "status": status}
        except Exception as exc:
            return {"channel_id": channel.channel_id, "target_url": url, "status": "error", "error": str(exc)}
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
            if spawned_proc is not None:
                try:
                    spawned_proc.terminate()
                except Exception:
                    pass


def like_reel_via_cdp(
    channel: Any,
    reel_url: str,
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    capture_frame_path: Optional[Path] = None,
    capture_at_sec: float = 3.0,
    harvest_comments: bool = True,
    max_comments: int = 20,
) -> Dict[str, Any]:
    """Open `reel_url` in `channel`'s Chrome CDP session, like, capture frame, and harvest comments."""
    url = (reel_url or "").strip()
    if not url:
        return {"channel_id": channel.channel_id, "reel_url": url, "status": "invalid_url"}

    with runtime.SINGLE_FLIGHT.acquire(f"inflow_profile:{channel.profile_key}"):
        spawned_proc = None
        client = None
        try:
            if cdp_factory is not None:
                ws_url = channel.cdp_url or f"ws://127.0.0.1:{channel.cdp_port or 9224}/devtools/page/mock"
                client = cdp_factory(ws_url)
            else:
                ws_url, spawned_proc = ensure_browser(channel, config)
                client = CDPClient(ws_url, timeout=15.0)

            comment_req_urls: Dict[str, str] = {}
            client.call("Page.enable")
            client.call("Runtime.enable")
            if harvest_comments:
                try:
                    client.call("Network.enable")
                except Exception:
                    pass
            nav_ts = time.monotonic()
            client.call("Page.navigate", {"url": url}, timeout=25.0)
            sleep_fn(2.5)

            before: Dict[str, Any] = {}
            btns: List[Dict[str, Any]] = []
            for attempt in range(8):
                before = (
                    client.call("Runtime.evaluate", {"expression": _LIKE_QUERY_JS, "returnByValue": True}).get("result")
                    or {}
                ).get("value") or {}
                cur_url = str(before.get("url") or url)
                chal = detect_auth_or_challenge(cur_url, str(before.get("body") or ""))
                if chal:
                    return {"channel_id": channel.channel_id, "reel_url": url, "status": chal}
                btns = before.get("btns") or []
                if btns or attempt == 7:
                    break
                sleep_fn(1.0)

            frame_saved: Optional[str] = None
            if capture_frame_path is not None:
                remaining_wait = max(0.0, float(capture_at_sec) - (time.monotonic() - nav_ts))
                if remaining_wait > 0.0:
                    sleep_fn(remaining_wait)
                try:
                    clip_val = (
                        client.call("Runtime.evaluate", {"expression": _VIDEO_CLIP_JS, "returnByValue": True}).get("result")
                        or {}
                    ).get("value")
                    shot_params: Dict[str, Any] = {"format": "jpeg", "quality": 80}
                    if isinstance(clip_val, dict) and float(clip_val.get("width") or 0) > 0 and float(clip_val.get("height") or 0) > 0:
                        shot_params["clip"] = clip_val
                    shot = client.call(
                        "Page.captureScreenshot",
                        shot_params,
                        timeout=15.0,
                    )
                    b64 = shot.get("data") if isinstance(shot, dict) else None
                    if b64:
                        out_path = Path(capture_frame_path)
                        out_path.parent.mkdir(parents=True, exist_ok=True)
                        out_path.write_bytes(base64.b64decode(b64))
                        frame_saved = str(out_path)
                except Exception:
                    frame_saved = None

            def _with_artifacts(payload: Dict[str, Any]) -> Dict[str, Any]:
                if frame_saved:
                    payload["frame_path"] = frame_saved
                if harvest_comments:
                    comments = _collect_comments_from_cdp(
                        client,
                        comment_req_urls,
                        max_comments=max_comments,
                        sleep_fn=sleep_fn,
                    )
                    if comments:
                        payload["user_comments"] = comments
                return payload

            if any(_is_already_liked(b) for b in btns):
                return _with_artifacts({"channel_id": channel.channel_id, "reel_url": url, "status": "already_liked"})

            like_btns = [b for b in btns if _is_unliked_like_btn(b)]
            if not like_btns:
                return _with_artifacts({"channel_id": channel.channel_id, "reel_url": url, "status": "button_not_found"})

            rect = like_btns[0]["rect"]
            cx = float(rect["left"]) + float(rect["width"]) / 2.0
            cy = float(rect["top"]) + float(rect["height"]) / 2.0
            for ev_type in ("mousePressed", "mouseReleased"):
                client.call(
                    "Input.dispatchMouseEvent",
                    {"type": ev_type, "x": cx, "y": cy, "button": "left", "clickCount": 1},
                )
            sleep_fn(1.5)

            after = (
                client.call("Runtime.evaluate", {"expression": _LIKE_QUERY_JS, "returnByValue": True}).get("result")
                or {}
            ).get("value") or {}
            after_btns = after.get("btns") or []
            status = "liked" if any(_is_already_liked(b) for b in after_btns) else "clicked"
            return _with_artifacts({"channel_id": channel.channel_id, "reel_url": url, "status": status})
        except Exception as exc:
            return {"channel_id": channel.channel_id, "reel_url": url, "status": "error", "error": str(exc)}
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
            if spawned_proc is not None:
                try:
                    spawned_proc.terminate()
                except Exception:
                    pass
