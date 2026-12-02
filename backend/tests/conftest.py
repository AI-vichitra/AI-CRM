import os
import sys
import tempfile

# These must be set before the app is imported, because it reads them at import time.
# Blank values are deliberate: app/config.py loads backend/.env for any variable that is
# missing, so removing one could connect the tests to the real database or Google account.
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="crm-tests-")
os.environ.update({
    "CONFIG_STORE_PATH": os.path.join(os.environ["DATA_DIR"], "config_store.json"),
    "RUN_BACKGROUND_SCHEDULER": "false",
    "GOOGLE_CLIENT_ID": "test-client-id",
    "GOOGLE_CLIENT_SECRET": "test-client-secret",
    "GOOGLE_REDIRECT_URI": "http://localhost:8000/api/sheets/callback",
    "CORS_ORIGINS": '["http://localhost:3000"]',
    "SMTP_PASSWORD": "",
    "SUPABASE_URL": "",
    "SUPABASE_KEY": "",
    "GOOGLE_API_KEY": "",
    "GOOGLE_CREDENTIALS_JSON": "",
    "CRON_SECRET_KEY": "",
})
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import email
import email.policy
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.services import config_service, db_service, sheets_service
from app.session import SESSION, SESSION_SECONDS, sign
from tests.fake_sheets import FakeSheets

SHEET_URL = "https://docs.google.com/spreadsheets/d/TEST/edit"


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    """Start every test with a new config, an empty database and no network access."""
    for filename in ("config_store.json", "local_overrides.json", "token.json"):
        path = os.path.join(os.environ["DATA_DIR"], filename)
        if os.path.exists(path):
            os.remove(path)
    db_service.init_db()
    connection = sqlite3.connect(db_service.DB_PATH)
    for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
        connection.execute(f"DELETE FROM {table}")
    connection.commit()
    connection.close()
    sheets_service._cache.clear()
    sheets_service._running_reads.clear()  # A read held by a failed test must not be shared with the next

    def no_network(*args, **kwargs):
        raise RuntimeError("Network access is blocked in tests")

    monkeypatch.setattr("httpx.get", no_network)
    monkeypatch.setattr("smtplib.SMTP", no_network)


@pytest.fixture
def use_sheet(monkeypatch):
    """Link the app to an in-memory sheet: use_sheet({"Active Leads": [headings, row, ...]})."""

    def link(tabs, config=None, **options):
        sheets = FakeSheets(tabs, **options)
        monkeypatch.setattr(sheets_service, "_get_service", lambda: sheets)
        sheets_service._cache.clear()
        sheets_service._running_reads.clear()
        config_service.save_config({**config_service.DEFAULT_CONFIG, "sheet_url": SHEET_URL, **(config or {})})
        return sheets

    return link


@pytest.fixture
def outbox(monkeypatch):
    """Turn email on, and collect what's sent instead of sending it, as [(recipients, message), ...]."""
    sent = []

    class FakeSMTP:
        def __init__(self, *args, **kwargs):
            pass

        def starttls(self):
            pass

        def login(self, user, password):
            pass

        def sendmail(self, sender, to, message):
            sent.append((to, email.message_from_string(message, policy=email.policy.default)))

        def quit(self):
            pass

    monkeypatch.setattr("smtplib.SMTP", FakeSMTP)
    monkeypatch.setattr(settings, "smtp_password", "test-password")
    return sent


@pytest.fixture
def api():
    """The API, signed in as Asha."""
    user = {"id": "1", "email": "asha@example.com", "name": "Asha Rao", "picture": ""}
    return TestClient(app, cookies={"user_session": sign(SESSION, user, SESSION_SECONDS)})


@pytest.fixture
def anonymous_api():
    return TestClient(app)


@pytest.fixture
def load(api):
    """Load a tab's leads the way the CRM does: load("Active Leads")."""

    def rows(tab="Active Leads"):
        response = api.get("/api/sheets/data", params={"sheet_range": tab, "bypass_cache": True})
        assert response.status_code == 200, response.text
        return response.json()["rows"]

    return rows


@pytest.fixture
def save(api):
    """Save a lead the way the CRM does, with some fields changed: save(lead, Status="Won")."""

    def send(lead, tab=None, **changes):
        return api.put(
            f"/api/sheets/lead/{lead['_row_num']}",
            params={"sheet_range": tab or lead["_sheet_tab"]},
            json={**lead, **changes},
        )

    return send


@pytest.fixture
def delete(api):
    """Delete a lead the way the CRM does."""

    def send(lead, tab=None):
        params = {"sheet_range": tab or lead["_sheet_tab"], "row_version": lead.get("_row_version") or ""}
        return api.delete(f"/api/sheets/lead/{lead['_row_num']}", params=params)

    return send
