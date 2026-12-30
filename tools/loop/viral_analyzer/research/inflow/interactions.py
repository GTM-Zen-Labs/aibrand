"""Browser CDP interaction facade (dispatches by channel.platform)."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time
from typing import Any, Callable, Dict, List, Optional, Sequence

from loop.viral_analyzer.collect.facebook import interactions as _fb_interactions
from loop.viral_analyzer.collect.tiktok import interactions as _tt_interactions
from loop.viral_analyzer.research.inflow.config import (
    InflowConfig,
    load_channels_config,
)


def _platform_interactions(channel: Any) -> Any:
    if str(getattr(channel, "platform", "facebook")).strip().lower() == "tiktok":
        return _tt_interactions
    return _fb_interactions


def follow_page_on_channel(
    channel: Any,
    target_url: str,
    config: Any,
    **kwargs: Any,
) -> Dict[str, Any]:
    return _platform_interactions(channel).follow_page_via_cdp(channel, target_url, config, **kwargs)


def like_reel_on_channel(
    channel: Any,
    reel_url: str,
    config: Any,
    **kwargs: Any,
) -> Dict[str, Any]:
    return _platform_interactions(channel).like_reel_via_cdp(channel, reel_url, config, **kwargs)


def follow_pages(
    channels: Sequence[Any],
    target_urls: Optional[Sequence[str]],
    config: Any,
    *,
    cdp_factory: Optional[Callable[[str], Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> List[Dict[str, Any]]:
    """Follow `target_urls` (or each channel's `follow_pages`) across channels."""
    explicit_urls = [str(u).strip() for u in (target_urls or ()) if str(u).strip()]
    if not channels:
        return []

    def _run_channel(ch: Any) -> List[Dict[str, Any]]:
        urls = explicit_urls or list(ch.follow_pages)
        out: List[Dict[str, Any]] = []
        for idx, target_url in enumerate(urls):
            if idx > 0:
                sleep_fn(1.5)
            res = follow_page_on_channel(ch, target_url, config, cdp_factory=cdp_factory, sleep_fn=sleep_fn)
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


def like_reels(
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
            res = like_reel_on_channel(ch, reel_url, config, cdp_factory=cdp_factory, sleep_fn=sleep_fn)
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


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m loop.viral_analyzer.research.inflow.interactions",
        description="Follow target pages or like reels across controlled inflow channels.",
    )
    parser.add_argument("--channels", type=Path, required=True, help="Path to channels JSON config")
    parser.add_argument("--topic", action="append", default=[], help="Filter channels by topic")
    parser.add_argument(
        "--follow",
        nargs="*",
        default=None,
        help="Optional page/profile URLs to follow on all channels (defaults to each channel's `follow_pages`)",
    )
    parser.add_argument(
        "--like",
        nargs="+",
        default=None,
        help="One or more reel URLs to like across all selected channels",
    )
    parser.add_argument("--workers", type=int, default=3, help="Parallel browser workers (default: 3)")
    parser.add_argument("--headless", action="store_true", help="Force headless Chrome")
    args = parser.parse_args(argv)

    channels = load_channels_config(args.channels)
    selected_topics = {t.strip() for raw in (args.topic or []) for t in str(raw).split(",") if t.strip()}
    if selected_topics:
        channels = [c for c in channels if c.topic in selected_topics]
        if not channels:
            parser.error(f"No channels matched --topic {sorted(selected_topics)}.")

    cfg = InflowConfig(
        channels=channels,
        max_workers=max(1, args.workers),
        headless=True if args.headless else None,
    )
    if args.like:
        results = like_reels(channels, {c.channel_id: args.like for c in channels}, cfg)
    else:
        results = follow_pages(channels, args.follow, cfg)
    print(json.dumps(results, ensure_ascii=False, indent=2))
    return 0


__all__ = [
    "follow_page_on_channel",
    "follow_pages",
    "like_reel_on_channel",
    "like_reels",
    "main",
]


if __name__ == "__main__":
    raise SystemExit(main())
