import pytest

from app.services import config_service
from tests.conftest import SHEET_URL

CSV = "Date,Company,Status\n01-11-2026,Acme,Hot\n02-11-2026,Globex,Warm\n"


class Reply:
    status_code = 200
    text = CSV


@pytest.fixture
def public_sheet(monkeypatch):
    """A sheet Google Sheets can't read with the account, but whose public CSV link works. Returns the CSV links asked for."""
    asked = []
    monkeypatch.setattr("httpx.get", lambda url, **kwargs: asked.append(url) or Reply())
    config_service.save_config({**config_service.DEFAULT_CONFIG, "sheet_url": SHEET_URL})
    return asked


def shown(api, tab, **params):
    return api.get("/api/sheets/data", params={"sheet_range": tab, "bypass_cache": True, **params}).json()


def test_the_public_copy_shows_only_the_main_tab(api, public_sheet):
    main = shown(api, "Active Leads")
    other = shown(api, "PR Leads")

    assert [(r["Company"], r["_sheet_tab"]) for r in main["rows"]] == [("Acme", "Active Leads"), ("Globex", "Active Leads")]
    # The link is for one tab, so it is not the PR Leads tab. An error beats showing the wrong leads.
    assert other["rows"] == []
    assert "PR Leads" in other["error"]
    assert len(public_sheet) == 1


def test_the_main_tab_is_the_saved_range_ignoring_capitals(api, public_sheet):
    config_service.update_config({"sheet_range": "Sheet1"})

    assert [r["Company"] for r in shown(api, "SHEET1")["rows"]] == ["Acme", "Globex"]


def test_test_connection_of_another_link_allows_the_requested_tab(api, public_sheet):
    response = api.post("/api/config/test-connection", json={
        "sheet_url": "https://docs.google.com/spreadsheets/d/OTHER/edit#gid=5", "sheet_range": "PR Leads",
    })

    assert response.status_code == 200
    assert response.json()["row_count"] == 2
