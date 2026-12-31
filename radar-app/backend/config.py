"""Shared paths, constants, and environment helpers for radar-app."""

from __future__ import annotations

import os
from pathlib import Path
import re
import sys

APP_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = APP_DIR.parent
TOOLS_DIR = REPO_ROOT / "tools"
WEB_DIR = APP_DIR / "web"
SCHEMA_PATH = APP_DIR / "schema.sql"
CLIENT_LOGS_PATH = REPO_ROOT / "local" / "radar_app" / "client_bugs.jsonl"

DEFAULT_DSN = "postgresql://radar:radar@127.0.0.1:5433/radar"
VALID_STATUSES = {"running", "paused_checkpoint", "done", "stopped"}
LIKE_THRESHOLD = 1.5
FOLLOW_THRESHOLD = 2.1

RADAR_VIBE_CRITERIA = [
    "Off-vibe: unrelated promo/ad, spam, or matches the profile's Avoid list.",
    "Weak or generic overlap only (vague quote or hashtag stuffing without real depth).",
    "Clear match to any topic in Core topics or Adjacent interests with compatible tone.",
    "Strong direct match: substantive, authentic content or peer creator squarely inside Core topics or Adjacent interests.",
]

WORD_RE = re.compile(r"[\w\u00C0-\u1EF9]{2,}", re.UNICODE)
STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "have",
    "your", "about", "like", "follow", "video", "reels", "tiktok", "facebook",
    "của", "và", "là", "cho", "các", "những", "với", "trong", "một", "này",
}


def ensure_tools_path() -> None:
    """Append tools/ and repo root without shadowing radar-app/backend."""
    for p in (str(TOOLS_DIR), str(REPO_ROOT)):
        if p not in sys.path:
            sys.path.append(p)


def load_dotenv(path: Path) -> None:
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


def get_firebase_project_id() -> str:
    return (
        os.environ.get("FIREBASE_PROJECT_ID")
        or os.environ.get("VITE_FIREBASE_PROJECT_ID")
        or ""
    ).strip()
