"""End-to-end API, PostgreSQL, tenant-isolation, and client-log self-check."""

from __future__ import annotations

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
from typing import Any, Dict, List, Optional
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from psycopg_pool import ConnectionPool

from .config import get_dsn
from .db import init_schema
from .routes import make_handler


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


def run_check() -> int:
    dsn = get_dsn()
    pool = ConnectionPool(conninfo=dsn, min_size=1, max_size=4, open=True, kwargs={"autocommit": False})
    init_schema(pool)

    def _test_verifier(token: str) -> Dict[str, str]:
        if token == "tok-alice":
            return {"uid": "__radar_check_alice__", "email": "__radar_check_alice__@example.com"}
        if token == "tok-bob":
            return {"uid": "__radar_check_bob__", "email": "__radar_check_bob__@example.com"}
        raise ValueError("invalid test token")

    tmp_log_dir = tempfile.TemporaryDirectory()
    test_log_path = Path(tmp_log_dir.name) / "client_bugs.jsonl"
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0),
        make_handler(pool, token_verifier=_test_verifier, client_logs_path=test_log_path),
    )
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
                "following": [{"handle": "llm_ops", "name": "LLM Ops", "signature": "AI agents and evals"}],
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
            {"platform": "tiktok", "account_handle": "__radar_check_profile__", "topic": "check", "duration_sec": 120},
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
            {"run_id": tt_run_id, "platform": "tiktok", "url": p0["url"], "frame_data_url": "data:image/jpeg;base64,/9j/4AAQSkZJRg=="},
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

        st, log_anon = _http_json(f"{base}/api/client-logs", "POST", {"source": "web", "message": "anon check"})
        assert st == 202 and log_anon["ok"] is True, f"anon log failed: {log_anon}"
        st, log_alice = _http_json(f"{base}/api/client-logs", "POST", {"source": "extension:popup", "message": "alice check"}, token=tok_alice)
        assert st == 202 and log_alice["ok"] is True, f"alice log failed: {log_alice}"
        st, alice_logs = _http_json(f"{base}/api/client-logs?limit=10", token=tok_alice)
        assert st == 200 and any(l["message"] == "alice check" for l in alice_logs["logs"]), f"alice logs failed: {alice_logs}"
        st, bob_logs = _http_json(f"{base}/api/client-logs?limit=10", token=tok_bob)
        assert st == 200 and not any(l["message"] == "alice check" for l in bob_logs["logs"]), f"bob saw alice log: {bob_logs}"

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
        tmp_log_dir.cleanup()
