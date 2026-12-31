"""Thin PostgreSQL-backed API server for radar-app (Python stdlib + psycopg)."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sys
import threading
from typing import Any, Dict, List, Optional, Sequence
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

APP_DIR = Path(__file__).resolve().parent
REPO_ROOT = APP_DIR.parent
TOOLS_DIR = REPO_ROOT / "tools"
WEB_DIR = APP_DIR / "web"
SCHEMA_PATH = APP_DIR / "schema.sql"

for _p in (str(REPO_ROOT), str(TOOLS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from loop.agent import decisions
from loop.viral_analyzer.collect.facebook.cdp_reels import extract_reels_from_graphql
from loop.viral_analyzer.collect.tiktok.cdp_feed import extract_videos_from_payload

RADAR_VIBE_CRITERIA = [
    "Off-vibe: unrelated promo/ad, spam, or matches the profile's Avoid list.",
    "Weak or generic overlap only (vague quote or hashtag stuffing without real depth).",
    "Clear match to any topic in Core topics or Adjacent interests with compatible tone.",
    "Strong direct match: substantive, authentic content or peer creator squarely inside Core topics or Adjacent interests.",
]

DEFAULT_DSN = "postgresql://radar:radar@127.0.0.1:5433/radar"
VALID_STATUSES = {"running", "paused_checkpoint", "done", "stopped"}
LIKE_THRESHOLD = 1.5
FOLLOW_THRESHOLD = 2.1
_WORD_RE = re.compile(r"[\w\u00C0-\u1EF9]{2,}", re.UNICODE)
_STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "have",
    "your", "about", "like", "follow", "video", "reels", "tiktok", "facebook",
    "của", "và", "là", "cho", "các", "những", "với", "trong", "một", "này",
}


def _normalize_following(raw: Any) -> List[Dict[str, str]]:
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, str]] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            handle = item.strip().lstrip("@")
            name = ""
            signature = ""
        elif isinstance(item, dict):
            handle = str(item.get("handle") or item.get("uniqueId") or "").strip().lstrip("@")
            name = str(item.get("name") or item.get("nickname") or "").strip()[:80]
            signature = str(item.get("signature") or item.get("bio") or "").strip().replace("\n", " ")[:120]
        else:
            continue
        key = handle.lower()
        if not key or key in seen:
            continue
        seen.add(key)
        out.append({"handle": handle, "name": name, "signature": signature})
        if len(out) >= 40:
            break
    return out


def _normalize_recent_posts(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        caption = str(item.get("caption") or item.get("desc") or "").strip().replace("\n", " ")[:240]
        raw_tags = item.get("hashtags")
        hashtags: List[str] = []
        if isinstance(raw_tags, list):
            for t in raw_tags:
                clean = str(t or "").strip().lstrip("#").lower()
                if clean and clean not in hashtags:
                    hashtags.append(clean)
        audio_title = str(item.get("audio_title") or "").strip()[:100]
        if not caption and not hashtags:
            continue
        key = caption[:60].lower()
        if key and key in seen:
            continue
        if key:
            seen.add(key)
        out.append({"caption": caption, "hashtags": hashtags[:12], "audio_title": audio_title})
        if len(out) >= 20:
            break
    return out


def _synthesize_style_llm(
    platform: str,
    handle: str,
    display_name: str,
    bio: str,
    following: Sequence[Dict[str, str]],
    recent_posts: Sequence[Dict[str, Any]],
) -> Optional[str]:
    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    qwen_key = os.environ.get("QWEN_API_KEY") or ""
    qwen_endpoint = (os.environ.get("QWEN_OPENAI_COMPATIBLE_ENDPOINT") or "").strip()
    openai_key = os.environ.get("OPENAI_API_KEY") or ""

    if not gemini_key and not (qwen_key and qwen_endpoint) and not openai_key:
        return None

    context_lines = [
        f"Platform: {platform or 'tiktok'}",
        f"Handle: @{handle}" if handle else "",
        f"Display name: {display_name}" if display_name else "",
        f"Bio: {bio}" if bio else "",
    ]
    if recent_posts:
        posts_txt = "; ".join(
            f"{p.get('caption', '')}" + (f" [#{', #'.join(p['hashtags'][:5])}]" if p.get("hashtags") else "")
            for p in recent_posts[:10]
        )
        context_lines.append(f"Recent posts: {posts_txt}")
    if following:
        follows_txt = ", ".join(
            f"@{f['handle']}"
            + (f" ({' - '.join(x for x in (f.get('name', ''), f.get('signature', '')) if x)[:70]})" if (f.get("name") or f.get("signature")) else "")
            for f in following[:20]
        )
        context_lines.append(f"Following: {follows_txt}")

    prompt = (
        "Summarize this social media profile's content style and feed taste as plain text with "
        "EXACTLY these 5 labeled lines (no markdown, no bullets, no extra text):\n"
        "Core topics: <comma-separated main themes the account creates or focuses on>\n"
        "Adjacent interests: <comma-separated broader themes inferred from followed creators>\n"
        "Tone / Vibe: <comma-separated delivery style and emotional register>\n"
        "Languages: <all languages seen in the account's posts AND followed creators>\n"
        "Avoid: <comma-separated off-vibe categories to skip, e.g. brand ads, spam, unrelated drama>\n\n"
        + "\n".join(line for line in context_lines if line)
    )

    if gemini_key:
        model = os.environ.get("AGENT_PLATFORM_LLM_MODEL", "gemini-3.5-flash-lite")
        try:
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"{model}:generateContent?key={gemini_key}"
            )
            payload = {"contents": [{"parts": [{"text": prompt}]}]}
            req = Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            )
            cleaned = str(text or "").strip()[:800]
            if cleaned:
                return cleaned
        except Exception as exc:
            err_detail = f"{type(exc).__name__}: {getattr(exc, 'code', '')}".strip(": ")
            print(f"[radar-app] Gemini style synthesis failed ({model}): {err_detail}", file=sys.stderr)

    if (qwen_key and qwen_endpoint) or openai_key:
        try:
            endpoint = qwen_endpoint.rstrip("/") if (qwen_key and qwen_endpoint) else "https://api.openai.com/v1"
            if not endpoint.endswith("/chat/completions"):
                endpoint = f"{endpoint}/chat/completions"
            api_key = qwen_key if (qwen_key and qwen_endpoint) else openai_key
            model = (os.environ.get("QWEN_CHAT_MODEL") or "gpt-4o-mini") if (qwen_key and qwen_endpoint) else "gpt-4o-mini"
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0.3,
            }
            req = Request(
                endpoint,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
                method="POST",
            )
            with urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            text = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            cleaned = str(text or "").strip()[:800]
            if cleaned:
                return cleaned
        except Exception as exc:
            err_detail = f"{type(exc).__name__}: {getattr(exc, 'code', '')}".strip(": ")
            print(f"[radar-app] OpenAI/Qwen style synthesis failed: {err_detail}", file=sys.stderr)

    return None


def _derive_style_from_following(
    bio: str,
    following: Sequence[Dict[str, str]],
    recent_posts: Optional[Sequence[Dict[str, Any]]] = None,
    *,
    platform: str = "",
    handle: str = "",
    display_name: str = "",
    use_llm: bool = False,
) -> str:
    posts = list(recent_posts or [])
    if use_llm:
        llm_style = _synthesize_style_llm(platform, handle, display_name, bio, following, posts)
        if llm_style:
            return llm_style

    tag_counts: Dict[str, int] = {}
    kw_counts: Dict[str, int] = {}
    for p in posts:
        for t in p.get("hashtags") or []:
            tag = str(t).strip().lstrip("#").lower()
            if tag:
                tag_counts[tag] = tag_counts.get(tag, 0) + 2
        for tok in _WORD_RE.findall(str(p.get("caption") or "").lower()):
            if tok not in _STOPWORDS and not tok.isdigit():
                kw_counts[tok] = kw_counts.get(tok, 0) + 1
    for tok in _WORD_RE.findall(bio.lower()):
        if tok not in _STOPWORDS and not tok.isdigit():
            kw_counts[tok] = kw_counts.get(tok, 0) + 2
    for f in following[:25]:
        for tok in _WORD_RE.findall(str(f.get("signature") or "").lower()):
            if tok not in _STOPWORDS and not tok.isdigit():
                kw_counts[tok] = kw_counts.get(tok, 0) + 1

    top_tags = [f"#{k}" for k, _ in sorted(tag_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:6]]
    top_kws = [
        k for k, v in sorted(kw_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        if f"#{k}" not in top_tags and v >= 2
    ][:6]

    parts: List[str] = []
    themes = top_tags + top_kws
    if themes:
        parts.append("Themes: " + ", ".join(themes[:8]))
    if bio.strip():
        parts.append(f"Bio: {bio.strip()[:160]}")
    if posts:
        sample_caps = [str(p.get("caption") or "")[:90] for p in posts[:3] if p.get("caption")]
        if sample_caps:
            parts.append("Recent content: " + " | ".join(sample_caps))
    if following:
        creator_bits: List[str] = []
        for f in following[:15]:
            label = f"@{f['handle']}"
            extra = " - ".join(x for x in (f.get("name") or "", f.get("signature") or "") if x)
            if extra:
                label = f"{label} ({extra[:60]})"
            creator_bits.append(label)
        parts.append(f"Follows ({len(following)}): " + ", ".join(creator_bits))
    return " | ".join(parts)[:700]


def _assess_post(post: Dict[str, Any], style_description: str, frame_data_url: str = "") -> Dict[str, Any]:
    style = (style_description or "").strip()
    if not style:
        return {
            "score": 0.0,
            "should_like": False,
            "should_follow": False,
            "method": "no_style",
        }

    score: Optional[float] = None
    method = "keyword_fallback"
    try:
        item = {
            "id": "0",
            "caption": str(post.get("caption") or post.get("title") or "").replace("\n", " ").strip()[:600],
            "creator": str(post.get("author_name") or post.get("author_handle") or "").strip()[:100],
            "handle": str(post.get("author_handle") or "").strip()[:80],
            "audio": str(post.get("audio_title") or "").strip()[:80],
        }
        img_match = re.match(r"^data:(image/[^;]+);base64,(.+)$", frame_data_url or "", re.DOTALL)
        if img_match:
            mime_type, b64_data = img_match.group(1), img_match.group(2).strip()
            decision_input: Any = [
                {"type": "text", "text": json.dumps({"target_style": style, "post": item}, ensure_ascii=False)},
                {"type": "image", "data": b64_data, "mime_type": mime_type},
            ]
            instructions = (
                "How well does this post match the target profile style? "
                "Inspect BOTH the attached 3-second video frame (on-screen text, hook, visuals, creator aesthetic) "
                "AND caption/creator metadata. Match ANY listed topic in Core topics or Adjacent interests across "
                "any listed Language, and penalize items matching Avoid."
            )
            chosen_method = "vibe_vision"
        else:
            decision_input = {"target_style": style, "post": item}
            instructions = (
                "How well does this post match the target profile style? "
                "Match ANY listed topic in Core topics or Adjacent interests across any listed Language, "
                "and penalize items matching Avoid. Judge on actual caption/creator meaning, ignoring generic hashtag stuffing."
            )
            chosen_method = "vibe_ai"

        questions = {
            "0": {
                "type": "score",
                "instructions": instructions,
                "criteria": RADAR_VIBE_CRITERIA,
            }
        }
        answers = decisions.system_one(
            decision_input,
            questions,
            timeout=15.0,
        )
        ans = answers.get("0")
        if isinstance(ans, dict) and ans.get("score") is not None and float(ans["score"]) >= 0.0:
            score = round(float(ans["score"]), 2)
            method = chosen_method
    except Exception:
        score = None

    if score is None:
        # ponytail: heuristic fallback when no LLM key is configured; upgrade when TYPESAFE_API_KEY is set
        style_tokens = {
            tok.lower() for tok in _WORD_RE.findall(style)
            if tok.lower() not in _STOPWORDS
        }
        haystack = " ".join([
            str(post.get("caption") or ""),
            str(post.get("author_name") or ""),
            str(post.get("author_handle") or ""),
            str(post.get("audio_title") or ""),
            " ".join(str(t) for t in (post.get("hashtags") or [])),
        ]).lower()
        hay_tokens = set(_WORD_RE.findall(haystack))
        matches = len(style_tokens & hay_tokens)
        if matches == 0 and style_tokens:
            matches = sum(1 for tok in style_tokens if len(tok) >= 4 and tok in haystack)
        score = min(3.0, round(matches * 1.1, 2))
        method = "keyword_fallback"

    return {
        "score": score,
        "should_like": score >= LIKE_THRESHOLD,
        "should_follow": score >= FOLLOW_THRESHOLD,
        "method": method,
    }


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k:
            os.environ.setdefault(k, v)



def get_dsn() -> str:
    return os.environ.get("RADAR_DATABASE_URL", DEFAULT_DSN)


_GOOGLE_AUTH_REQUEST = google_requests.Request()


def _get_firebase_project_id() -> str:
    return (
        os.environ.get("FIREBASE_PROJECT_ID")
        or os.environ.get("VITE_FIREBASE_PROJECT_ID")
        or ""
    ).strip()


def _verify_firebase_id_token(token: str) -> Dict[str, str]:
    project_id = _get_firebase_project_id()
    if not project_id:
        raise RuntimeError("Firebase auth not configured on server (missing FIREBASE_PROJECT_ID)")
    claims = google_id_token.verify_firebase_token(token, _GOOGLE_AUTH_REQUEST, audience=project_id)
    uid = str(claims.get("uid") or claims.get("user_id") or claims.get("sub") or "").strip()
    if not uid:
        raise ValueError("Token missing uid")
    email = str(claims.get("email") or "").strip().lower()
    return {"uid": uid, "email": email}


def _iso(val: Any) -> Any:
    if isinstance(val, datetime):
        return val.astimezone(timezone.utc).isoformat()
    return val


def _row_json(row: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    out: Dict[str, Any] = {}
    for k, v in row.items():
        if isinstance(v, datetime):
            out[k] = _iso(v)
        elif hasattr(v, "__float__") and type(v).__name__ == "Decimal":
            out[k] = float(v)
        else:
            out[k] = v
    return out


def init_schema(pool: ConnectionPool) -> None:
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with pool.connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql)
        conn.commit()


def _parse_batch(platform: str, raw_payloads: Sequence[Any], items: Sequence[Any]) -> List[Dict[str, Any]]:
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
    records = _parse_batch(platform, raw_payloads, items)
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


def make_handler(
    pool: ConnectionPool,
    web_dir: Path = WEB_DIR,
    token_verifier: Any = None,
) -> type[BaseHTTPRequestHandler]:
    verify_token = token_verifier or _verify_firebase_id_token

    class RadarHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def end_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            super().end_headers()

        def _authenticate(self) -> Optional[Dict[str, str]]:
            auth_hdr = self.headers.get("Authorization") or ""
            if not auth_hdr.startswith("Bearer "):
                self._send_json(401, {"error": "Authentication required"})
                return None
            token = auth_hdr[7:].strip()
            if not token:
                self._send_json(401, {"error": "Authentication required"})
                return None
            try:
                user = verify_token(token)
            except RuntimeError as exc:
                self._send_json(503, {"error": str(exc)})
                return None
            except Exception:
                self._send_json(401, {"error": "Invalid or expired auth token"})
                return None

            email = str(user.get("email") or "").strip().lower()
            uid = str(user.get("uid") or "").strip()
            return {"uid": uid, "email": email, "owner": email or uid}

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.end_headers()

        def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> Dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("JSON body must be an object")
            return data

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if not path.startswith("/api/"):
                dist_dir = (web_dir / "dist") if (web_dir / "dist" / "index.html").is_file() else web_dir
                dist_root = dist_dir.resolve()
                index_path = dist_root / "index.html"
                if not index_path.is_file():
                    self._send_json(404, {"error": "web/index.html not found"})
                    return
                if path in ("/", "/index.html"):
                    target = index_path
                else:
                    rel = path.lstrip("/")
                    candidate = (dist_root / rel).resolve()
                    if not candidate.is_relative_to(dist_root):
                        self._send_json(404, {"error": f"not found: {path}"})
                        return
                    if candidate.is_file():
                        target = candidate
                    elif Path(rel).suffix == "":
                        target = index_path
                    else:
                        self._send_json(404, {"error": f"not found: {path}"})
                        return
                ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                if ctype.startswith("text/") or ctype == "application/javascript":
                    ctype = f"{ctype}; charset=utf-8"
                body = target.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                if target == index_path:
                    self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/health":
                try:
                    with pool.connection() as conn:
                        with conn.cursor() as cur:
                            cur.execute("SELECT 1")
                            cur.fetchone()
                    self._send_json(200, {"ok": True, "db": "ok"})
                except Exception as exc:
                    self._send_json(503, {"ok": False, "db": str(exc)})
                return

            user = self._authenticate()
            if user is None:
                return
            owner_uid = user["owner"]

            if path == "/api/me":
                self._send_json(200, {"uid": user["uid"], "email": user["email"]})
                return

            if path == "/api/runs":
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            """
                            SELECT id, platform, account_handle, topic, status,
                                   target_posts, duration_sec, ends_at, profile_style,
                                   captured_count, liked_count, followed_count,
                                   (SELECT COUNT(*) FROM posts p WHERE p.owner_uid = scan_runs.owner_uid AND p.last_run_id = scan_runs.id AND p.vibe_score IS NOT NULL) AS assessed_count,
                                   last_error, created_at, updated_at
                            FROM scan_runs
                            WHERE owner_uid = %s
                            ORDER BY created_at DESC
                            LIMIT 50
                            """,
                            (owner_uid,),
                        )
                        runs = [_row_json(r) for r in cur.fetchall()]
                self._send_json(200, {"runs": runs})
                return

            if path == "/api/profiles":
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            """
                            SELECT platform, handle, display_name, bio, following_json, style_description, updated_at
                            FROM profiles
                            WHERE owner_uid = %s
                            ORDER BY updated_at DESC
                            LIMIT 50
                            """,
                            (owner_uid,),
                        )
                        profiles = [_row_json(r) for r in cur.fetchall()]
                self._send_json(200, {"profiles": profiles})
                return

            if path == "/api/posts":
                run_id = (qs.get("run_id") or [None])[0]
                platform = (qs.get("platform") or [None])[0]
                try:
                    limit = max(1, min(500, int((qs.get("limit") or ["100"])[0])))
                except ValueError:
                    limit = 100

                clauses: List[str] = ["p.owner_uid = %s"]
                params: List[Any] = [owner_uid]
                if run_id:
                    clauses.append("p.last_run_id = %s")
                    params.append(run_id)
                if platform:
                    clauses.append("p.platform = %s")
                    params.append(platform.strip().lower())
                where_sql = f"WHERE {' AND '.join(clauses)}"
                params.append(limit)

                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            f"""
                            SELECT
                                p.url, p.video_id, p.platform, p.author_handle, p.author_name,
                                p.author_url, p.author_followers, p.caption, p.views, p.likes,
                                p.comments, p.shares, p.duration_sec, p.audio_title, p.hashtags,
                                p.published_at, p.vibe_score, p.liked, p.followed,
                                p.assessed_for_profile, p.frame_data_url,
                                p.first_seen_at, p.last_seen_at, p.last_run_id,
                                c.median_views AS creator_median_views,
                                c.post_count AS creator_post_count,
                                CASE
                                    WHEN COALESCE(c.median_views, 0) > 0
                                    THEN ROUND((p.views::numeric / c.median_views::numeric), 2)
                                    ELSE NULL
                                END AS outlier_ratio
                            FROM posts p
                            LEFT JOIN creators c
                              ON c.owner_uid = p.owner_uid AND c.platform = p.platform AND c.handle = p.author_handle
                            {where_sql}
                            ORDER BY p.last_seen_at DESC
                            LIMIT %s
                            """,
                            tuple(params),
                        )
                        posts = [_row_json(r) for r in cur.fetchall()]
                self._send_json(200, {"posts": posts})
                return

            self._send_json(404, {"error": f"not found: {path}"})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            user = self._authenticate()
            if user is None:
                return
            owner_uid = user["owner"]

            try:
                body = self._read_json()
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/runs":
                platform = str(body.get("platform") or "tiktok").strip().lower()
                if platform not in ("tiktok", "facebook"):
                    self._send_json(400, {"error": "platform must be tiktok or facebook"})
                    return
                topic = str(body.get("topic") or "").strip()
                account_handle = str(body.get("account_handle") or "").strip().lstrip("@")
                profile_style = str(body.get("profile_style") or "").strip()
                try:
                    duration_sec = max(15, min(10800, int(body.get("duration_sec") or 300)))
                except (TypeError, ValueError):
                    duration_sec = 300
                try:
                    target_posts = max(1, min(1000, int(body.get("target_posts") or 50)))
                except (TypeError, ValueError):
                    target_posts = 50
                ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
                run_id = f"{ts}_{platform}_{secrets.token_hex(2)}"
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        if not profile_style and account_handle:
                            cur.execute(
                                "SELECT style_description FROM profiles WHERE owner_uid = %s AND platform = %s AND handle = %s",
                                (owner_uid, platform, account_handle),
                            )
                            prow = cur.fetchone()
                            if prow and prow.get("style_description"):
                                profile_style = str(prow["style_description"])
                        cur.execute(
                            """
                            INSERT INTO scan_runs (
                                id, owner_uid, platform, account_handle, topic, status,
                                target_posts, duration_sec, ends_at, profile_style
                            )
                            VALUES (
                                %s, %s, %s, %s, %s, 'running',
                                %s, %s, NOW() + make_interval(secs => %s), %s
                            )
                            RETURNING id, platform, account_handle, topic, status,
                                      target_posts, duration_sec, ends_at, profile_style,
                                      captured_count, liked_count, followed_count,
                                      last_error, created_at, updated_at
                            """,
                            (run_id, owner_uid, platform, account_handle, topic, target_posts, duration_sec, duration_sec, profile_style),
                        )
                        row = _row_json(cur.fetchone())
                    conn.commit()
                self._send_json(201, {"run": row})
                return

            if path == "/api/profiles/sync":
                platform = str(body.get("platform") or "").strip().lower()
                handle = str(body.get("handle") or "").strip().lstrip("@")
                if platform not in ("tiktok", "facebook") or not handle:
                    self._send_json(400, {"error": "platform (tiktok|facebook) and handle are required"})
                    return
                display_name = str(body.get("display_name") or "").strip()
                bio = str(body.get("bio") or "").strip()
                style_desc = str(body.get("style_description") or "").strip()
                recompute_style = bool(body.get("recompute_style"))
                following = _normalize_following(body.get("following"))
                recent_posts = _normalize_recent_posts(body.get("recent_posts"))
                derived_style = _derive_style_from_following(
                    bio,
                    following,
                    recent_posts,
                    platform=platform,
                    handle=handle,
                    display_name=display_name,
                    use_llm=recompute_style,
                )
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            """
                            INSERT INTO profiles (owner_uid, platform, handle, display_name, bio, following_json, style_description, updated_at)
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, NOW())
                            ON CONFLICT (owner_uid, platform, handle) DO UPDATE SET
                                display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE profiles.display_name END,
                                bio = CASE WHEN EXCLUDED.bio <> '' THEN EXCLUDED.bio ELSE profiles.bio END,
                                following_json = CASE
                                    WHEN jsonb_array_length(EXCLUDED.following_json) > 0 THEN EXCLUDED.following_json
                                    ELSE profiles.following_json
                                END,
                                style_description = CASE
                                    WHEN %s <> '' THEN %s
                                    WHEN %s AND %s <> '' THEN %s
                                    WHEN profiles.style_description <> '' AND profiles.style_description <> profiles.bio THEN profiles.style_description
                                    WHEN %s <> '' THEN %s
                                    ELSE profiles.style_description
                                END,
                                updated_at = NOW()
                            RETURNING platform, handle, display_name, bio, following_json, style_description, updated_at
                            """,
                            (
                                owner_uid,
                                platform,
                                handle,
                                display_name,
                                bio,
                                json.dumps(following),
                                style_desc or derived_style,
                                style_desc,
                                style_desc,
                                recompute_style,
                                derived_style,
                                derived_style,
                                derived_style,
                                derived_style,
                            ),
                        )
                        row = _row_json(cur.fetchone())
                    conn.commit()
                self._send_json(200, {"profile": row})
                return

            if path == "/api/assess":
                platform = str(body.get("platform") or "tiktok").strip().lower()
                profile_handle = str(body.get("profile_handle") or "").strip().lstrip("@")
                style_desc = str(body.get("style_description") or "").strip()
                post = body.get("post") if isinstance(body.get("post"), dict) else {}
                if not style_desc and profile_handle:
                    with pool.connection() as conn:
                        with conn.cursor() as cur:
                            cur.execute(
                                "SELECT style_description FROM profiles WHERE owner_uid = %s AND platform = %s AND handle = %s",
                                (owner_uid, platform, profile_handle),
                            )
                            prow = cur.fetchone()
                            if prow and prow[0]:
                                style_desc = str(prow[0])
                frame_data_url = str(body.get("frame_data_url") or "").strip()
                result = _assess_post(post, style_desc, frame_data_url=frame_data_url)
                self._send_json(200, {**result, "style_description": style_desc})
                return

            if path == "/api/frames":
                run_id = str(body.get("run_id") or "").strip()
                platform = str(body.get("platform") or "tiktok").strip().lower()
                url = str(body.get("url") or "").strip()
                frame_data_url = str(body.get("frame_data_url") or "").strip()
                if not run_id or not url or not frame_data_url.startswith("data:image/"):
                    self._send_json(400, {"error": "run_id, url, and data:image/* frame_data_url are required"})
                    return
                if len(frame_data_url) > 2_000_000:
                    self._send_json(413, {"error": "frame_data_url too large"})
                    return
                with pool.connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s",
                            (run_id, owner_uid),
                        )
                        if cur.fetchone() is None:
                            self._send_json(404, {"error": "run not found"})
                            return
                        cur.execute(
                            """
                            INSERT INTO posts (owner_uid, url, platform, frame_data_url, last_run_id, last_seen_at)
                            VALUES (%s, %s, %s, %s, %s, NOW())
                            ON CONFLICT (owner_uid, url) DO UPDATE SET
                                frame_data_url = EXCLUDED.frame_data_url,
                                last_seen_at = NOW(),
                                last_run_id = EXCLUDED.last_run_id
                            """,
                            (owner_uid, url, platform, frame_data_url, run_id),
                        )
                    conn.commit()
                self._send_json(200, {"ok": True, "url": url})
                return

            if path == "/api/interactions":
                run_id = str(body.get("run_id") or "").strip()
                platform = str(body.get("platform") or "tiktok").strip().lower()
                url = str(body.get("url") or "").strip()
                profile_handle = str(body.get("profile_handle") or "").strip().lstrip("@")
                liked = bool(body.get("liked"))
                followed = bool(body.get("followed"))
                vibe_score = body.get("vibe_score")
                score_val = float(vibe_score) if vibe_score is not None else None
                if not run_id or not url:
                    self._send_json(400, {"error": "run_id and url are required"})
                    return
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            "SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s",
                            (run_id, owner_uid),
                        )
                        if cur.fetchone() is None:
                            self._send_json(404, {"error": "run not found"})
                            return
                        cur.execute(
                            """
                            INSERT INTO posts (
                                owner_uid, url, platform, vibe_score, liked, followed, assessed_for_profile, last_run_id, last_seen_at
                            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                            ON CONFLICT (owner_uid, url) DO UPDATE SET
                                vibe_score = COALESCE(EXCLUDED.vibe_score, posts.vibe_score),
                                liked = posts.liked OR EXCLUDED.liked,
                                followed = posts.followed OR EXCLUDED.followed,
                                assessed_for_profile = CASE
                                    WHEN EXCLUDED.assessed_for_profile <> '' THEN EXCLUDED.assessed_for_profile
                                    ELSE posts.assessed_for_profile
                                END,
                                last_seen_at = NOW(),
                                last_run_id = EXCLUDED.last_run_id
                            """,
                            (owner_uid, url, platform, score_val, liked, followed, profile_handle, run_id),
                        )
                        cur.execute(
                            """
                            UPDATE scan_runs
                            SET liked_count = (SELECT COUNT(*) FROM posts WHERE owner_uid = %s AND last_run_id = %s AND liked = TRUE),
                                followed_count = (SELECT COUNT(*) FROM posts WHERE owner_uid = %s AND last_run_id = %s AND followed = TRUE),
                                captured_count = (SELECT COUNT(*) FROM posts WHERE owner_uid = %s AND last_run_id = %s),
                                updated_at = NOW()
                            WHERE id = %s AND owner_uid = %s
                            RETURNING captured_count, liked_count, followed_count
                            """,
                            (owner_uid, run_id, owner_uid, run_id, owner_uid, run_id, run_id, owner_uid),
                        )
                        cnt = cur.fetchone() or {"captured_count": 0, "liked_count": 0, "followed_count": 0}
                        cur.execute(
                            "SELECT COUNT(*) AS assessed_count FROM posts WHERE owner_uid = %s AND last_run_id = %s AND vibe_score IS NOT NULL",
                            (owner_uid, run_id),
                        )
                        arow = cur.fetchone() or {"assessed_count": 0}
                    conn.commit()
                self._send_json(200, {
                    "ok": True,
                    "captured_count": int(cnt["captured_count"]),
                    "liked_count": int(cnt["liked_count"]),
                    "followed_count": int(cnt["followed_count"]),
                    "assessed_count": int(arow["assessed_count"]),
                })
                return

            if path.startswith("/api/runs/") and path.endswith("/status"):
                run_id = path[len("/api/runs/") : -len("/status")].strip("/")
                status = str(body.get("status") or "").strip().lower()
                last_error = str(body.get("last_error") or "").strip()
                if not run_id or status not in VALID_STATUSES:
                    self._send_json(400, {"error": f"status must be one of {sorted(VALID_STATUSES)}"})
                    return
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            """
                            UPDATE scan_runs
                            SET status = %s, last_error = %s, updated_at = NOW()
                            WHERE id = %s AND owner_uid = %s
                            RETURNING id, platform, account_handle, topic, status,
                                      target_posts, duration_sec, ends_at, profile_style,
                                      captured_count, liked_count, followed_count,
                                      last_error, created_at, updated_at
                            """,
                            (status, last_error, run_id, owner_uid),
                        )
                        row = _row_json(cur.fetchone())
                    conn.commit()
                if row is None:
                    self._send_json(404, {"error": "run not found"})
                    return
                self._send_json(200, {"run": row})
                return

            if path == "/api/ingest/batch":
                run_id = str(body.get("run_id") or "").strip()
                platform = str(body.get("platform") or "tiktok").strip().lower()
                raw_payloads = body.get("raw_payloads") or []
                items = body.get("items") or []
                if not run_id:
                    self._send_json(400, {"error": "run_id is required"})
                    return
                if not isinstance(raw_payloads, list) or not isinstance(items, list):
                    self._send_json(400, {"error": "raw_payloads and items must be lists"})
                    return
                with pool.connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s",
                            (run_id, owner_uid),
                        )
                        if cur.fetchone() is None:
                            self._send_json(404, {"error": f"run_id not found: {run_id}"})
                            return
                try:
                    result = ingest_batch(pool, owner_uid, run_id, platform, raw_payloads, items)
                except psycopg.errors.ForeignKeyViolation:
                    self._send_json(404, {"error": f"run_id not found: {run_id}"})
                    return
                self._send_json(200, result)
                return

            self._send_json(404, {"error": f"not found: {path}"})

    return RadarHandler


def _http_json(
    url: str,
    method: str = "GET",
    payload: Optional[Dict[str, Any]] = None,
    token: Optional[str] = None,
) -> tuple[int, Dict[str, Any]]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers: Dict[str, str] = {}
    if payload is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def run_check() -> int:
    from urllib.error import HTTPError

    dsn = get_dsn()
    pool = ConnectionPool(conninfo=dsn, min_size=1, max_size=4, open=True, kwargs={"autocommit": False})
    init_schema(pool)

    def _test_verifier(token: str) -> Dict[str, str]:
        if token == "tok-alice":
            return {"uid": "__radar_check_alice__", "email": "__radar_check_alice__@example.com"}
        if token == "tok-bob":
            return {"uid": "__radar_check_bob__", "email": "__radar_check_bob__@example.com"}
        raise ValueError("invalid test token")

    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(pool, token_verifier=_test_verifier))
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{port}"
    tok_alice = "tok-alice"
    tok_bob = "tok-bob"
    alice_uid = "__radar_check_alice__@example.com"

    created_runs: List[str] = []
    created_urls: List[str] = []
    created_creators: List[tuple[str, str]] = []

    try:
        with urlopen(f"{base}/", timeout=5) as resp:
            assert resp.status == 200, f"GET / returned {resp.status}"

        st, health = _http_json(f"{base}/api/health")
        assert st == 200 and health.get("ok") is True, f"health failed: {health}"

        # Unauthenticated request must fail closed with 401
        try:
            _http_json(f"{base}/api/profiles")
            raise AssertionError("expected 401 for unauthenticated /api/profiles")
        except HTTPError as exc:
            assert exc.code == 401, f"expected 401, got {exc.code}"

        st, prof_res = _http_json(
            f"{base}/api/profiles/sync",
            "POST",
            {
                "platform": "tiktok",
                "handle": "__radar_check_profile__",
                "display_name": "Check Profile",
                "bio": "",
                "following": [
                    {"handle": "ai_builder", "name": "AI Builder", "signature": "AI tools and coding automation"},
                    {"handle": "workflow_lab", "name": "Workflow Lab", "signature": "SaaS automation workflows"},
                ],
            },
            token=tok_alice,
        )
        assert st == 200 and prof_res["profile"]["handle"] == "__radar_check_profile__", f"profile sync failed: {prof_res}"
        assert "ai_builder" in prof_res["profile"]["style_description"], f"expected derived style from following: {prof_res}"
        assert len(prof_res["profile"]["following_json"]) == 2, f"expected 2 following saved: {prof_res}"

        st, prof_recomp = _http_json(
            f"{base}/api/profiles/sync",
            "POST",
            {
                "platform": "tiktok",
                "handle": "__radar_check_profile__",
                "recompute_style": True,
                "following": [
                    {"handle": "llm_ops", "name": "LLM Ops", "signature": "AI agents and evals"},
                ],
            },
            token=tok_alice,
        )
        assert st == 200 and "llm_ops" in prof_recomp["profile"]["style_description"], f"recompute_style failed: {prof_recomp}"

        st, prof_override = _http_json(
            f"{base}/api/profiles/sync",
            "POST",
            {
                "platform": "tiktok",
                "handle": "__radar_check_profile__",
                "style_description": "AI tools and automation workflow",
            },
            token=tok_alice,
        )
        assert st == 200 and prof_override["profile"]["style_description"] == "AI tools and automation workflow", f"style override failed: {prof_override}"

        st, tt_run_res = _http_json(
            f"{base}/api/runs",
            "POST",
            {
                "platform": "tiktok",
                "account_handle": "__radar_check_profile__",
                "topic": "check",
                "duration_sec": 120,
            },
            token=tok_alice,
        )
        assert st == 201 and tt_run_res["run"]["duration_sec"] == 120 and tt_run_res["run"]["ends_at"], f"tt run failed: {tt_run_res}"
        tt_run_id = tt_run_res["run"]["id"]
        created_runs.append(tt_run_id)

        st, assess_res = _http_json(
            f"{base}/api/assess",
            "POST",
            {
                "platform": "tiktok",
                "profile_handle": "__radar_check_profile__",
                "post": {"caption": "Best AI tools and automation workflow #ai #tools", "author_name": "Tester"},
            },
            token=tok_alice,
        )
        assert st == 200 and assess_res["should_like"] is True and assess_res["score"] >= 1.5, f"assess failed: {assess_res}"

        st, fb_run_res = _http_json(f"{base}/api/runs", "POST", {"platform": "facebook", "topic": "check", "duration_sec": 60}, token=tok_alice)
        assert st == 201
        fb_run_id = fb_run_res["run"]["id"]
        created_runs.append(fb_run_id)

        tt_raw = json.dumps({
            "itemList": [{
                "id": "7999999999000000001",
                "desc": "Radar self-check #ai #radar",
                "createTime": 1735531200,
                "author": {"uniqueId": "__radar_check_tt__", "nickname": "Check TT"},
                "authorStats": {"followerCount": 12000},
                "stats": {"playCount": 1000, "diggCount": 50, "commentCount": 5, "shareCount": 2},
                "video": {"duration": 18},
            }]
        })
        st, ing1 = _http_json(f"{base}/api/ingest/batch", "POST", {"run_id": tt_run_id, "platform": "tiktok", "raw_payloads": [tt_raw]}, token=tok_alice)
        assert st == 200 and ing1["parsed"] == 1 and ing1["captured_count"] == 1, f"tt ing1 failed: {ing1}"

        # Re-ingest same TikTok URL with higher views to verify GREATEST dedupe
        tt_raw_hi = tt_raw.replace('"playCount": 1000', '"playCount": 2500')
        st, ing2 = _http_json(f"{base}/api/ingest/batch", "POST", {"run_id": tt_run_id, "platform": "tiktok", "raw_payloads": [tt_raw_hi]}, token=tok_alice)
        assert st == 200 and ing2["captured_count"] == 1, f"tt dedupe failed: {ing2}"

        st, tt_posts = _http_json(f"{base}/api/posts?run_id={tt_run_id}", token=tok_alice)
        assert st == 200 and len(tt_posts["posts"]) == 1, f"tt posts failed: {tt_posts}"
        p0 = tt_posts["posts"][0]
        assert p0["views"] == 2500 and p0["outlier_ratio"] == 1.0, f"unexpected post: {p0}"
        created_urls.append(p0["url"])
        created_creators.append(("tiktok", "__radar_check_tt__"))

        fb_raw = json.dumps({
            "data": {
                "node": {
                    "id": "999999999900001",
                    "url": "https://www.facebook.com/reel/999999999900001/",
                    "message": {"text": "FB reel self-check #testing"},
                    "owner": {"name": "Check FB", "id": "__radar_check_fb__"},
                    "play_count": 4200,
                    "reaction_count": {"count": 120},
                    "comment_count": {"count": 14},
                    "share_count": {"count": 9},
                    "playable_duration_in_ms": 22000,
                }
            }
        })
        st, fb_ing = _http_json(f"{base}/api/ingest/batch", "POST", {"run_id": fb_run_id, "platform": "facebook", "raw_payloads": [fb_raw]}, token=tok_alice)
        assert st == 200 and fb_ing["parsed"] == 1 and fb_ing["captured_count"] == 1, f"fb ing failed: {fb_ing}"

        st, fb_posts = _http_json(f"{base}/api/posts?run_id={fb_run_id}", token=tok_alice)
        assert st == 200 and len(fb_posts["posts"]) == 1, f"fb posts failed: {fb_posts}"
        fp0 = fb_posts["posts"][0]
        created_urls.append(fp0["url"])
        if fp0.get("author_handle"):
            created_creators.append(("facebook", fp0["author_handle"]))

        st, frame_res = _http_json(
            f"{base}/api/frames",
            "POST",
            {
                "run_id": tt_run_id,
                "platform": "tiktok",
                "url": p0["url"],
                "frame_data_url": "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
            },
            token=tok_alice,
        )
        assert st == 200 and frame_res["ok"] is True, f"frame upload failed: {frame_res}"

        st, inter_res = _http_json(
            f"{base}/api/interactions",
            "POST",
            {
                "run_id": tt_run_id,
                "platform": "tiktok",
                "url": p0["url"],
                "vibe_score": assess_res["score"],
                "liked": True,
                "followed": True,
                "profile_handle": "__radar_check_profile__",
            },
            token=tok_alice,
        )
        assert st == 200 and inter_res["liked_count"] == 1 and inter_res["followed_count"] == 1, f"interaction failed: {inter_res}"

        # Cross-tenant isolation: Bob must see 0 of Alice's rows and get 404 updating Alice's run
        st, bob_profiles = _http_json(f"{base}/api/profiles", token=tok_bob)
        assert st == 200 and bob_profiles["profiles"] == [], f"bob saw profiles: {bob_profiles}"
        st, bob_runs = _http_json(f"{base}/api/runs", token=tok_bob)
        assert st == 200 and bob_runs["runs"] == [], f"bob saw runs: {bob_runs}"
        st, bob_posts = _http_json(f"{base}/api/posts?run_id={tt_run_id}", token=tok_bob)
        assert st == 200 and bob_posts["posts"] == [], f"bob saw posts: {bob_posts}"
        try:
            _http_json(f"{base}/api/runs/{tt_run_id}/status", "POST", {"status": "stopped"}, token=tok_bob)
            raise AssertionError("expected 404 when bob updates alice's run")
        except HTTPError as exc:
            assert exc.code == 404, f"expected 404, got {exc.code}"

        st, stat_res = _http_json(f"{base}/api/runs/{tt_run_id}/status", "POST", {"status": "done"}, token=tok_alice)
        assert st == 200 and stat_res["run"]["status"] == "done", f"status update failed: {stat_res}"

        print(json.dumps({
            "ok": True,
            "tiktok_views_after_dedupe": p0["views"],
            "tiktok_outlier_ratio": p0["outlier_ratio"],
            "assess_score": assess_res["score"],
            "assess_method": assess_res["method"],
            "liked_count": inter_res["liked_count"],
            "followed_count": inter_res["followed_count"],
            "facebook_parsed": fb_ing["parsed"],
            "tenant_isolation": "ok",
            "db": "postgres",
        }))
        return 0
    finally:
        with pool.connection() as conn:
            with conn.cursor() as cur:
                for u in created_urls:
                    cur.execute("DELETE FROM posts WHERE owner_uid = %s AND url = %s", (alice_uid, u))
                for plat, handle in created_creators:
                    cur.execute("DELETE FROM creators WHERE owner_uid = %s AND platform = %s AND handle = %s", (alice_uid, plat, handle))
                cur.execute("DELETE FROM profiles WHERE owner_uid = %s AND platform = 'tiktok' AND handle = '__radar_check_profile__'", (alice_uid,))
                for rid in created_runs:
                    cur.execute("DELETE FROM scan_runs WHERE owner_uid = %s AND id = %s", (alice_uid, rid))
            conn.commit()
        server.shutdown()
        server.server_close()
        pool.close()


def serve(host: str = "127.0.0.1", port: int = 8787) -> None:
    pool = ConnectionPool(conninfo=get_dsn(), min_size=1, max_size=8, open=True, kwargs={"autocommit": False})
    init_schema(pool)
    server = ThreadingHTTPServer((host, port), make_handler(pool))
    print(f"radar-app server listening on http://{host}:{port} (postgres: {get_dsn().split('@')[-1]})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        pool.close()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="radar-app PostgreSQL API server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--env-file", default=None, help="Path to .env file (defaults to radar-app/.env if present)")
    parser.add_argument("--check", action="store_true", help="Run end-to-end API + Postgres self-check")
    args = parser.parse_args(argv)
    if args.env_file:
        env_path = Path(args.env_file).expanduser()
        if not env_path.is_file():
            print(f"error: env file not found: {env_path}", file=sys.stderr)
            return 2
        _load_dotenv(env_path)
    else:
        _load_dotenv(APP_DIR / ".env")
    _load_dotenv(WEB_DIR / ".env.local")
    if args.check:
        return run_check()
    port = args.port if args.port is not None else int(os.environ.get("RADAR_PORT", "8787"))
    serve(host=args.host, port=port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
