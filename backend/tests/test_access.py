import re

import pytest

from app.main import app

NO_SIGN_IN_NEEDED = {
    ("GET", "/api/sheets/auth"),
    ("GET", "/api/sheets/callback"),
    ("GET", "/api/sheets/auth-status"),
    ("POST", "/api/sheets/signout"),
}


def test_every_api_route_needs_sign_in_except_the_sign_in_routes(anonymous_api):
    answered = set()
    for route in app.routes:
        if not route.path.startswith("/api"):
            continue
        path = re.sub(r"{\w+}", "1", route.path)
        for method in route.methods:
            if anonymous_api.request(method, path, follow_redirects=False).status_code != 401:
                answered.add((method, route.path))

    assert answered == NO_SIGN_IN_NEEDED


def test_only_signed_in_people_can_change_leads(use_sheet, load, api, anonymous_api):
    rows = [["Date", "Company"], ["01-11-2026", "Acme"]]
    sheets = use_sheet({"Active Leads": rows})
    version = {"row_version": load()[0]["_row_version"]}

    assert anonymous_api.delete("/api/sheets/lead/2", params=version).status_code == 401
    assert sheets.tabs["Active Leads"] == rows
    assert api.delete("/api/sheets/lead/2", params=version).status_code == 200
    assert sheets.tabs["Active Leads"] == rows[:1]


@pytest.mark.parametrize("secret, sent, status", [
    ("cron-key", "cron-key", 200),
    ("cron-key", "wrong-key", 401),
    ("cron-key", None, 401),
    ("", "", 401),
    ("", None, 401),
    (None, "cron-key", 401),
], ids=["right key", "wrong key", "no key sent", "blank key", "no key set or sent", "key not set"])
def test_a_scheduler_needs_the_cron_key_to_send_reminders(anonymous_api, monkeypatch, secret, sent, status):
    if secret is None:
        monkeypatch.delenv("CRON_SECRET_KEY")
    else:
        monkeypatch.setenv("CRON_SECRET_KEY", secret)
    headers = {} if sent is None else {"X-Cron-Key": sent}

    response = anonymous_api.post("/api/dashboard/trigger-reminders", headers=headers)

    assert response.status_code == status
    if status == 200:
        assert response.json()["status"] == "success"


def test_a_signed_in_person_can_send_reminders_when_no_cron_key_is_set(api):
    response = api.post("/api/dashboard/trigger-reminders")

    assert (response.status_code, response.json()["status"]) == (200, "success")
