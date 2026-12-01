import base64
import json
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.session import SESSION, sign
from tests.fake_google import FakeFlow

DASHBOARD = "http://localhost:3000/dashboard"
DAY = 24 * 60 * 60


@pytest.fixture(autouse=True)
def google(monkeypatch):
    monkeypatch.setattr("app.routers.sheets.Flow", FakeFlow)


@pytest.fixture
def browser():
    """A signed-out browser that shows each redirect instead of following it."""
    return TestClient(app, base_url="http://localhost:8000", follow_redirects=False)


def start(browser, mode="login", redirect_url=DASHBOARD):
    """Start Google sign-in and return the state that Google will send back."""
    response = browser.get("/api/sheets/auth", params={"redirect_url": redirect_url, "mode": mode})
    return parse_qs(urlsplit(response.headers["location"]).query)["state"][0]


def finish(browser, state, code="asha-code"):
    return browser.get("/api/sheets/callback", params={"code": code, "state": state})


def session_cookie(browser):
    finish(browser, start(browser))
    return browser.cookies["user_session"].strip('"')


def auth_status(cookie):
    """Ask who is signed in, sending exactly this cookie even if a browser would have dropped it."""
    response = TestClient(app).get("/api/sheets/auth-status", headers={"Cookie": f"user_session={cookie}".encode("latin-1")})
    assert response.status_code == 200, response.text
    return response.json()


def encode(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode()


def test_signing_in_with_google_shows_who_is_signed_in(browser):
    finish(browser, start(browser))

    status = browser.get("/api/sheets/auth-status").json()

    assert status.pop("id")
    assert status == {
        "authenticated": True,
        "email": "asha@example.com",
        "name": "Asha Rao",
        "picture": "https://example.com/asha.png",
    }


@pytest.mark.parametrize("cookie", [
    encode({"id": "1", "email": "asha@example.com", "name": "Asha Rao", "picture": ""}),
    encode({"email": "asha@example.com", "expires": 9999999999}) + ".",
    encode({"email": "asha@example.com", "expires": 9999999999}) + "." + "0" * 64,
    "é.é",
    ".",
    "",
], ids=["old unsigned cookie", "blank signature", "made-up signature", "not ASCII", "only a dot", "empty"])
def test_a_forged_cookie_is_signed_out(cookie):
    assert auth_status(cookie) == {"authenticated": False}


def test_an_altered_cookie_is_signed_out(browser):
    payload, dot, signature = session_cookie(browser).partition(".")
    data = base64.urlsafe_b64decode(payload + "==")
    assert b"asha@example.com" in data

    altered = base64.urlsafe_b64encode(data.replace(b"asha@example.com", b"evil@example.com")).decode()

    assert auth_status(altered[:len(payload)] + dot + signature) == {"authenticated": False}


def test_a_session_ends_after_30_days_even_if_the_cookie_is_kept(browser, monkeypatch):
    cookie = session_cookie(browser)
    now = time.time()

    monkeypatch.setattr("time.time", lambda: now + 30 * DAY - 60)
    assert auth_status(cookie)["authenticated"] is True
    monkeypatch.setattr("time.time", lambda: now + 30 * DAY + 60)
    assert auth_status(cookie) == {"authenticated": False}


@pytest.mark.parametrize("secret", [None, ""])
def test_nobody_is_signed_in_without_a_client_secret(browser, monkeypatch, secret):
    cookie = session_cookie(browser)

    monkeypatch.setattr(settings, "google_client_secret", secret)

    assert auth_status(cookie) == {"authenticated": False}
    # Anyone could sign a cookie with a blank secret.
    blank_secret_cookie = sign(SESSION, {"email": "asha@example.com"}, DAY)
    assert auth_status(blank_secret_cookie) == {"authenticated": False}


@pytest.mark.parametrize("google_redirect_uri, secure", [
    ("https://crm.example.com/api/sheets/callback", True),
    ("http://localhost:8000/api/sheets/callback", False),
])
def test_the_cookie_is_https_only_when_the_site_uses_https(browser, monkeypatch, google_redirect_uri, secure):
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", google_redirect_uri)

    cookie = finish(browser, start(browser)).headers["set-cookie"].lower()

    assert cookie.startswith("user_session=")
    assert ("; secure" in cookie, "; httponly" in cookie) == (secure, True)
