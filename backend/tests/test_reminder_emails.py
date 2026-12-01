"""Reminder emails go to whoever is in the first email column, so showing a value under more names could email clients."""
import json
import os
from datetime import datetime, timedelta

import pytest

from app.config import settings

SEPTEMBER = "Active Leads from Sept "


@pytest.fixture
def emailed(api, monkeypatch):
    """Send the reminders and return who they went to."""
    recipients = []

    class FakeSMTP:
        def __init__(self, *args, **kwargs):
            pass

        def __getattr__(self, name):
            return lambda *args, **kwargs: None

        def sendmail(self, sender, to, message):
            recipients.extend(to)

    monkeypatch.setattr("smtplib.SMTP", FakeSMTP)
    monkeypatch.setattr(settings, "smtp_password", "test-password")

    def send():
        recipients.clear()
        assert api.post("/api/dashboard/trigger-reminders").status_code == 200
        return recipients

    return send


@pytest.mark.parametrize("active_headings, september_headings, stage", [
    (["Deadline", "Company POC Email ID"], ["Deadline", "Email Id"], "Proposal to be Sent"),
    (["Deadline", "POC email"], ["Deadline", "Cog POC Email"], "Proposal to be Sent"),
    (["Deadline", "POC email"], ["Due Date", "POC email"], "Proposal to be Sent"),
    (["Follow up date", "POC email"], ["Follow Up Date (Latest )", "POC email"], "Contacted"),
])
def test_a_value_under_another_name_does_not_send_an_email(
    use_sheet, load, emailed, active_headings, september_headings, stage
):
    tomorrow = (datetime.utcnow() + timedelta(days=1, hours=5, minutes=30)).strftime("%d-%m-%Y")
    use_sheet({
        "Active Leads": [["Company", "Stage", *active_headings], ["Acme", stage, tomorrow, "acme@example.com"]],
        SEPTEMBER: [["Company", "Lead Status", *september_headings], ["Globex", stage, tomorrow, "globex@example.com"]],
    })
    # The screens still show Globex's values under the other tab's names.
    globex = next(lead for lead in load() if lead["Company"] == "Globex")
    assert [globex[name] for name in active_headings] == [tomorrow, "globex@example.com"]

    assert emailed() == ["acme@example.com"]


def test_an_address_under_a_later_heading_does_not_send_an_email(use_sheet, load, emailed):
    tomorrow = (datetime.utcnow() + timedelta(days=1, hours=5, minutes=30)).strftime("%d-%m-%Y")
    use_sheet({
        "Active Leads": [
            ["Company", "Stage", "Deadline", "Company POC Email ID", "Email Id"],
            ["Acme", "Proposal to be Sent", tomorrow, "acme@example.com", ""],
            ["Globex", "Proposal to be Sent", tomorrow, "", "globex@example.com"],
        ],
    })
    assert [lead["Company POC Email ID"] for lead in load()] == ["acme@example.com", "globex@example.com"]

    assert emailed() == ["acme@example.com"]


TOMORROW = (datetime.utcnow() + timedelta(days=1, hours=5, minutes=30)).strftime("%d-%m-%Y")
STAGE = "Proposal to be Sent"
EMAIL_NAMES = ["Email Id", "Email", "Company POC Email ID"]


def local_file():
    with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), encoding="utf-8") as file:
        return json.load(file)


def write_local_file(changes):
    with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), "w", encoding="utf-8") as file:
        json.dump({"updated": {}, "added": [], "deleted": [], **changes}, file)


