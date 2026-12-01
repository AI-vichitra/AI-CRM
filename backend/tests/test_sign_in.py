import base64
import json
import os
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.session import SESSION, sign
from tests.fake_google import FakeFlow

DASHBOARD = "http://localhost:3000/dashboard"
ADMIN = "http://localhost:3000/admin"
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


def connected_account():
    """The refresh token that the CRM uses for Google Sheets, or None if it isn't connected."""
    path = os.path.join(os.environ["DATA_DIR"], "token.json")
    if not os.path.exists(path):
        return None
    with open(path) as file:
        return json.load(file)["refresh_token"]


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


def test_signing_in_returns_to_the_page_without_connecting_sheets(browser):
    response = finish(browser, start(browser))

    assert response.headers["location"] == "http://localhost:3000/dashboard?auth=success"
    assert connected_account() is None


def test_a_signed_in_person_can_connect_any_google_account_to_sheets(browser):
    finish(browser, start(browser))

    response = finish(browser, start(browser, "sheets", ADMIN), "ben-code")

    assert response.headers["location"] == "http://localhost:3000/admin?auth=success"
    assert connected_account() == "ben-code-refresh"


def test_connecting_sheets_while_signed_out_goes_to_the_login_page(browser):
    response = browser.get("/api/sheets/auth", params={"redirect_url": ADMIN, "mode": "sheets"})

    assert_sent_to_login(response)


