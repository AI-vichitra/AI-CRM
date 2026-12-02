"""Signed values, and the login session kept in the user_session cookie."""
import base64
import hashlib
import hmac
import json
import time
from typing import Optional
from fastapi import Cookie, HTTPException
from app.config import settings

SESSION = "session"
SESSION_SECONDS = 30 * 24 * 60 * 60  # 30 days
OAUTH_STATE = "oauth-state"
OAUTH_STATE_SECONDS = 10 * 60  # 10 minutes

def _signature(purpose: str, payload: str) -> str:
    # Each purpose has its own key, so a sign-in state can't be used as a login cookie or the other way round.
    key = hmac.new((settings.google_client_secret or "").encode(), purpose.encode(), hashlib.sha256).digest()
    return hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()

def sign(purpose: str, data: dict, max_age: int) -> str:
    content = json.dumps({**data, "expires": int(time.time()) + max_age})
    payload = base64.urlsafe_b64encode(content.encode()).decode().rstrip("=")
    return f"{payload}.{_signature(purpose, payload)}"

def read(purpose: str, value: Optional[str]) -> Optional[dict]:
    """Return what sign() stored, or None if the value is missing, invalid or expired."""
    # Anyone can sign a value with a blank secret, so without one nothing can be trusted.
    if not value or not settings.google_client_secret:
        return None
    payload, _, signature = value.rpartition(".")
    if not hmac.compare_digest(signature.encode(), _signature(purpose, payload).encode()):
        return None
    data = json.loads(base64.urlsafe_b64decode(payload + "=="))
    return data if time.time() < data["expires"] else None

def read_session(cookie: Optional[str]) -> Optional[dict]:
    data = read(SESSION, cookie)
    return data if data and data.get("email") else None

def require_session(user_session: Optional[str] = Cookie(None)):
    if not read_session(user_session):
        raise HTTPException(status_code=401, detail="Please sign in to use the CRM.")
