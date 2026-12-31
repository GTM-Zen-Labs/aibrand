"""HTTP request handler and route dispatch for radar-app."""

from __future__ import annotations

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler
import json
import mimetypes
from pathlib import Path
import secrets
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .auth import verify_firebase_id_token
from .client_logs import build_client_log_entry, read_client_logs, record_client_log
from .config import CLIENT_LOGS_PATH, VALID_STATUSES, WEB_DIR
from .db import row_json
from .ingest import ingest_batch
from .style import (
    assess_post,
    derive_style_from_following,
    improve_style_llm,
    normalize_following,
    normalize_recent_posts,
)


def make_handler(
    pool: ConnectionPool,
    web_dir: Path = WEB_DIR,
    token_verifier: Any = None,
    client_logs_path: Path = CLIENT_LOGS_PATH,
) -> type[BaseHTTPRequestHandler]:
    verify_token = token_verifier or verify_firebase_id_token

    class RadarHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def end_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            super().end_headers()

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

        def _optional_owner(self) -> str:
            auth_hdr = self.headers.get("Authorization") or ""
            if not auth_hdr.startswith("Bearer "):
                return "anon"
            tok = auth_hdr[7:].strip()
            if not tok:
                return "anon"
            try:
                verified = verify_token(tok)
                email = str(verified.get("email") or "").strip().lower()
                uid = str(verified.get("uid") or "").strip()
                return email or uid or "anon"
            except Exception:
                return "anon"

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

        def _serve_static(self, path: str) -> None:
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

        def _get_health(self) -> None:
            try:
                with pool.connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1")
                        cur.fetchone()
                self._send_json(200, {"ok": True, "db": "ok"})
            except Exception as exc:
                self._send_json(503, {"ok": False, "db": str(exc)})

        def _get_runs(self, owner_uid: str) -> None:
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
                    runs = [row_json(r) for r in cur.fetchall()]
            self._send_json(200, {"runs": runs})

        def _get_profiles(self, owner_uid: str) -> None:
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
                    profiles = [row_json(r) for r in cur.fetchall()]
            self._send_json(200, {"profiles": profiles})

        def _get_posts(self, owner_uid: str, qs: Dict[str, List[str]]) -> None:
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
                    posts = [row_json(r) for r in cur.fetchall()]
            self._send_json(200, {"posts": posts})

        def _post_client_log(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 32_768:
                self._send_json(413, {"error": "payload too large"})
                return
            try:
                body = self._read_json()
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
                return
            owner = self._optional_owner()
            entry = build_client_log_entry(body, owner, str(self.headers.get("User-Agent") or ""))
            if not entry["message"]:
                self._send_json(400, {"error": "message is required"})
                return
            record_client_log(entry, log_path=client_logs_path)
            self._send_json(202, {"ok": True})

        def _create_run(self, owner_uid: str, body: Dict[str, Any]) -> None:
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
                    row = row_json(cur.fetchone())
                conn.commit()
            self._send_json(201, {"run": row})

        def _sync_profile(self, owner_uid: str, body: Dict[str, Any]) -> None:
            platform = str(body.get("platform") or "").strip().lower()
            handle = str(body.get("handle") or "").strip().lstrip("@")
            if platform not in ("tiktok", "facebook") or not handle:
                self._send_json(400, {"error": "platform (tiktok|facebook) and handle are required"})
                return
            display_name = str(body.get("display_name") or "").strip()
            bio = str(body.get("bio") or "").strip()
            style_desc = str(body.get("style_description") or "").strip()
            recompute_style = bool(body.get("recompute_style"))
            locale = str(body.get("locale") or "").strip()
            following = normalize_following(body.get("following"))
            recent_posts = normalize_recent_posts(body.get("recent_posts"))
            derived_style = derive_style_from_following(
                bio,
                following,
                recent_posts,
                platform=platform,
                handle=handle,
                display_name=display_name,
                use_llm=recompute_style,
                locale=locale,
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
                    row = row_json(cur.fetchone())
                conn.commit()
            self._send_json(200, {"profile": row})

        def _improve_profile_style(self, owner_uid: str, body: Dict[str, Any]) -> None:
            platform = str(body.get("platform") or "").strip().lower()
            handle = str(body.get("handle") or "").strip().lstrip("@")
            if platform not in ("tiktok", "facebook") or not handle:
                self._send_json(400, {"error": "platform (tiktok|facebook) and handle are required"})
                return
            should_like = [x for x in (body.get("should_like") or []) if isinstance(x, dict)]
            should_avoid = [x for x in (body.get("should_avoid") or []) if isinstance(x, dict)]
            if not should_like and not should_avoid:
                self._send_json(400, {"error": "At least one adjustment in should_like or should_avoid is required"})
                return
            locale = str(body.get("locale") or "").strip()
            current_style = str(body.get("current_style") or "").strip()
            if not current_style:
                with pool.connection() as conn:
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute(
                            "SELECT style_description FROM profiles WHERE owner_uid = %s AND platform = %s AND handle = %s",
                            (owner_uid, platform, handle),
                        )
                        existing = cur.fetchone()
                        if existing:
                            current_style = str(existing.get("style_description") or "").strip()
            improved = improve_style_llm(current_style, should_like, should_avoid, locale=locale)
            if not improved:
                self._send_json(503, {"error": "LLM unavailable to improve style"})
                return
            like_urls = [str(x.get("url") or "").strip() for x in should_like if str(x.get("url") or "").strip()]
            avoid_urls = [str(x.get("url") or "").strip() for x in should_avoid if str(x.get("url") or "").strip()]
            with pool.connection() as conn:
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute(
                        """
                        INSERT INTO profiles (owner_uid, platform, handle, style_description, updated_at)
                        VALUES (%s, %s, %s, %s, NOW())
                        ON CONFLICT (owner_uid, platform, handle) DO UPDATE SET
                            style_description = EXCLUDED.style_description,
                            updated_at = NOW()
                        RETURNING platform, handle, display_name, bio, following_json, style_description, updated_at
                        """,
                        (owner_uid, platform, handle, improved),
                    )
                    row = row_json(cur.fetchone())
                    if like_urls:
                        cur.execute(
                            "UPDATE posts SET liked = TRUE WHERE owner_uid = %s AND url = ANY(%s)",
                            (owner_uid, like_urls),
                        )
                    if avoid_urls:
                        cur.execute(
                            "UPDATE posts SET liked = FALSE, followed = FALSE WHERE owner_uid = %s AND url = ANY(%s)",
                            (owner_uid, avoid_urls),
                        )
                conn.commit()
            self._send_json(200, {"profile": row, "style_description": improved})

        def _assess(self, owner_uid: str, body: Dict[str, Any]) -> None:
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
            result = assess_post(post, style_desc, frame_data_url=frame_data_url)
            self._send_json(200, {**result, "style_description": style_desc})

        def _save_frame(self, owner_uid: str, body: Dict[str, Any]) -> None:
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
                    cur.execute("SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s", (run_id, owner_uid))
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

        def _record_interaction(self, owner_uid: str, body: Dict[str, Any]) -> None:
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
                    cur.execute("SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s", (run_id, owner_uid))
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

        def _update_run_status(self, owner_uid: str, path: str, body: Dict[str, Any]) -> None:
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
                    row = row_json(cur.fetchone())
                conn.commit()
            if row is None:
                self._send_json(404, {"error": "run not found"})
                return
            self._send_json(200, {"run": row})

        def _ingest_batch(self, owner_uid: str, body: Dict[str, Any]) -> None:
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
                    cur.execute("SELECT 1 FROM scan_runs WHERE id = %s AND owner_uid = %s", (run_id, owner_uid))
                    if cur.fetchone() is None:
                        self._send_json(404, {"error": f"run_id not found: {run_id}"})
                        return
            try:
                result = ingest_batch(pool, owner_uid, run_id, platform, raw_payloads, items)
            except psycopg.errors.ForeignKeyViolation:
                self._send_json(404, {"error": f"run_id not found: {run_id}"})
                return
            self._send_json(200, result)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)
            if not path.startswith("/api/"):
                return self._serve_static(path)
            if path == "/api/health":
                return self._get_health()
            user = self._authenticate()
            if user is None:
                return
            owner_uid = user["owner"]
            if path == "/api/me":
                return self._send_json(200, {"uid": user["uid"], "email": user["email"]})
            if path == "/api/runs":
                return self._get_runs(owner_uid)
            if path == "/api/profiles":
                return self._get_profiles(owner_uid)
            if path == "/api/posts":
                return self._get_posts(owner_uid, qs)
            if path == "/api/client-logs":
                try:
                    limit = max(1, min(200, int((qs.get("limit") or ["50"])[0])))
                except ValueError:
                    limit = 50
                return self._send_json(200, {"logs": read_client_logs(owner_uid, limit=limit, log_path=client_logs_path)})
            self._send_json(404, {"error": f"not found: {path}"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            if path == "/api/client-logs":
                return self._post_client_log()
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
                return self._create_run(owner_uid, body)
            if path == "/api/profiles/sync":
                return self._sync_profile(owner_uid, body)
            if path == "/api/profiles/improve-style":
                return self._improve_profile_style(owner_uid, body)
            if path == "/api/assess":
                return self._assess(owner_uid, body)
            if path == "/api/frames":
                return self._save_frame(owner_uid, body)
            if path == "/api/interactions":
                return self._record_interaction(owner_uid, body)
            if path.startswith("/api/runs/") and path.endswith("/status"):
                return self._update_run_status(owner_uid, path, body)
            if path == "/api/ingest/batch":
                return self._ingest_batch(owner_uid, body)
            self._send_json(404, {"error": f"not found: {path}"})

    return RadarHandler
