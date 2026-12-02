"""
How many Google Sheets reads the CRM makes, and that saving fewer never shows old leads.

Every CRM user shares one Google account, and Google allows it 60 reads a minute.
"""
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.services import sheets_service
from tests.fake_sheets import http_error

ACTIVE, SEPTEMBER, INTERNAL, PR = "Active Leads", "Active Leads from Sept ", "Internal Leads", "PR Leads"
HEADINGS = ["Date", "Company", "Requirement", "Status"]


def tabs():
    return {
        ACTIVE: [HEADINGS, ["01-11-2026", "Acme", "SEO", "Warm"], ["02-11-2026", "Globex", "Web", "Hot"]],
        SEPTEMBER: [HEADINGS, ["03-09-2026", "Initech", "SEO", "Warm"]],
        INTERNAL: [HEADINGS, ["04-11-2026", "Umbrella", "SEO", "Warm"]],
        PR: [HEADINGS, ["05-11-2026", "Hooli", "PR", "Warm"]],
    }


def leads(rows):
    return [(row["Company"], row["Status"], row["_is_hidden"]) for row in rows]


@pytest.fixture
def sheets(use_sheet):
    return use_sheet(tabs())


@pytest.fixture
def reload(api, sheets, monkeypatch):
    """
    Reload the dashboard as the page does after a change, or for Sync Now: four requests at once.

    The browser sends them together, so Google's replies are held until all four requests have arrived,
    then take a moment more, as they do from Google. On a busy machine a request can otherwise start late.
    """
    requests = [
        ("/api/dashboard/summary", {"bypass_cache": True}),
        *(("/api/sheets/data", {"sheet_range": tab, "bypass_cache": True}) for tab in (ACTIVE, INTERNAL, PR)),
    ]
    arrived, all_arrived, reloading = [], threading.Event(), threading.Event()
    fetch_sheet_data = sheets_service.fetch_sheet_data

    def count_arrivals(*args, **kwargs):
        arrived.append(args)
        if len(arrived) >= len(requests):
            all_arrived.set()
        return fetch_sheet_data(*args, **kwargs)

    def hold_reply(tab):
        if reloading.is_set():
            all_arrived.wait(5)
            time.sleep(0.2)

    monkeypatch.setattr(sheets_service, "fetch_sheet_data", count_arrivals)
    sheets.on_reply = hold_reply

    def send():
        arrived.clear()
        all_arrived.clear()
        reloading.set()
        try:
            with ThreadPoolExecutor(len(requests)) as pool:
                responses = list(pool.map(lambda request: api.get(request[0], params=request[1]), requests))
        finally:
            reloading.clear()
        assert [(r.status_code, r.json().get("error")) for r in responses] == [(200, None)] * len(requests)
        return {tab: leads(response.json()["rows"]) for tab, response in zip((ACTIVE, INTERNAL, PR), responses[1:])}

    return send


def test_a_change_and_the_reload_after_it_use_few_reads(sheets, load, save, reload):
    acme = next(lead for lead in load(ACTIVE) if lead["Company"] == "Acme")
    sheets.reads.clear()

    assert save(acme, Status="Hot").status_code == 200
    shown = reload()

    assert shown[ACTIVE] == [("Initech", "Warm", False), ("Acme", "Hot", False), ("Globex", "Hot", False)]
    # The save reads the tab list, the tab, and the row after writing it. The reload reads the tab list
    # with the hidden rows once, and each of the four tabs once.
    assert len(sheets.reads) <= 8, sheets.reads


def test_sync_now_uses_few_reads(sheets, reload):
    reload()
    sheets.reads.clear()

    reload()

    assert len(sheets.reads) <= 5, sheets.reads


def test_sync_now_shows_changes_made_in_the_sheet(sheets, reload):
    reload()
    sheets.tabs[ACTIVE][1][3] = "Lost"
    sheets.tabs[SEPTEMBER][1][3] = "Hot"
    sheets.tabs[INTERNAL].append(["06-11-2026", "Stark", "Web", "Warm"])
    sheets.tabs[PR][1][3] = "Won"
    sheets.hidden = {ACTIVE: {3}}

    assert reload() == {
        ACTIVE: [("Initech", "Hot", False), ("Acme", "Lost", False), ("Globex", "Hot", True)],
        INTERNAL: [("Umbrella", "Warm", False), ("Stark", "Warm", False)],
        PR: [("Hooli", "Won", False)],
    }


def test_leads_loaded_without_the_tab_list_are_not_kept(use_sheet, load, api):
    sheets = use_sheet(tabs(), hidden={ACTIVE: {3}})

    def fail_once(tab):
        if tab is None:
            sheets.on_reply = lambda tab: None
            raise http_error(429, "Quota exceeded for quota metric 'Read requests'")

    sheets.on_reply = fail_once
    load(ACTIVE)  # Without the tab list, the hidden rows and the September tab aren't known
    opened_again = api.get("/api/sheets/data", params={"sheet_range": ACTIVE}).json()["rows"]

    assert leads(opened_again) == [("Initech", "Warm", False), ("Acme", "Warm", False), ("Globex", "Hot", True)]


class TestAReadStillOnItsWay:
    """A Sync Now read that Google answered before a save, but whose reply hasn't arrived yet."""

    @pytest.fixture
    def sync_now(self, api):
        """sync_now.start() starts a Sync Now of Active Leads and holds Google's reply. sync_now.finish() lets it arrive."""
        reply_made, arrive = threading.Event(), threading.Event()
        request = threading.Thread(
            target=api.get, args=("/api/sheets/data",), kwargs={"params": {"sheet_range": ACTIVE, "bypass_cache": True}}
        )

        class SyncNow:
            def start(self, sheets):
                def hold_the_first_reply(tab):
                    if tab == ACTIVE and not reply_made.is_set():
                        reply_made.set()
                        arrive.wait(5)

                sheets.on_reply = hold_the_first_reply
                request.start()
                assert reply_made.wait(5)

            def finish(self):
                arrive.set()
                request.join(5)

        yield SyncNow()
        arrive.set()

    def test_it_is_not_shown_after_a_save(self, use_sheet, load, save, api, sync_now):
        sheets = use_sheet(tabs())
        acme = next(lead for lead in load(ACTIVE) if lead["Company"] == "Acme")
        sync_now.start(sheets)

        assert save(acme, Status="Hot").status_code == 200
        after_the_save = leads(load(ACTIVE))
        sync_now.finish()
        opened_again = leads(api.get("/api/sheets/data", params={"sheet_range": ACTIVE}).json()["rows"])

        expected = [("Initech", "Warm", False), ("Acme", "Hot", False), ("Globex", "Hot", False)]
        assert (after_the_save, opened_again) == (expected, expected)

    def test_a_save_reads_the_row_itself(self, use_sheet, load, save, sync_now):
        sheets = use_sheet(tabs())
        acme = next(lead for lead in load(ACTIVE) if lead["Company"] == "Acme")
        sync_now.start(sheets)
        sheets.tabs[ACTIVE][1][3] = "Lost"  # Someone else's change, made after Google answered the Sync Now

        response = save(acme, Status="Hot")
        sync_now.finish()

        assert response.status_code == 409
        assert sheets.tabs == {**tabs(), ACTIVE: [HEADINGS, ["01-11-2026", "Acme", "SEO", "Lost"], tabs()[ACTIVE][2]]}
