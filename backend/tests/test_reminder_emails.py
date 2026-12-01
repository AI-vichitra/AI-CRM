"""Reminder emails go to whoever is in the first email column, so showing a value under more names could email clients."""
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
