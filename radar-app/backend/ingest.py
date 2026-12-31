"""Feed payload parsing and PostgreSQL batch ingestion."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Sequence

from psycopg_pool import ConnectionPool

from .config import ensure_tools_path

ensure_tools_path()
from loop.viral_analyzer.collect.facebook.cdp_reels import extract_reels_from_graphql
from loop.viral_analyzer.collect.tiktok.cdp_feed import extract_videos_from_payload


def parse_batch(platform: str, raw_payloads: Sequence[Any], items: Sequence[Any]) -> List[Dict[str, Any]]:
    plat = (platform or "tiktok").strip().lower()
    by_url: Dict[str, Dict[str, Any]] = {}

    def _merge(rec: Dict[str, Any]) -> None:
        url = str(rec.get("url") or "").strip()
        if not url:
            return
        cur = by_url.get(url)
        normalized = {
            "url": url,
            "video_id": str(rec.get("video_id") or ""),
            "platform": str(rec.get("platform") or plat).strip().lower(),
            "author_handle": str(rec.get("author_handle") or "").strip().lstrip("@"),
            "author_name": str(rec.get("author_name") or "").strip(),
            "author_url": str(rec.get("author_url") or "").strip(),
            "author_followers": int(rec["author_followers"]) if rec.get("author_followers") is not None else None,
            "caption": str(rec.get("caption") or "").strip(),
            "views": max(0, int(rec.get("views") or 0)),
            "likes": max(0, int(rec.get("likes") or 0)),
            "comments": max(0, int(rec.get("comments") or 0)),
            "shares": max(0, int(rec.get("shares") or 0)),
            "duration_sec": float(rec["duration_sec"]) if rec.get("duration_sec") is not None else None,
            "audio_title": str(rec.get("audio_title") or "").strip(),
            "hashtags": list(rec.get("hashtags") or []) if isinstance(rec.get("hashtags"), list) else [],
            "published_at": str(rec.get("creation_time") or rec.get("published_at") or ""),
        }
        if cur is None:
            by_url[url] = normalized
            return
        for key in ("video_id", "author_handle", "author_name", "author_url", "caption", "audio_title", "published_at"):
            if not cur[key] and normalized[key]:
                cur[key] = normalized[key]
        if cur["author_followers"] is None and normalized["author_followers"] is not None:
            cur["author_followers"] = normalized["author_followers"]
        if cur["duration_sec"] is None and normalized["duration_sec"] is not None:
            cur["duration_sec"] = normalized["duration_sec"]
        for m in ("views", "likes", "comments", "shares"):
            cur[m] = max(cur[m], normalized[m])
        if normalized["hashtags"]:
            seen = set(cur["hashtags"])
            for tag in normalized["hashtags"]:
                if tag not in seen:
                    seen.add(tag)
                    cur["hashtags"].append(tag)

    for raw in raw_payloads:
        if not isinstance(raw, str) or not raw.strip():
            continue
        parsed = (
            extract_reels_from_graphql(raw, platform="facebook")
            if plat == "facebook"
            else extract_videos_from_payload(raw)
        )
        for rec in parsed:
            if isinstance(rec, dict):
                _merge(rec)

    for it in items:
        if isinstance(it, dict):
            _merge(it)

    return list(by_url.values())


def ingest_batch(
    pool: ConnectionPool,
    owner_uid: str,
    run_id: str,
    platform: str,
    raw_payloads: Sequence[Any],
    items: Sequence[Any],
) -> Dict[str, Any]:
    records = parse_batch(platform, raw_payloads, items)
    touched_creators: Dict[tuple[str, str], Dict[str, Any]] = {}

    with pool.connection() as conn:
        with conn.cursor() as cur:
            for r in records:
                cur.execute(
                    """
                    INSERT INTO posts (
                        owner_uid, url, video_id, platform, author_handle, author_name, author_url,
                        author_followers, caption, views, likes, comments, shares,
                        duration_sec, audio_title, hashtags, published_at,
                        first_seen_at, last_seen_at, last_run_id
                    ) VALUES (
                        %(owner_uid)s, %(url)s, %(video_id)s, %(platform)s, %(author_handle)s, %(author_name)s, %(author_url)s,
                        %(author_followers)s, %(caption)s, %(views)s, %(likes)s, %(comments)s, %(shares)s,
                        %(duration_sec)s, %(audio_title)s, %(hashtags)s::jsonb, %(published_at)s,
                        NOW(), NOW(), %(run_id)s
                    )
                    ON CONFLICT (owner_uid, url) DO UPDATE SET
                        video_id = CASE WHEN EXCLUDED.video_id <> '' THEN EXCLUDED.video_id ELSE posts.video_id END,
                        author_handle = CASE WHEN EXCLUDED.author_handle <> '' THEN EXCLUDED.author_handle ELSE posts.author_handle END,
                        author_name = CASE WHEN EXCLUDED.author_name <> '' THEN EXCLUDED.author_name ELSE posts.author_name END,
                        author_url = CASE WHEN EXCLUDED.author_url <> '' THEN EXCLUDED.author_url ELSE posts.author_url END,
                        author_followers = COALESCE(EXCLUDED.author_followers, posts.author_followers),
                        caption = CASE WHEN EXCLUDED.caption <> '' THEN EXCLUDED.caption ELSE posts.caption END,
                        views = GREATEST(posts.views, EXCLUDED.views),
                        likes = GREATEST(posts.likes, EXCLUDED.likes),
                        comments = GREATEST(posts.comments, EXCLUDED.comments),
                        shares = GREATEST(posts.shares, EXCLUDED.shares),
                        duration_sec = COALESCE(EXCLUDED.duration_sec, posts.duration_sec),
                        audio_title = CASE WHEN EXCLUDED.audio_title <> '' THEN EXCLUDED.audio_title ELSE posts.audio_title END,
                        hashtags = CASE WHEN jsonb_array_length(EXCLUDED.hashtags) > 0 THEN EXCLUDED.hashtags ELSE posts.hashtags END,
                        published_at = CASE WHEN EXCLUDED.published_at <> '' THEN EXCLUDED.published_at ELSE posts.published_at END,
                        last_seen_at = NOW(),
                        last_run_id = EXCLUDED.last_run_id
                    """,
                    {**r, "owner_uid": owner_uid, "hashtags": json.dumps(r["hashtags"]), "run_id": run_id},
                )
                if r["author_handle"]:
                    touched_creators[(r["platform"], r["author_handle"])] = r

            for (c_plat, c_handle), sample in touched_creators.items():
                cur.execute(
                    """
                    INSERT INTO creators (
                        owner_uid, platform, handle, name, profile_url, followers, post_count, median_views, updated_at
                    )
                    SELECT
                        %(owner_uid)s,
                        %(platform)s,
                        %(handle)s,
                        %(name)s,
                        %(profile_url)s,
                        %(followers)s,
                        COUNT(*)::int,
                        COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY views), 0)::double precision,
                        NOW()
                    FROM posts
                    WHERE owner_uid = %(owner_uid)s AND platform = %(platform)s AND author_handle = %(handle)s
                    ON CONFLICT (owner_uid, platform, handle) DO UPDATE SET
                        name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE creators.name END,
                        profile_url = CASE WHEN EXCLUDED.profile_url <> '' THEN EXCLUDED.profile_url ELSE creators.profile_url END,
                        followers = COALESCE(EXCLUDED.followers, creators.followers),
                        post_count = EXCLUDED.post_count,
                        median_views = EXCLUDED.median_views,
                        updated_at = NOW()
                    """,
                    {
                        "owner_uid": owner_uid,
                        "platform": c_plat,
                        "handle": c_handle,
                        "name": sample["author_name"],
                        "profile_url": sample["author_url"],
                        "followers": sample["author_followers"],
                    },
                )

            cur.execute(
                """
                UPDATE scan_runs
                SET captured_count = (SELECT COUNT(*) FROM posts WHERE owner_uid = %s AND last_run_id = %s),
                    updated_at = NOW()
                WHERE id = %s AND owner_uid = %s
                RETURNING captured_count
                """,
                (owner_uid, run_id, run_id, owner_uid),
            )
            row = cur.fetchone()
            captured_count = int(row[0]) if row else 0
        conn.commit()

    return {
        "run_id": run_id,
        "parsed": len(records),
        "upserted": len(records),
        "captured_count": captured_count,
    }
