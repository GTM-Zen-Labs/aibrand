"""Client browser/extension bug forwarding storage and live logging."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import threading
from typing import Any, Dict, List

from .config import CLIENT_LOGS_PATH

_CLIENT_LOG_LOCK = threading.Lock()
VALID_LOG_LEVELS = {"error", "warn", "info"}


def build_client_log_entry(body: Dict[str, Any], owner: str, user_agent: str) -> Dict[str, Any]:
    level = str(body.get("level") or "error").strip().lower()
    if level not in VALID_LOG_LEVELS:
        level = "error"
    ctx_raw = body.get("context")
    ctx: Dict[str, Any] = {}
    if isinstance(ctx_raw, dict):
        serialized = json.dumps(ctx_raw, ensure_ascii=False)
        ctx = ctx_raw if len(serialized) <= 2000 else {"truncated": serialized[:2000]}
    return {
        "ts": datetime.now(timezone.utc).isoformat(),
        "owner": owner,
        "source": str(body.get("source") or "unknown").strip()[:64],
        "level": level,
        "message": str(body.get("message") or "").strip()[:2000],
        "stack": str(body.get("stack") or "").strip()[:4000],
        "url": str(body.get("url") or "").strip()[:500],
        "user_agent": user_agent[:200],
        "context": ctx,
    }


def record_client_log(entry: Dict[str, Any], log_path: Path = CLIENT_LOGS_PATH) -> None:
    line = json.dumps(entry, ensure_ascii=False)
    with _CLIENT_LOG_LOCK:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    first_stack = ""
    stack = str(entry.get("stack") or "").strip()
    if stack:
        first_stack = f" | {stack.splitlines()[0][:180]}"
    print(
        f"[client-bug][{entry.get('source', 'unknown')}][{entry.get('owner', 'anon')}] "
        f"{str(entry.get('message', ''))[:300]}{first_stack}",
        file=sys.stderr,
        flush=True,
    )


def read_client_logs(
    owner: str,
    limit: int = 50,
    log_path: Path = CLIENT_LOGS_PATH,
) -> List[Dict[str, Any]]:
    if not log_path.is_file():
        return []
    with _CLIENT_LOG_LOCK:
        lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    out: List[Dict[str, Any]] = []
    for raw in reversed(lines):
        if not raw.strip():
            continue
        try:
            item = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict) and item.get("owner") in (owner, "anon"):
            out.append(item)
            if len(out) >= limit:
                break
    return out
