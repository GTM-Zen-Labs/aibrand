"""Facebook browser CDP interaction helpers (follow pages, like reels)."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import time
from typing import Any, Callable, Dict, List, Optional, Sequence

from loop.viral_analyzer import runtime
from loop.viral_analyzer.collect.cdp import (
    CDPClient,
    detect_auth_or_challenge,
    ensure_browser,
)
from loop.viral_analyzer.collect.facebook.cdp_reels import _extract_count_field, _extract_dom_reel_counts

_BUTTON_QUERY_JS = """(() => {
  const body = (document.body && document.body.innerText) || '';
  const btns = Array.from(document.querySelectorAll('[role="button"], button')).filter(el => {
    const r = el.getBoundingClientRect();
    const a = (el.getAttribute('aria-label') || '').trim();
    const t = (el.innerText || '').trim();
    return r.width > 0 && r.height > 0 && /^(Follow|Following|Theo dõi|Đang theo dõi)$/i.test(a || t);
  }).map(el => ({
    aria: (el.getAttribute('aria-label') || '').trim(),
    text: (el.innerText || '').trim(),
    rect: el.getBoundingClientRect().toJSON()
  }));
  return {url: location.href, body: body.slice(0, 2000), btns};
})()"""

_FOLLOW_LABELS = {"follow", "theo dõi"}
_FOLLOWING_LABELS = {"following", "đang theo dõi"}

_LIKE_QUERY_JS = r"""(() => {
  const body = (document.body && document.body.innerText) || '';
  const all = Array.from(document.querySelectorAll('[role="button"], button')).filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.top < 900;
  });
  const btns = all.filter(el => {
    const a = (el.getAttribute('aria-label') || '').trim();
    return /^(Like|Unlike|Remove Like|Thích|Bỏ thích)\b/i.test(a);
  }).map(el => ({
    aria: (el.getAttribute('aria-label') || '').trim(),
    pressed: el.getAttribute('aria-pressed'),
    rect: el.getBoundingClientRect().toJSON()
  }));
  const aria = all.map(el => (el.getAttribute('aria-label') || '').trim()).filter(a =>
    /\b(reactions?|comments?|shares?|lượt thích|bình luận|chia sẻ)\b/i.test(a)
  ).slice(0, 12);
  return {url: location.href, body: body.slice(0, 2000), btns, aria};
})()"""

_UNLIKE_PREFIXES = ("remove like", "unlike", "bỏ thích")
_LIKE_PREFIXES = ("like", "thích")
_ARIA_COUNT_RE = re.compile(
    r"(\d[\d.,]*\s*[KMBkmb]?)\s*(?:reactions?|comments?|shares?|lượt thích|bình luận|chia sẻ)\b",
    re.I,
)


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
    return not _is_already_liked(btn) and aria.startswith(_LIKE_PREFIXES)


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
                ws_url = channel.cdp_url or f"ws://127.0.0.1:{channel.cdp_port or 9222}/devtools/page/mock"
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


def follow_pages_via_cdp(
    channels: Sequence[Any],
    target_urls: Optional[Sequence[str]],
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> List[Dict[str, Any]]:
    """Follow `target_urls` (or each channel's own `follow_pages` when omitted) across channels."""
    explicit_urls = [str(u).strip() for u in (target_urls or ()) if str(u).strip()]
    if not channels:
        return []

    def _run_channel(ch: Any) -> List[Dict[str, Any]]:
        urls = explicit_urls or list(ch.follow_pages)
        out: List[Dict[str, Any]] = []
        for idx, target_url in enumerate(urls):
            if idx > 0:
                sleep_fn(1.5)
            res = follow_page_via_cdp(ch, target_url, config, cdp_factory=cdp_factory, sleep_fn=sleep_fn)
            out.append(res)
            if res.get("status") in {"auth_required", "challenge_detected"}:
                break
        return out

    workers = max(1, min(config.max_workers, len(channels)))
    results: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for ch_results in ex.map(_run_channel, channels):
            results.extend(ch_results)
    return results


def like_reel_via_cdp(
    channel: Any,
    reel_url: str,
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    capture_frame_path: Optional[Path] = None,
    capture_at_sec: float = 3.0,
) -> Dict[str, Any]:
    """Open `reel_url` in `channel`'s Chrome CDP session and drop a Like if not already liked."""
    url = (reel_url or "").strip()
    if not url:
        return {"channel_id": channel.channel_id, "reel_url": url, "status": "invalid_url"}

    with runtime.SINGLE_FLIGHT.acquire(f"inflow_profile:{channel.profile_key}"):
        spawned_proc = None
        client = None
        try:
            if cdp_factory is not None:
                ws_url = channel.cdp_url or f"ws://127.0.0.1:{channel.cdp_port or 9222}/devtools/page/mock"
                client = cdp_factory(ws_url)
            else:
                ws_url, spawned_proc = ensure_browser(channel, config)
                client = CDPClient(ws_url, timeout=15.0)

            client.call("Page.enable")
            client.call("Runtime.enable")
            client.call("Page.navigate", {"url": url}, timeout=25.0)
            sleep_fn(2.5)

            frame_saved: Optional[str] = None
            if capture_frame_path is not None:
                extra_wait = max(0.0, float(capture_at_sec) - 2.5)
                if extra_wait > 0.0:
                    sleep_fn(extra_wait)
                try:
                    shot = client.call(
                        "Page.captureScreenshot",
                        {"format": "jpeg", "quality": 80},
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

            before: Dict[str, Any] = {}
            btns: List[Dict[str, Any]] = []
            for attempt in range(4):
                before = (
                    client.call("Runtime.evaluate", {"expression": _LIKE_QUERY_JS, "returnByValue": True}).get("result")
                    or {}
                ).get("value") or {}
                cur_url = str(before.get("url") or url)
                chal = detect_auth_or_challenge(cur_url, str(before.get("body") or ""))
                if chal:
                    return {"channel_id": channel.channel_id, "reel_url": url, "status": chal}
                btns = before.get("btns") or []
                if btns or attempt == 3:
                    break
                sleep_fn(1.0)
            if any(_is_already_liked(b) for b in btns):
                return {"channel_id": channel.channel_id, "reel_url": url, "status": "already_liked"}

            like_btns = [b for b in btns if _is_unliked_like_btn(b)]
            if not like_btns:
                return {"channel_id": channel.channel_id, "reel_url": url, "status": "button_not_found"}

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
            dom_likes, dom_comments, dom_shares = _extract_dom_reel_counts(str(before.get("body") or ""))
            for label in before.get("aria") or []:
                m = _ARIA_COUNT_RE.search(str(label))
                if not m:
                    continue
                val = _extract_count_field(m.group(1).strip()) or 0
                low = str(label).lower()
                if not dom_likes and ("reaction" in low or "lượt thích" in low):
                    dom_likes = val
                elif not dom_comments and ("comment" in low or "bình luận" in low):
                    dom_comments = val
                elif not dom_shares and ("share" in low or "chia sẻ" in low):
                    dom_shares = val
            status = "liked" if any(_is_already_liked(b) for b in after_btns) else "clicked"
            out: Dict[str, Any] = {"channel_id": channel.channel_id, "reel_url": url, "status": status}
            if dom_likes or dom_comments or dom_shares:
                out.update({"likes": dom_likes, "comments": dom_comments, "shares": dom_shares})
            if frame_saved:
                out["frame_path"] = frame_saved
            return out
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


def like_reels_via_cdp(
    channels: Sequence[Any],
    reel_urls_by_channel: Dict[str, Sequence[str]],
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> List[Dict[str, Any]]:
    """Like each channel's target reel URLs in parallel across distinct profiles."""
    if not channels:
        return []

    def _run_channel(ch: Any) -> List[Dict[str, Any]]:
        urls = [str(u).strip() for u in (reel_urls_by_channel.get(ch.channel_id) or ()) if str(u).strip()]
        out: List[Dict[str, Any]] = []
        for idx, reel_url in enumerate(urls):
            if idx > 0:
                sleep_fn(1.5)
            res = like_reel_via_cdp(ch, reel_url, config, cdp_factory=cdp_factory, sleep_fn=sleep_fn)
            out.append(res)
            if res.get("status") in {"auth_required", "challenge_detected"}:
                break
        return out

    workers = max(1, min(config.max_workers, len(channels)))
    results: List[Dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for ch_results in ex.map(_run_channel, channels):
            results.extend(ch_results)
    return results
