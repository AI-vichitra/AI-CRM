"""Reminder emails only go to the Cog owner. They use each lead's own columns, not the extra names values are shown under."""
import json
import os
from datetime import timedelta

import pytest

from tests.clock import TODAY, fixed_clock

pytestmark = pytest.mark.usefixtures("fixed_clock")

SEPTEMBER = "Active Leads from Sept "


@pytest.fixture
def emailed(api, outbox):
    """Send the reminders and return who they went to."""

    def send():
        outbox.clear()
        assert api.post("/api/dashboard/trigger-reminders").status_code == 200
        return [address for recipients, _ in outbox for address in recipients]

    return send


@pytest.mark.parametrize("active_headings, september_headings, stage, recipients", [
    (["Deadline", "Company POC Email ID"], ["Deadline", "Email Id"], "Proposal to be Sent", []),
    (["Deadline", "POC email"], ["Deadline", "Cog POC Email"], "Proposal to be Sent",
     ["globex@example.com", "acme@example.com"]),  # Each owner's email is in its own tab's column.
    (["Deadline", "POC email"], ["Due Date", "POC email"], "Proposal to be Sent", ["acme@example.com"]),
    (["Follow up date", "POC email"], ["Follow Up Date (Latest )", "POC email"], "Contacted", ["acme@example.com"]),
])
def test_a_value_under_another_name_does_not_send_an_email(
    use_sheet, load, emailed, active_headings, september_headings, stage, recipients
):
    tomorrow = (TODAY + timedelta(days=1)).strftime("%d-%m-%Y")
    use_sheet({
        "Active Leads": [["Company", "Stage", *active_headings], ["Acme", stage, tomorrow, "acme@example.com"]],
        SEPTEMBER: [["Company", "Lead Status", *september_headings], ["Globex", stage, tomorrow, "globex@example.com"]],
    })
    # The screens still show Globex's values under the other tab's names.
    globex = next(lead for lead in load() if lead["Company"] == "Globex")
    assert [globex[name] for name in active_headings] == [tomorrow, "globex@example.com"]

    assert emailed() == recipients


def test_an_address_under_a_later_heading_does_not_send_an_email(use_sheet, load, emailed):
    tomorrow = (TODAY + timedelta(days=1)).strftime("%d-%m-%Y")
    use_sheet({
        "Active Leads": [
            ["Company", "Stage", "Deadline", "Company POC Email ID", "Email Id"],
            ["Acme", "Proposal to be Sent", tomorrow, "acme@example.com", ""],
            ["Globex", "Proposal to be Sent", tomorrow, "", "globex@example.com"],
        ],
    })
    assert [lead["Company POC Email ID"] for lead in load()] == ["acme@example.com", "globex@example.com"]

    assert emailed() == []


TOMORROW = (TODAY + timedelta(days=1)).strftime("%d-%m-%Y")
STAGE = "Proposal to be Sent"
EMAIL_NAMES = ["Email Id", "Email", "Company POC Email ID"]


def test_reminders_skip_closed_leads_but_keep_open_cold_leads(use_sheet, emailed):
    use_sheet({
        "Active Leads": [
            ["Company", "Stage", "Status", "Follow up date", "Deadline", "POC email"],
            ["Won Deal", "Closed Won", "", TOMORROW, "", "won@example.com"],
            ["Lost Deal", "Lost", "", TOMORROW, "", "lost@example.com"],
            ["Dropped Deal", STAGE, "Dropped", "", TOMORROW, "dropped@example.com"],
            ["Open Cold Deal", "Contacted", "Cold", TOMORROW, "", "cold@example.com"],
            ["Open Proposal", STAGE, "", "", TOMORROW, "proposal@example.com"],
        ],
    })

    assert emailed() == ["cold@example.com", "proposal@example.com"]


def local_file():
    with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), encoding="utf-8") as file:
        return json.load(file)


def write_local_file(changes):
    with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), "w", encoding="utf-8") as file:
        json.dump({"updated": {}, "added": [], "deleted": [], **changes}, file)


class TestLocalChanges:
    """The only email columns are for clients, and each tab has a different one."""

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
        assert emailed() == []

        assert save(self.lead(load, "Globex"), **{edited: "new@globex"}).json()["local_fallback"] is True

        assert emailed() == []
        assert local_file()["updated"] == {"active leads from sept!2": {"Email Id": "new@globex"}}
        assert [self.lead(load, "Globex")[name] for name in EMAIL_NAMES] == ["new@globex"] * 3
        assert sheets.tabs == self.tabs()

    def test_a_locally_added_lead(self, use_sheet, load, api, save, emailed):
        use_sheet(self.tabs(), read_only=True)
        added = {"Company": "Local", "Stage": STAGE, "Deadline": TOMORROW, "Email Id": "local@x"}
        api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json=added)
        assert emailed() == []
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

        assert emailed() == []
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


def test_reminders_only_go_to_the_cog_owner(use_sheet, emailed, outbox, capsys):
    use_sheet({
        "Active Leads": [
            ["Company", "POC Name", "Email Id", "Company POC Email ID", "Email", "Cog POC", "POC email", "Stage", "Deadline"],
            ["Acme", "Ravi", "ravi@acme", "ravi@acme", "ravi@acme", "Asha", "asha@cog", STAGE, TOMORROW],
            ["Globex", "Meena", "meena@globex", "meena@globex", "meena@globex", "Kiran", "", STAGE, TOMORROW],
        ],
        SEPTEMBER: [
            ["Company", "POC Name", "Email", "Cog POC Name", " cog poc  EMAIL", "POC email", "Lead Status", "Deadline"],
            ["Initech", "Ravi", "ravi@initech", "Divya", "divya@cog", "other@cog", STAGE, TOMORROW],
            ["Umbrella", "Meena", "meena@umbrella", "", "TBD", "farah@cog", STAGE, TOMORROW],
        ],
    })

    assert emailed() == ["divya@cog", "farah@cog", "asha@cog"]
    greetings = [message.get_body().get_content().split(",")[0] for _, message in outbox]
    assert greetings == ["<p>Hi Divya", "<p>Hi Lead Owner", "<p>Hi Asha"]
    log = capsys.readouterr().out
    assert "lead 3 in Active Leads has no Cog POC email" in log
    assert "meena@globex" not in log
