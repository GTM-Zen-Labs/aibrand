"""Persistent, Facebook-safe multi-session AI vibe warmup runner for inflow_research."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import random
import signal
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Sequence

from loop.agent import decisions
from loop.viral_analyzer import runtime
from loop.viral_analyzer.research.inflow.collect import collect_channel_inflow
from loop.viral_analyzer.research.inflow.config import (
    ChannelSpec,
    InflowConfig,
    load_channels_config,
)
from loop.viral_analyzer.research.inflow.interactions import (
    follow_page_on_channel,
    like_reel_on_channel,
)

VIBE_CRITERIA = [
    "Completely off-vibe (unrelated entertainment, drama, comedy, sports, politics, or generic spam).",
    "Loosely adjacent or vague mention without real relevance to the target niche.",
    "Relevant content, tips, showcase, or creator fitting the target niche.",
    "Strong direct match: core products, practical tutorials, workflows, or peer sellers in the target niche.",
]

_CHALLENGE_STATUSES = {"auth_required", "challenge_detected"}


@dataclass(frozen=True)
class WarmupConfig:
    """Rate-limited, Facebook-safe warmup parameters for multi-hour persistent runs."""

    duration_hours: float = 8.0
    reels_per_session: int = 20
    min_dwell_sec: float = 3.5
    max_dwell_sec: float = 7.0
    min_interval_min: float = 55.0
    max_interval_min: float = 85.0
    action_min_jitter_sec: float = 4.0
    action_max_jitter_sec: float = 9.0
    like_threshold: float = 1.5
    follow_threshold: float = 2.1
    min_follow_likes: int = 100
    capture_frames: bool = True
    capture_at_sec: float = 3.0
    vibe: str = ""
    quiet_hours: str = ""
    dry_run: bool = False


def _quiet_sleep_seconds(now_ts: float, quiet_hours: str) -> float:
    """Return seconds until quiet hours end in local time, or 0.0 when active."""
    raw = (quiet_hours or "").strip()
    if not raw or "-" not in raw:
        return 0.0
    try:
        start_h, end_h = (int(p.strip()) for p in raw.split("-", 1))
    except ValueError:
        return 0.0
    if not (0 <= start_h <= 23 and 0 <= end_h <= 23) or start_h == end_h:
        return 0.0

    local_now = datetime.fromtimestamp(now_ts).astimezone()
    in_quiet = (
        start_h <= local_now.hour < end_h
        if start_h < end_h
        else (local_now.hour >= start_h or local_now.hour < end_h)
    )
    if not in_quiet:
        return 0.0

    wake = local_now.replace(hour=end_h, minute=0, second=0, microsecond=0)
    if wake <= local_now:
        wake += timedelta(days=1)
    return max(0.0, (wake - local_now).total_seconds())


def score_reels_vibe(
    reels: Sequence[Dict[str, Any]],
    vibe_description: str,
    *,
    api_key: Optional[str] = None,
    decision_fn: Optional[Callable[..., Dict[str, Any]]] = None,
    timeout: float = 90.0,
) -> List[Dict[str, Any]]:
    """Score reels (0-3) against `vibe_description` via Gemini Decisions API."""
    if not reels:
        return []
    items = [
        {
            "id": str(idx),
            "caption": str(r.get("caption") or r.get("title") or "").replace("\n", " ").strip()[:240],
            "creator": str(r.get("author_name") or r.get("author_handle") or "").strip()[:100],
            "handle": str(r.get("author_handle") or "").strip()[:80],
            "audio": str(r.get("audio_title") or "").strip()[:80],
        }
        for idx, r in enumerate(reels)
    ]
    questions = {
        str(idx): {
            "type": "score",
            "instructions": (
                f"How well does reel id `{idx}` match this target vibe: {vibe_description}? "
                "Judge strictly on actual caption/creator meaning, ignoring generic hashtag stuffing."
            ),
            "criteria": VIBE_CRITERIA,
        }
        for idx in range(len(items))
    }
    fn = decision_fn or decisions.system_one
    answers = fn(
        {"target_vibe": vibe_description, "reels": items},
        questions,
        timeout=timeout,
        api_key=api_key,
    )
    scored: List[Dict[str, Any]] = []
    for idx, r in enumerate(reels):
        ans = answers.get(str(idx))
        score = float(ans.get("score")) if isinstance(ans, dict) and ans.get("score") is not None else -1.0
        scored.append({
            "video_id": str(r.get("video_id") or r.get("url") or r.get("reel_url") or ""),
            "url": str(r.get("url") or r.get("reel_url") or ""),
            "author_handle": str(r.get("author_handle") or ""),
            "author_name": str(r.get("author_name") or ""),
            "author_url": str(r.get("author_url") or ""),
            "caption": str(r.get("caption") or r.get("title") or "").replace("\n", " ").strip()[:200],
            "likes": int(r.get("likes") or r.get("like_count") or 0),
            "comments": int(r.get("comments") or r.get("comment_count") or 0),
            "shares": int(r.get("shares") or r.get("share_count") or 0),
            "score": round(score, 2),
        })
    return scored


def render_warmup_markdown(state: Dict[str, Any]) -> str:
    """Render a table-first Markdown report of a warmup run."""
    sessions = state.get("sessions") or []
    liked = state.get("liked") or []
    followed = state.get("followed") or []
    off_topic = state.get("off_topic") or []

    total_scanned = sum(int(s.get("scanned") or 0) for s in sessions)
    total_right = sum(int(s.get("right_vibe") or 0) for s in sessions)
    total_off = sum(int(s.get("off_topic") or 0) for s in sessions)
    purity = f"{(total_right / total_scanned) * 100:.1f}%" if total_scanned > 0 else "-"

    started = float(state.get("started_epoch") or 0.0)
    updated = float(state.get("updated_epoch") or started)
    elapsed_h = max(0.0, (updated - started) / 3600.0)
    target_h = float(state.get("duration_hours") or 0.0)
    status = "completed" if state.get("completed") else (state.get("halted_reason") or "running")
    activity = state.get("current_activity") or {}
    act_parts = [str(activity.get("phase") or status)]
    if activity.get("detail"):
        act_parts.append(str(activity["detail"]))
    if activity.get("next_session_at"):
        act_parts.append(f"next={activity['next_session_at']}")
    activity_str = " | ".join(act_parts)

    lines = [
        "# Inflow Warmup Report",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Channel | `{state.get('channel_id', '')}` (`{state.get('handle', '')}` / `{state.get('topic', '')}`) |",
        f"| Target vibe | {state.get('vibe', '')} |",
        f"| Status | `{status}` |",
        f"| Current activity | `{activity_str}` |",
        f"| Elapsed / Target | `{elapsed_h:.2f}h` / `{target_h:.2f}h` |",
        f"| Sessions completed | {len(sessions)} |",
        f"| Scanned / Right-vibe / Off-topic | {total_scanned} / {total_right} / {total_off} ({purity}) |",
        f"| Liked / Followed | {len(liked)} / {len(followed)} |",
        "",
        "## Sessions",
        "",
        "| # | Timestamp | Scanned | Right-vibe | Off-topic | Purity | Likes | Follows |",
        "|---:|---|---:|---:|---:|---:|---:|---:|",
    ]
    for s in sessions:
        lines.append(
            f"| {s['session_num']} | {s['timestamp']} | {s['scanned']} | {s['right_vibe']} | "
            f"{s['off_topic']} | {s['purity_pct']:.1f}% | {s['likes_done']} | {s['follows_done']} |"
        )

    lines.extend([
        "",
        "## Liked Contents",
        "",
        "| Session | Score | Author | Caption | Status | URL |",
        "|---:|---:|---|---|---|---|",
    ])
    for it in liked:
        cap = str(it.get("caption") or "").replace("|", "/").replace("\n", " ")[:100]
        lines.append(
            f"| {it.get('session_num', '-')} | {it.get('score', '-')} | `{it.get('author_handle') or '-'}` | "
            f"{cap} | `{it.get('status', '-')}` | {it.get('url', '')} |"
        )

    lines.extend([
        "",
        "## Followed Pages",
        "",
        "| Session | Score | Author | Status | URL |",
        "|---:|---:|---|---|---|",
    ])
    for it in followed:
        lines.append(
            f"| {it.get('session_num', '-')} | {it.get('score', '-')} | `{it.get('author_handle') or '-'}` | "
            f"`{it.get('status', '-')}` | {it.get('author_url', '')} |"
        )

    lines.extend([
        "",
        "## Off-Topic / Rejected Content (top 30)",
        "",
        "| Session | Score | Author | Caption | URL |",
        "|---:|---:|---|---|---|",
    ])
    for it in off_topic[:30]:
        cap = str(it.get("caption") or "").replace("|", "/").replace("\n", " ")[:100]
        lines.append(
            f"| {it.get('session_num', '-')} | {it.get('score', '-')} | `{it.get('author_handle') or '-'}` | "
            f"{cap} | {it.get('url', '')} |"
        )

    return "\n".join(lines) + "\n"


def _append_event(run_dir: Path, now_ts: float, event: str, **fields: Any) -> None:
    record = {
        "ts": datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat(),
        "event": event,
        **fields,
    }
    with (run_dir / "events.jsonl").open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")


def _persist_state(run_dir: Path, state: Dict[str, Any], now_ts: float) -> None:
    state["updated_epoch"] = round(now_ts, 2)
    state["updated_at"] = datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat()
    runtime.atomic_write_json(run_dir / "state.json", state)
    runtime.atomic_write_json(run_dir / "report.json", state)
    md = render_warmup_markdown(state)
    runtime.atomic_write_text(run_dir / "report.md", md)
    runtime.atomic_write_text(run_dir.parent / "latest_report.md", md)


def _sleep_interruptible(
    seconds: float,
    *,
    sleep_fn: Callable[[float], None],
    stop_flag: Dict[str, bool],
    chunk_sec: float = 5.0,
) -> None:
    remaining = max(0.0, float(seconds))
    while remaining > 0.0 and not stop_flag["stop"]:
        step = min(chunk_sec, remaining)
        sleep_fn(step)
        remaining -= step


def run_warmup(
    channel: ChannelSpec,
    cfg: WarmupConfig,
    *,
    run_dir: Path,
    collector_fn: Optional[Callable[..., Dict[str, Any]]] = None,
    decision_fn: Optional[Callable[..., Dict[str, Any]]] = None,
    like_fn: Optional[Callable[..., Dict[str, Any]]] = None,
    follow_fn: Optional[Callable[..., Dict[str, Any]]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.time,
    rng: Optional[random.Random] = None,
) -> Dict[str, Any]:
    """Run persistent multi-session live warmup with strict rate limits and resume support."""
    run_path = Path(run_dir)
    run_path.mkdir(parents=True, exist_ok=True)
    state_path = run_path / "state.json"
    gen = rng or random.Random()
    vibe_desc = (cfg.vibe or channel.vibe or channel.topic).strip()
    now_ts = clock_fn()

    if state_path.exists():
        state = json.loads(state_path.read_text(encoding="utf-8"))
    else:
        state = {
            "channel_id": channel.channel_id,
            "handle": channel.handle,
            "topic": channel.topic,
            "vibe": vibe_desc,
            "duration_hours": cfg.duration_hours,
            "started_epoch": round(now_ts, 2),
            "started_at": datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat(),
            "deadline_epoch": round(now_ts + max(0.0, cfg.duration_hours) * 3600.0, 2),
            "updated_epoch": round(now_ts, 2),
            "updated_at": datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat(),
            "completed": False,
            "halted_reason": None,
            "consecutive_errors": 0,
            "current_activity": {"phase": "starting", "detail": "", "next_session_at": None},
            "sessions": [],
            "liked": [],
            "followed": [],
            "off_topic": [],
            "seen_liked_urls": [],
            "seen_followed_urls": [],
            "seen_off_topic_ids": [],
        }
        _persist_state(run_path, state, now_ts)

    if state.get("completed") or state.get("halted_reason"):
        _persist_state(run_path, state, clock_fn())
        return state

    stop_flag = {"stop": False}
    prev_handlers: Dict[int, Any] = {}

    def _handle_stop(_signum: int, _frame: Any) -> None:
        stop_flag["stop"] = True

    try:
        for sig in (signal.SIGTERM, signal.SIGINT):
            prev_handlers[sig] = signal.signal(sig, _handle_stop)
    except ValueError:
        # Running outside the main thread (e.g., unit tests in worker threads).
        prev_handlers = {}

    collect_impl = collector_fn or collect_channel_inflow
    like_impl = like_fn or like_reel_on_channel
    follow_impl = follow_fn or follow_page_on_channel
    seed_follows = {u.rstrip("/").lower() for u in (channel.follow_pages or ())}
    deadline_epoch = float(state["deadline_epoch"])

    scan_cfg = InflowConfig(
        channels=[channel],
        target_reels=max(1, cfg.reels_per_session),
        max_workers=1,
        min_dwell_sec=max(0.2, cfg.min_dwell_sec),
        max_dwell_sec=max(cfg.min_dwell_sec, cfg.max_dwell_sec),
    )
    interact_cfg = InflowConfig(channels=[channel], max_workers=1)

    try:
        while not stop_flag["stop"] and clock_fn() < deadline_epoch:
            q_sec = _quiet_sleep_seconds(clock_fn(), cfg.quiet_hours)
            if q_sec > 0.0:
                now_q = clock_fn()
                remaining_q = deadline_epoch - now_q
                if remaining_q <= 0.0:
                    break
                wait_q = min(remaining_q, q_sec)
                next_q = datetime.fromtimestamp(now_q + wait_q).astimezone().isoformat()
                state["current_activity"] = {
                    "phase": "quiet_sleep",
                    "detail": f"quiet hours {cfg.quiet_hours}",
                    "next_session_at": next_q,
                }
                _persist_state(run_path, state, now_q)
                _append_event(run_path, now_q, "sleep", reason="quiet_hours", wait_min=round(wait_q / 60.0, 1), next_session_at=next_q)
                print(f"[warmup] Quiet hours {cfg.quiet_hours}; sleeping {wait_q/60.0:.1f} min until {next_q}...", flush=True)
                _sleep_interruptible(wait_q, sleep_fn=sleep_fn, stop_flag=stop_flag)
                continue

            session_num = len(state["sessions"]) + 1
            now_s = clock_fn()
            session_ts = datetime.fromtimestamp(now_s, tz=timezone.utc).isoformat()
            state["current_activity"] = {
                "phase": "scanning",
                "detail": f"session {session_num}: scanning up to {cfg.reels_per_session} reels",
                "next_session_at": None,
            }
            _persist_state(run_path, state, now_s)
            _append_event(run_path, now_s, "session_start", session_num=session_num, target_reels=cfg.reels_per_session)
            print(f"[warmup] session={session_num} channel={channel.channel_id} scanning {cfg.reels_per_session} reels...", flush=True)

            capture = collect_impl(channel, scan_cfg, run_dir=run_path / f"session_{session_num:02d}")
            scan_status = str(capture.get("status") or "unknown")
            if scan_status != "ok":
                halt_ts = clock_fn()
                scan_err = str(capture.get("error") or "")
                if scan_status in _CHALLENGE_STATUSES:
                    state["halted_reason"] = f"scan_{scan_status}"
                    state["current_activity"] = {"phase": "halted", "detail": state["halted_reason"], "next_session_at": None}
                    _persist_state(run_path, state, halt_ts)
                    _append_event(run_path, halt_ts, "halt", session_num=session_num, reason=state["halted_reason"], error=scan_err)
                    print(f"[warmup] halted: {state['halted_reason']}", flush=True)
                    break

                consec = int(state.get("consecutive_errors") or 0) + 1
                state["consecutive_errors"] = consec
                _append_event(
                    run_path,
                    halt_ts,
                    "scan_error",
                    session_num=session_num,
                    status=scan_status,
                    error=scan_err,
                    consecutive_errors=consec,
                )
                print(f"[warmup] transient scan error ({consec}/3): {scan_status} ({scan_err})", flush=True)
                if consec >= 3:
                    state["halted_reason"] = f"scan_{scan_status}"
                    state["current_activity"] = {"phase": "halted", "detail": state["halted_reason"], "next_session_at": None}
                    _persist_state(run_path, state, halt_ts)
                    _append_event(run_path, halt_ts, "halt", session_num=session_num, reason=state["halted_reason"], error=scan_err)
                    print(f"[warmup] halted after 3 consecutive scan errors: {state['halted_reason']}", flush=True)
                    break

                remaining_r = deadline_epoch - halt_ts
                if remaining_r <= 0.0:
                    break
                retry_wait = min(remaining_r, 120.0)
                next_r = datetime.fromtimestamp(halt_ts + retry_wait).astimezone().isoformat()
                state["current_activity"] = {
                    "phase": "retry_wait",
                    "detail": f"transient {scan_status}: {scan_err}",
                    "next_session_at": next_r,
                }
                _persist_state(run_path, state, halt_ts)
                _sleep_interruptible(retry_wait, sleep_fn=sleep_fn, stop_flag=stop_flag)
                continue

            state["consecutive_errors"] = 0

            raw_reels = [r for r in (capture.get("reels") or []) if isinstance(r, dict)]
            scored = score_reels_vibe(raw_reels, vibe_desc, decision_fn=decision_fn)
            right_vibe = sorted(
                [s for s in scored if s["score"] >= cfg.like_threshold and s["url"]],
                key=lambda x: (-x["score"], -x["likes"]),
            )
            wrong_vibe = [s for s in scored if 0.0 <= s["score"] < cfg.like_threshold]

            seen_off = set(state.get("seen_off_topic_ids") or [])
            act_ts = clock_fn()
            for item in wrong_vibe:
                key = item["video_id"] or item["url"]
                if key and key not in seen_off:
                    seen_off.add(key)
                    state["off_topic"].append({"session_num": session_num, **item})
                    _append_event(
                        run_path,
                        act_ts,
                        "off_topic",
                        session_num=session_num,
                        score=item["score"],
                        author_handle=item["author_handle"],
                        caption=item["caption"][:100],
                        url=item["url"],
                    )
                    print(
                        f"[warmup]   OFF-TOPIC score={item['score']} author={item['author_handle'] or '-'} "
                        f"caption={item['caption'][:80]}",
                        flush=True,
                    )
            state["seen_off_topic_ids"] = sorted(seen_off)
            state["current_activity"] = {
                "phase": "acting",
                "detail": f"session {session_num}: {len(right_vibe)} right-vibe, {len(wrong_vibe)} off-topic",
                "next_session_at": None,
            }
            _persist_state(run_path, state, act_ts)

            likes_done = 0
            follows_done = 0
            seen_liked = set(state.get("seen_liked_urls") or [])
            seen_followed = set(state.get("seen_followed_urls") or [])

            if not cfg.dry_run:
                for item in right_vibe:
                    if stop_flag["stop"]:
                        break
                    norm_url = item["url"].rstrip("/").lower()
                    if not norm_url or norm_url in seen_liked:
                        continue
                    vid_slug = (item.get("video_id") or "").strip().split("/")[-1] or f"s{session_num}_{likes_done + 1}"
                    frame_target = (run_path / "frames" / f"{vid_slug}.jpg") if cfg.capture_frames else None
                    if like_fn is None and frame_target is not None:
                        res = like_impl(
                            channel,
                            item["url"],
                            interact_cfg,
                            capture_frame_path=frame_target,
                            capture_at_sec=cfg.capture_at_sec,
                        )
                    else:
                        res = like_impl(channel, item["url"], interact_cfg)
                    status = str(res.get("status") or "unknown")
                    item["likes"] = max(int(item.get("likes") or 0), int(res.get("likes") or 0))
                    harvested_comments = res.get("user_comments") or []
                    item["comments"] = max(
                        int(item.get("comments") or 0),
                        int(res.get("comments") or 0),
                        len(harvested_comments),
                    )
                    item["shares"] = max(int(item.get("shares") or 0), int(res.get("shares") or 0))
                    entry = {
                        "session_num": session_num,
                        "url": item["url"],
                        "author_handle": item["author_handle"],
                        "caption": item["caption"][:120],
                        "likes": item["likes"],
                        "comments": item["comments"],
                        "shares": item["shares"],
                        "score": item["score"],
                        "status": status,
                        "frame_path": res.get("frame_path"),
                        "user_comments": harvested_comments,
                        "error": res.get("error"),
                    }
                    state["liked"].append(entry)
                    seen_liked.add(norm_url)
                    state["seen_liked_urls"] = sorted(seen_liked)
                    likes_done += 1
                    ev_ts = clock_fn()
                    state["current_activity"] = {
                        "phase": "liking",
                        "detail": f"session {session_num}: liked {item['url']} ({status})",
                        "next_session_at": None,
                    }
                    _persist_state(run_path, state, ev_ts)
                    _append_event(run_path, ev_ts, "like", **entry)
                    print(f"[warmup]   LIKE score={item['score']} status={status} {item['url']}", flush=True)
                    if status in _CHALLENGE_STATUSES:
                        state["halted_reason"] = status
                        state["current_activity"] = {"phase": "halted", "detail": status, "next_session_at": None}
                        _persist_state(run_path, state, ev_ts)
                        _append_event(run_path, ev_ts, "halt", session_num=session_num, reason=status)
                        break
                    _sleep_interruptible(
                        gen.uniform(cfg.action_min_jitter_sec, cfg.action_max_jitter_sec),
                        sleep_fn=sleep_fn,
                        stop_flag=stop_flag,
                    )
                state["seen_liked_urls"] = sorted(seen_liked)

                if not state.get("halted_reason") and not stop_flag["stop"]:
                    for item in right_vibe:
                        if stop_flag["stop"]:
                            break
                        if item["score"] < cfg.follow_threshold:
                            continue
                        if int(item.get("likes") or 0) <= cfg.min_follow_likes:
                            continue
                        author_url = item["author_url"].strip()
                        norm_author = author_url.rstrip("/").lower()
                        if not norm_author or norm_author in seed_follows or norm_author in seen_followed:
                            continue
                        res = follow_impl(channel, author_url, interact_cfg)
                        status = str(res.get("status") or "unknown")
                        entry = {
                            "session_num": session_num,
                            "author_handle": item["author_handle"],
                            "author_url": author_url,
                            "score": item["score"],
                            "status": status,
                            "error": res.get("error"),
                        }
                        state["followed"].append(entry)
                        seen_followed.add(norm_author)
                        state["seen_followed_urls"] = sorted(seen_followed)
                        follows_done += 1
                        ev_ts = clock_fn()
                        state["current_activity"] = {
                            "phase": "following",
                            "detail": f"session {session_num}: followed {author_url} ({status})",
                            "next_session_at": None,
                        }
                        _persist_state(run_path, state, ev_ts)
                        _append_event(run_path, ev_ts, "follow", **entry)
                        print(f"[warmup]   FOLLOW score={item['score']} status={status} {author_url}", flush=True)
                        if status in _CHALLENGE_STATUSES:
                            state["halted_reason"] = status
                            state["current_activity"] = {"phase": "halted", "detail": status, "next_session_at": None}
                            _persist_state(run_path, state, ev_ts)
                            _append_event(run_path, ev_ts, "halt", session_num=session_num, reason=status)
                            break
                        _sleep_interruptible(
                            gen.uniform(cfg.action_min_jitter_sec, cfg.action_max_jitter_sec),
                            sleep_fn=sleep_fn,
                            stop_flag=stop_flag,
                        )
                    state["seen_followed_urls"] = sorted(seen_followed)

            scanned_n = len(scored)
            right_n = len(right_vibe)
            purity_pct = round((right_n / scanned_n) * 100.0, 2) if scanned_n > 0 else 0.0
            state["sessions"].append({
                "session_num": session_num,
                "timestamp": session_ts,
                "scanned": scanned_n,
                "right_vibe": right_n,
                "off_topic": len(wrong_vibe),
                "purity_pct": purity_pct,
                "likes_done": likes_done,
                "follows_done": follows_done,
            })

            if state.get("halted_reason") or stop_flag["stop"]:
                _persist_state(run_path, state, clock_fn())
                break

            now_after = clock_fn()
            remaining_sec = deadline_epoch - now_after
            if remaining_sec <= 0.0:
                _persist_state(run_path, state, now_after)
                break
            wait_sec = min(remaining_sec, gen.uniform(cfg.min_interval_min, cfg.max_interval_min) * 60.0)
            next_at = datetime.fromtimestamp(now_after + wait_sec).astimezone().isoformat()
            state["current_activity"] = {
                "phase": "sleeping",
                "detail": f"after session {session_num} (purity={purity_pct:.1f}%)",
                "next_session_at": next_at,
            }
            _persist_state(run_path, state, now_after)
            _append_event(run_path, now_after, "sleep", session_num=session_num, wait_min=round(wait_sec / 60.0, 1), next_session_at=next_at)
            print(f"[warmup] session={session_num} done (purity={purity_pct:.1f}%). Sleeping {wait_sec/60.0:.1f} min...", flush=True)
            _sleep_interruptible(wait_sec, sleep_fn=sleep_fn, stop_flag=stop_flag)

        end_ts = clock_fn()
        if not state.get("halted_reason") and not stop_flag["stop"] and end_ts >= deadline_epoch:
            state["completed"] = True
            state["current_activity"] = {
                "phase": "completed",
                "detail": f"{len(state['sessions'])} sessions done",
                "next_session_at": None,
            }
            _append_event(run_path, end_ts, "complete", sessions=len(state["sessions"]), liked=len(state["liked"]), followed=len(state["followed"]), off_topic=len(state["off_topic"]))
        _persist_state(run_path, state, end_ts)
    finally:
        for sig, prev in prev_handlers.items():
            try:
                signal.signal(sig, prev)
            except ValueError:
                pass
    return state


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m loop.viral_analyzer.research.inflow.warmup",
        description="Run persistent, rate-limited AI vibe warmup interactions for a Facebook channel.",
    )
    parser.add_argument("--channels", type=Path, required=True, help="Path to channels JSON config")
    parser.add_argument("--channel-id", default="", help="Target channel_id from channels JSON")
    parser.add_argument("--topic", default="", help="Fallback filter if --channel-id is omitted")
    parser.add_argument("--vibe", default="", help="Target vibe description for Gemini Decisions scoring")
    parser.add_argument("--duration-hours", type=float, default=8.0, help="Total warmup window in hours (default: 8)")
    parser.add_argument("--reels-per-session", type=int, default=20, help="Reels to scan per session (default: 20)")
    parser.add_argument("--min-dwell", type=float, default=3.5, help="Min seconds dwell per reel (default: 3.5)")
    parser.add_argument("--max-dwell", type=float, default=7.0, help="Max seconds dwell per reel (default: 7.0)")
    parser.add_argument("--min-interval-min", type=float, default=55.0, help="Min minutes between sessions (default: 55)")
    parser.add_argument("--max-interval-min", type=float, default=85.0, help="Max minutes between sessions (default: 85)")
    parser.add_argument("--like-threshold", type=float, default=1.5, help="Min AI score (0-3) to like (default: 1.5)")
    parser.add_argument("--follow-threshold", type=float, default=2.1, help="Min AI score (0-3) to follow (default: 2.1)")
    parser.add_argument("--min-follow-likes", type=int, default=100, help="Only follow creators whose reel has likes > N (default: 100)")
    parser.add_argument("--run-dir", type=Path, required=True, help="Directory for persistent state.json and reports")
    parser.add_argument("--quiet-hours", default="", help="Local quiet hours window START-END, e.g. 1-5")
    parser.add_argument("--dry-run", action="store_true", help="Scan & score without sending likes or follows")
    args = parser.parse_args(argv)

    channels = load_channels_config(args.channels)
    if args.channel_id:
        matches = [c for c in channels if c.channel_id == args.channel_id]
    elif args.topic:
        matches = [c for c in channels if c.topic == args.topic]
    else:
        matches = channels[:1]
    if not matches:
        parser.error("No matching channel found in --channels config.")

    cfg = WarmupConfig(
        duration_hours=max(0.01, args.duration_hours),
        reels_per_session=max(1, args.reels_per_session),
        min_dwell_sec=max(0.5, args.min_dwell),
        max_dwell_sec=max(args.min_dwell, args.max_dwell),
        min_interval_min=max(0.0, args.min_interval_min),
        max_interval_min=max(args.min_interval_min, args.max_interval_min),
        like_threshold=args.like_threshold,
        follow_threshold=args.follow_threshold,
        min_follow_likes=max(0, args.min_follow_likes),
        vibe=args.vibe,
        quiet_hours=args.quiet_hours,
        dry_run=bool(args.dry_run),
    )
    state = run_warmup(matches[0], cfg, run_dir=args.run_dir)
    print(
        json.dumps(
            {
                "channel_id": state["channel_id"],
                "completed": state["completed"],
                "halted_reason": state["halted_reason"],
                "sessions": len(state["sessions"]),
                "liked": len(state["liked"]),
                "followed": len(state["followed"]),
                "off_topic": len(state["off_topic"]),
                "report_md": str(args.run_dir / "report.md"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


__all__ = [
    "WarmupConfig",
    "VIBE_CRITERIA",
    "main",
    "render_warmup_markdown",
    "run_warmup",
    "score_reels_vibe",
]


if __name__ == "__main__":
    raise SystemExit(main())