def assert_sent_to_login(response, origin="http://localhost:3000"):
    assert response.status_code == 307
    location = urlsplit(response.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{origin}/login"
    query = parse_qs(location.query)
    assert query["auth"] == ["failure"]
    assert query["error"][0]


@pytest.mark.parametrize("redirect_url", [ADMIN, "http://localhost:3000/settings", f"{DASHBOARD}?_mode=sheets"])
def test_words_in_the_page_address_never_connect_sheets(browser, redirect_url):
    response = finish(browser, start(browser, "login", redirect_url))

    assert response.headers["location"].startswith(redirect_url)
    assert connected_account() is None


@pytest.mark.parametrize("state", [
    f"{ADMIN}?_mode=sheets",
    "https://evil.example/",
    encode({"redirect_url": ADMIN, "mode": "sheets", "email": "asha@example.com", "expires": 9999999999}) + "." + "0" * 64,
    "é.é",
], ids=["old unsigned state", "outside address", "made-up signature", "not ASCII"])
def test_a_forged_state_is_rejected(browser, state):
    finish(browser, start(browser))

    response = finish(browser, state, "ben-code")

    assert_sent_to_login(response)
    assert connected_account() is None
    assert browser.get("/api/sheets/auth-status").json()["email"] == "asha@example.com"


@pytest.mark.parametrize("position", [10, -1], ids=["content", "end"])
def test_an_altered_state_is_rejected(browser, position):
    finish(browser, start(browser))
    state = list(start(browser, "sheets", ADMIN))

    state[position] = "0" if state[position] != "0" else "1"

    assert_sent_to_login(finish(browser, "".join(state)))
    assert connected_account() is None


def test_a_state_expires_after_10_minutes(browser, monkeypatch):
    state = start(browser)
    now = time.time()

    monkeypatch.setattr("time.time", lambda: now + 9 * 60)
    assert finish(browser, state).headers["location"] == "http://localhost:3000/dashboard?auth=success"
    monkeypatch.setattr("time.time", lambda: now + 11 * 60)
    assert_sent_to_login(finish(browser, state))


@pytest.mark.parametrize("victim_code", ["ben-code", None], ids=["signed in as someone else", "signed out"])
def test_another_persons_state_never_connects_sheets(browser, victim_code):
    finish(browser, start(browser))
    state = start(browser, "sheets", ADMIN)
    victim = TestClient(app, base_url="http://localhost:8000", follow_redirects=False)
    if victim_code:
        finish(victim, start(victim), victim_code)
    before = victim.get("/api/sheets/auth-status").json()

    response = finish(victim, state)

    assert parse_qs(urlsplit(response.headers["location"]).query)["auth"] == ["failure"]
    assert connected_account() is None
    assert victim.get("/api/sheets/auth-status").json() == before


def test_a_session_and_a_state_cannot_replace_each_other(browser):
    cookie = session_cookie(browser)
    state = start(browser, "sheets", ADMIN)

    assert auth_status(state) == {"authenticated": False}
    assert_sent_to_login(finish(browser, cookie))


OUTSIDE_ADDRESSES = [
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "http://localhost:3000.evil.example/",
    "http://localhost:3000@evil.example/",
    "http://localhost:3000\\@evil.example/",
    "https://crm.example.com.evil.example/",
    "https://crm.example.com@evil.example/",
    "javascript:alert(1)",
    ":///evil.example/",
    "",
]


@pytest.mark.parametrize("google_redirect_uri, cors_origins, site", [
    ("http://localhost:8000/api/sheets/callback", ["http://localhost:3000"], "http://localhost:3000"),
    ("https://crm.example.com/api/sheets/callback", ["http://localhost:3000"], "https://crm.example.com"),
    ("https://crm.example.com/api/sheets/callback", ["*", ""], "https://crm.example.com"),
], ids=["local", "production", "production with unusual CORS_ORIGINS"])
@pytest.mark.parametrize("redirect_url", OUTSIDE_ADDRESSES)
def test_signing_in_never_goes_to_another_site(browser, monkeypatch, google_redirect_uri, cors_origins, site, redirect_url):
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", google_redirect_uri)
    monkeypatch.setattr(settings, "cors_origins", cors_origins)

    response = finish(browser, start(browser, "login", redirect_url))

    assert response.headers["location"] == f"{site}/dashboard?auth=success"


@pytest.mark.parametrize("redirect_url", [
    "https://crm.example.com/dashboard?tab=proposals",
    "https://crm-test.example.com/dashboard?tab=proposals",
])
def test_signing_in_returns_to_any_of_the_sites_own_addresses(browser, monkeypatch, redirect_url):
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", "https://crm.example.com/api/sheets/callback")
    monkeypatch.setattr(settings, "cors_origins", ["https://crm-test.example.com"])

    response = finish(browser, start(browser, "login", redirect_url))

    assert response.headers["location"] == f"{redirect_url}&auth=success"


def test_a_rejected_state_goes_to_the_production_login_page(browser, monkeypatch):
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", "https://crm.example.com/api/sheets/callback")

    assert_sent_to_login(finish(browser, "made-up"), "https://crm.example.com")


@pytest.mark.parametrize("mode, page", [("login", DASHBOARD), ("sheets", ADMIN)])
def test_cancelling_google_sign_in_returns_to_the_page_with_a_message(browser, mode, page):
    finish(browser, start(browser))
    state = start(browser, mode, f"{page}?tab=proposals")

    response = browser.get("/api/sheets/callback", params={"error": "access_denied", "state": state})

    assert response.status_code == 307
    assert response.headers["location"] == (
        f"{page}?tab=proposals&auth=failure&error=Google%20sign-in%20was%20cancelled.%20Please%20try%20again."
    )
    assert connected_account() is None


@pytest.mark.parametrize("params", [
    {"error": "access_denied", "state": "made-up"},
    {"error": "access_denied"},
    {},
], ids=["cancelled with a made-up state", "cancelled without a state", "nothing sent"])
def test_a_callback_without_a_code_or_valid_state_goes_to_the_login_page(browser, params):
    assert_sent_to_login(browser.get("/api/sheets/callback", params=params))


@pytest.mark.parametrize("params", [{"error": "<b>server_error</b>"}, {}], ids=["another error", "no code or error"])
def test_other_google_errors_show_our_own_message(browser, params):
    response = browser.get("/api/sheets/callback", params={**params, "state": start(browser)})

    assert response.status_code == 307
    assert response.headers["location"] == (
        "http://localhost:3000/dashboard?auth=failure&error=Google%20sign-in%20failed.%20Please%20try%20again."
    )