class TestLocalChanges:
    """The first email column is for a client, and it's only on Active Leads."""

    def tabs(self):
        return {
            "Active Leads": [["Company", "Stage", "Deadline", "Company POC Email ID"], ["Acme", STAGE, TOMORROW, "acme@x"]],
            SEPTEMBER: [["Company", "Lead Status", "Deadline", "Email Id"], ["Globex", STAGE, TOMORROW, "old@globex"]],
        }

    def lead(self, load, company):
        return next(lead for lead in load() if lead["Company"] == company)

    @pytest.mark.parametrize("edited", EMAIL_NAMES)
    def test_editing_an_email_saves_only_its_column_and_emails_no_one_new(self, use_sheet, load, save, emailed, edited):
        sheets = use_sheet(self.tabs(), read_only=True)
        assert emailed() == ["acme@x"]

        assert save(self.lead(load, "Globex"), **{edited: "new@globex"}).json()["local_fallback"] is True

        assert emailed() == []  # Each reminder is only sent once, so anyone here would be new.
        assert local_file()["updated"] == {"active leads from sept!2": {"Email Id": "new@globex"}}
        assert [self.lead(load, "Globex")[name] for name in EMAIL_NAMES] == ["new@globex"] * 3
        assert sheets.tabs == self.tabs()

    def test_a_locally_added_lead(self, use_sheet, load, api, save, emailed):
        use_sheet(self.tabs(), read_only=True)
        added = {"Company": "Local", "Stage": STAGE, "Deadline": TOMORROW, "Email Id": "local@x"}
        api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json=added)
        assert emailed() == ["acme@x"]
        assert self.lead(load, "Local")["Company POC Email ID"] == "local@x"

        save(self.lead(load, "Local"), **{"Company POC Email ID": "new@x"})

        assert emailed() == []
        assert local_file()["added"] == [{**added, "Email Id": "new@x", "_row_num": -1, "_sheet_tab": "Active Leads"}]
        assert self.lead(load, "Local")["Company POC Email ID"] == "new@x"

    @pytest.mark.parametrize("company, address, saved", [
        ("Globex", "new@globex", {"updated": {"active leads from sept!2": dict.fromkeys(EMAIL_NAMES, "new@globex")}}),
        ("Globex", "new@globex", {"updated": {"10002": dict.fromkeys(EMAIL_NAMES, "new@globex")}}),
        ("Local", "local@x", {"added": [{
            "Company": "Local", "Stage": STAGE, "Deadline": TOMORROW, "_row_num": -1, "_sheet_tab": "Active Leads",
            **dict.fromkeys(EMAIL_NAMES, "local@x"),
        }]}),
    ], ids=["edit", "edit from an old file", "added lead"])
    def test_copies_that_were_already_saved(self, use_sheet, load, emailed, company, address, saved):
        use_sheet(self.tabs(), read_only=True)
        write_local_file(saved)

        assert emailed() == ["acme@x"]
        assert [self.lead(load, company)[name] for name in EMAIL_NAMES] == [address] * 3

    @pytest.mark.parametrize("active, september, stage", [
        ("Deadline", "Due Date", STAGE),
        ("Follow up date", "Follow Up Date (Latest )", "Contacted"),
    ])
    @pytest.mark.parametrize("already_saved", [False, True])
    def test_a_date(self, use_sheet, load, save, emailed, active, september, stage, already_saved):
        use_sheet({
            "Active Leads": [["Company", "Stage", active, "POC email"], ["Acme", stage, TOMORROW, "acme@x"]],
            SEPTEMBER: [["Company", "Lead Status", september, "POC email"], ["Globex", stage, "01-01-2030", "globex@x"]],
        }, read_only=True)
        if already_saved:
            write_local_file({"updated": {"active leads from sept!2": {active: TOMORROW, september: TOMORROW}}})
        else:
            save(self.lead(load, "Globex"), **{active: TOMORROW})
            assert local_file()["updated"] == {"active leads from sept!2": {september: TOMORROW}}

        assert emailed() == ["acme@x"]
        assert [self.lead(load, "Globex")[name] for name in (active, september)] == [TOMORROW, TOMORROW]

    def test_a_different_value_saved_by_the_old_version_is_still_shown(self, use_sheet, load):
        use_sheet({"Active Leads": [["Company", "Due"], ["Acme", "01-12-2026"]]}, read_only=True)
        write_local_file({"updated": {"2": {"Company": "Acme", "Deadline": "09-12-2026", "Due": "01-12-2026"}}})

        assert (load()[0]["Deadline"], load()[0]["Due"]) == ("09-12-2026", "01-12-2026")


def test_reminders_read_two_digit_years_and_dates_with_text_after_them(use_sheet, emailed):
    short_date = f"{TOMORROW[:6]}{TOMORROW[-2:]}"  # Such as 02-12-26
    use_sheet({"Active Leads": [
        ["Company", "Stage", "Follow up date", "POC email"],
        ["Acme", "Contacted", short_date, "short@cog"],
        ["Globex", "Contacted", f"{TOMORROW} call after lunch", "text@cog"],
        ["Initech", "Contacted", f"{short_date} call after lunch", "both@cog"],
    ]})

    assert emailed() == ["short@cog", "text@cog", "both@cog"]
