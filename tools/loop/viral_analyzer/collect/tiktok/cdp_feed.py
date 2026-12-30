"""TikTok web JSON/SSR parsing and Chrome CDP inflow feed collector."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
import threading
import time
from typing import Any, Callable, Dict, List, Optional

from loop.viral_analyzer import runtime
from loop.viral_analyzer.collect import cdp, normalize
from loop.viral_analyzer.utils import slugify

_HASHTAG_RE = re.compile(r"#([\w\u00C0-\u1EF9]+)")
_REEL_ID_RE = re.compile(r"/(?:video|photo)/(\d+)")

_PROFILE_LAST_RUN_AT: Dict[str, float] = {}
_PROFILE_LAST_RUN_LOCK = threading.Lock()


def _extract_hashtags(text: str) -> List[str]:
    seen = set()
    tags: List[str] = []
    for match in _HASHTAG_RE.finditer(text or ""):
        tag = match.group(1).lower()
        if tag and tag not in seen:
            seen.add(tag)
            tags.append(tag)
    return tags


def _parse_count(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val)
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        if any(ch in s.upper() for ch in ("K", "M", "B", "TR")):
            parsed = normalize.parse_compact_count(s)
            return parsed if parsed > 0 else None
        return normalize.parse_int(s) or None
    return None


def _looks_like_tiktok_item(node: Dict[str, Any]) -> bool:
    stats = node.get("stats")
    if isinstance(stats, dict) and any(k in stats for k in ("playCount", "diggCount")):
        return True
    statistics = node.get("statistics")
    if isinstance(statistics, dict) and any(k in statistics for k in ("play_count", "digg_count")):
        return True
    video = node.get("video")
    return (
        isinstance(video, dict)
        and ("playAddr" in video or "duration" in video)
        and bool(node.get("id") or node.get("aweme_id"))
    )


def _merge_record(existing: Dict[str, Any], incoming: Dict[str, Any]) -> Dict[str, Any]:
    merged = dict(existing)
    for key in ("caption", "author_name", "author_handle", "author_url", "audio_title", "creation_time"):
        if not merged.get(key) and incoming.get(key):
            merged[key] = incoming[key]
    if merged.get("author_followers") is None and incoming.get("author_followers") is not None:
        merged["author_followers"] = incoming["author_followers"]
    if merged.get("duration_sec") is None and incoming.get("duration_sec") is not None:
        merged["duration_sec"] = incoming["duration_sec"]
    for metric in ("views", "likes", "comments", "shares"):
        merged[metric] = max(int(merged.get(metric) or 0), int(incoming.get(metric) or 0))
    if incoming.get("hashtags"):
        seen = set(merged.get("hashtags") or [])
        merged["hashtags"] = list(merged.get("hashtags") or []) + [
            t for t in incoming["hashtags"] if t not in seen
        ]
    if existing.get("source") == "dom" and incoming.get("source") == "graphql":
        merged["source"] = "graphql"
    return merged


def extract_videos_from_payload(raw_text: str) -> List[Dict[str, Any]]:
    """Parse TikTok web JSON / SSR / NDJSON payloads into normalized video dicts."""
    from loop.viral_analyzer.collect.platforms import default_profile_url, fallback_video_url

    if not raw_text or not raw_text.strip():
        return []

    parsed_roots: List[Any] = []
    cleaned = raw_text.lstrip()
    try:
        parsed_roots.append(json.loads(cleaned))
    except json.JSONDecodeError:
        for line in cleaned.splitlines():
            line_s = line.strip()
            if not line_s:
                continue
            try:
                parsed_roots.append(json.loads(line_s))
            except json.JSONDecodeError:
                continue

    by_id: Dict[str, Dict[str, Any]] = {}
    order: List[str] = []

    def _record(item: Dict[str, Any]) -> None:
        vid = item["video_id"]
        if vid in by_id:
            by_id[vid] = _merge_record(by_id[vid], item)
        else:
            by_id[vid] = item
            order.append(vid)

    def _walk(obj: Any) -> None:
        if isinstance(obj, list):
            for el in obj:
                _walk(el)
            return
        if not isinstance(obj, dict):
            return

        if _looks_like_tiktok_item(obj):
            raw_id = str(obj.get("aweme_id") or obj.get("video_id") or obj.get("id") or "").strip()
            author_obj = obj.get("author") if isinstance(obj.get("author"), dict) else {}
            author_handle = str(
                author_obj.get("uniqueId") or author_obj.get("unique_id") or author_obj.get("username") or ""
            ).strip().lstrip("@")
            author_name = str(author_obj.get("nickname") or author_obj.get("name") or author_handle).strip()
            author_url = default_profile_url("tiktok", author_handle) if author_handle else ""

            author_followers: Optional[int] = None
            for stats_key in ("authorStats", "authorStatsV2"):
                astats = obj.get(stats_key)
                if isinstance(astats, dict):
                    author_followers = _parse_count(astats.get("followerCount") or astats.get("follower_count"))
                    if author_followers is not None:
                        break
            if author_followers is None:
                author_followers = _parse_count(
                    author_obj.get("followerCount") or author_obj.get("follower_count")
                )

            url = fallback_video_url("tiktok", raw_id, author_handle) if raw_id else ""
            if raw_id and url:
                caption = ""
                for key in ("desc", "caption", "title", "description"):
                    val = obj.get(key)
                    if isinstance(val, str) and val.strip():
                        caption = val.strip()
                        break

                music_obj = obj.get("music") if isinstance(obj.get("music"), dict) else {}
                audio_title = str(music_obj.get("title") or "").strip()

                hashtags = _extract_hashtags(caption)
                seen_tags = set(hashtags)
                for ch_item in obj.get("challenges") or []:
                    if isinstance(ch_item, dict):
                        tag = str(ch_item.get("title") or "").strip().lstrip("#").lower()
                        if tag and tag not in seen_tags:
                            seen_tags.add(tag)
                            hashtags.append(tag)

                stats_obj = obj.get("stats") or obj.get("statsV2") or obj.get("statistics") or {}
                stats = stats_obj if isinstance(stats_obj, dict) else {}
                views = _parse_count(stats.get("playCount"))
                if views is None:
                    views = _parse_count(stats.get("play_count"))
                likes = _parse_count(stats.get("diggCount"))
                if likes is None:
                    likes = _parse_count(stats.get("digg_count"))
                comments = _parse_count(stats.get("commentCount"))
                if comments is None:
                    comments = _parse_count(stats.get("comment_count"))
                shares = _parse_count(stats.get("shareCount"))
                if shares is None:
                    shares = _parse_count(stats.get("share_count"))

                video_obj = obj.get("video") if isinstance(obj.get("video"), dict) else {}
                dur = video_obj.get("duration")
                duration_sec = round(float(dur), 2) if isinstance(dur, (int, float)) else None

                _record({
                    "video_id": raw_id,
                    "url": url,
                    "platform": "tiktok",
                    "caption": caption,
                    "author_name": author_name,
                    "author_handle": author_handle,
                    "author_url": author_url,
                    "author_followers": author_followers,
                    "audio_title": audio_title,
                    "hashtags": hashtags,
                    "views": views or 0,
                    "likes": likes or 0,
                    "comments": comments or 0,
                    "shares": shares or 0,
                    "creation_time": obj.get("createTime") or obj.get("create_time"),
                    "duration_sec": duration_sec,
                    "source": "graphql",
                })

        for val in obj.values():
            if isinstance(val, (dict, list)):
                _walk(val)

    for root in parsed_roots:
        _walk(root)
    return [by_id[vid] for vid in order]


def _dom_snapshot(client: Any) -> Dict[str, Any]:
    expr = (
        "(() => ({"
        "url: location.href,"
        "title: document.title || '',"
        "bodyText: (document.body && document.body.innerText ? document.body.innerText.slice(0, 1500) : '')"
        "}))()"
    )
    res = client.call("Runtime.evaluate", {"expression": expr, "returnByValue": True})
    val = (res.get("result") or {}).get("value")
    return val if isinstance(val, dict) else {}


def fetch_inflow_via_cdp(
    channel: Any,
    config: Any,
    *,
    run_dir: Optional[Path] = None,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> Dict[str, Any]:
    """Scan up to `config.target_reels` TikTok videos for one channel with per-profile lock."""
    from loop.viral_analyzer.collect.platforms import canonicalize_reel_url

    profile_key = channel.profile_key
    scanned_at = datetime.now(timezone.utc).isoformat()
    reels_by_id: Dict[str, Dict[str, Any]] = {}
    status = "ok"
    error_msg: Optional[str] = None
    spawned_proc: Optional[subprocess.Popen[bytes]] = None
    client: Optional[Any] = None

    with runtime.SINGLE_FLIGHT.acquire(f"inflow_profile:{profile_key}"):
        with _PROFILE_LAST_RUN_LOCK:
            prev_ts = _PROFILE_LAST_RUN_AT.get(profile_key)
        if prev_ts is not None and config.channel_cooldown_sec > 0:
            remaining = config.channel_cooldown_sec - (time.monotonic() - prev_ts)
            if remaining > 0:
                sleep_fn(remaining)

        try:
            if cdp_factory is not None:
                ws_url = channel.cdp_url or f"ws://127.0.0.1:{channel.cdp_port or 9224}/devtools/page/mock"
                client = cdp_factory(ws_url)
            else:
                ws_url, spawned_proc = cdp.ensure_browser(channel, config)
                client = cdp.CDPClient(ws_url, timeout=15.0)

            client.call("Page.enable")
            client.call("Network.enable")
            client.call("Runtime.enable")
            client.call("Page.navigate", {"url": channel.resolved_feed_url}, timeout=25.0)
            sleep_fn(max(3.0, config.min_dwell_sec))

            if config.pause_before_scan:
                input(f"[{channel.channel_id}] Verify login in browser, then press Enter to scan...")

            try:
                ssr_res = client.call(
                    "Runtime.evaluate",
                    {
                        "expression": (
                            "Array.from(document.querySelectorAll("
                            "'script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE, script[type=\"application/json\"]'"
                            "))"
                            ".map(s => s.textContent || '')"
                            ".filter(t => t.includes('itemList') || t.includes('ItemModule'))"
                        ),
                        "returnByValue": True,
                    },
                )
                for ssr_json in (ssr_res.get("result") or {}).get("value") or []:
                    for item in extract_videos_from_payload(str(ssr_json)):
                        vid = item["video_id"]
                        if vid in reels_by_id:
                            reels_by_id[vid] = _merge_record(reels_by_id[vid], item)
                        else:
                            item["position"] = len(reels_by_id) + 1
                            reels_by_id[vid] = item
            except Exception:
                pass

            request_urls: Dict[str, str] = {}
            stagnant = 0

            while len(reels_by_id) < config.target_reels and stagnant < config.max_stagnant_steps:
                events = client.poll_events(wait_sec=0.3) if hasattr(client, "poll_events") else client.drain_events()
                before_count = len(reels_by_id)

                for ev in events:
                    method = ev.get("method")
                    params = ev.get("params") or {}
                    if method == "Network.responseReceived":
                        resp = params.get("response") or {}
                        req_id = params.get("requestId")
                        url = str(resp.get("url") or "")
                        if req_id and (
                            "item_list" in url or "/api/search/" in url or "aweme" in url or "feed" in url
                        ):
                            request_urls[str(req_id)] = url
                    elif method == "Network.loadingFinished":
                        req_id = str(params.get("requestId") or "")
                        if req_id in request_urls:
                            try:
                                body_res = client.call("Network.getResponseBody", {"requestId": req_id})
                                body_text = body_res.get("body") or ""
                                if body_res.get("base64Encoded"):
                                    body_text = base64.b64decode(body_text).decode("utf-8", errors="replace")
                                for item in extract_videos_from_payload(body_text):
                                    vid = item["video_id"]
                                    if vid in reels_by_id:
                                        reels_by_id[vid] = _merge_record(reels_by_id[vid], item)
                                    else:
                                        item["position"] = len(reels_by_id) + 1
                                        reels_by_id[vid] = item
                            except Exception:
                                pass

                snap = _dom_snapshot(client)
                cur_url = str(snap.get("url") or "")
                challenge = cdp.detect_auth_or_challenge(cur_url, str(snap.get("bodyText") or ""))
                if challenge:
                    status = challenge
                    error_msg = f"Stopped safely on {challenge} at {cur_url}"
                    break

                canon = canonicalize_reel_url(cur_url, resolve_redirects=False)
                if canon and canon[1] == "tiktok":
                    dom_url = canon[0]
                    m = _REEL_ID_RE.search(dom_url)
                    dom_vid = m.group(1) if m else hashlib.sha256(dom_url.encode("utf-8")).hexdigest()[:12]
                    if dom_vid not in reels_by_id:
                        reels_by_id[dom_vid] = {
                            "video_id": dom_vid,
                            "url": dom_url,
                            "platform": "tiktok",
                            "caption": str(snap.get("title") or "").strip(),
                            "author_name": "",
                            "author_handle": "",
                            "author_url": "",
                            "author_followers": None,
                            "audio_title": "",
                            "hashtags": _extract_hashtags(str(snap.get("title") or "")),
                            "views": 0,
                            "likes": 0,
                            "comments": 0,
                            "shares": 0,
                            "creation_time": None,
                            "duration_sec": None,
                            "source": "dom",
                            "position": len(reels_by_id) + 1,
                        }

                if len(reels_by_id) >= config.target_reels:
                    break

                stagnant = 0 if len(reels_by_id) > before_count else (stagnant + 1)

                for key_type in ("keyDown", "keyUp"):
                    client.call(
                        "Input.dispatchKeyEvent",
                        {"type": key_type, "key": "ArrowDown", "code": "ArrowDown", "windowsVirtualKeyCode": 40},
                    )
                dwell = random.uniform(config.min_dwell_sec, max(config.min_dwell_sec, config.max_dwell_sec))
                sleep_fn(dwell)

        except Exception as exc:
            status = "error"
            error_msg = str(exc)
        finally:
            with _PROFILE_LAST_RUN_LOCK:
                _PROFILE_LAST_RUN_AT[profile_key] = time.monotonic()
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

    reels = list(reels_by_id.values())[: config.target_reels]
    capture = {
        "channel_id": channel.channel_id,
        "topic": channel.topic,
        "platform": channel.platform,
        "handle": channel.handle or channel.channel_id,
        "profile_key": profile_key,
        "status": status,
        "error": error_msg,
        "scanned_at": scanned_at,
        "reel_count": len(reels),
        "reels": reels,
    }
    if run_dir is not None:
        snap_path = Path(run_dir) / "snapshots" / f"{slugify(channel.channel_id)}.json"
        runtime.atomic_write_json(snap_path, capture)
    return capture
