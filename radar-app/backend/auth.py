"""Firebase ID token verification for radar-app API requests."""

from __future__ import annotations

from typing import Dict

from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token

from .config import get_firebase_project_id

_GOOGLE_AUTH_REQUEST = google_requests.Request()


def verify_firebase_id_token(token: str) -> Dict[str, str]:
    project_id = get_firebase_project_id()
    if not project_id:
        raise RuntimeError("Firebase auth not configured on server (missing FIREBASE_PROJECT_ID)")
    claims = google_id_token.verify_firebase_token(token, _GOOGLE_AUTH_REQUEST, audience=project_id)
    uid = str(claims.get("uid") or claims.get("user_id") or claims.get("sub") or "").strip()
    if not uid:
        raise ValueError("Token missing uid")
    email = str(claims.get("email") or "").strip().lower()
    return {"uid": uid, "email": email}
