"""Which saves add columns to the sheet. Each test checks the whole sheet, so extra writes are caught."""
import pytest

from tests.fake_sheets import Formula, http_error
from tests.test_alias_groups import REVENUE, edit_window

SEPTEMBER = "Active Leads from Sept "
COPIES = [
    "Date", "date", "Company/Brand Name", "Company Name", "Cog POC", "Cog POC Name", "Lead Source", "Source",
    "POC Name", "Name", "Company POC Name", "Contact No.", "Phone", "Company POC Phone Number", "Email Id", "Email",
    "Company POC Email ID", "Stage", "Lead Status", "Status", "Lead", REVENUE, "Revenue Estimations",
    "Revenue Estimation", "Retainer Cost", "Retainer cost", "Deadline", "deadline", "Due Date", "Due", "Lead ID",
]
FOLLOW_UP = ["Follow up date", "Follow Up Date (Latest )", "Follow Up Date", "follow up date", "Follow-up Date"]
REMARKS = ["Remarks /Updates", "Last Update", "Notes / Remarks"]
POC_EMAIL = ["POC email", "Cog POC Email"]


@pytest.fixture(params=["add", "edit", "edit a September lead"])
def save_fields(request, use_sheet, load, save, api):
    """Save these fields as a new lead or an edit. Returns the rest of the tab's headings and the saved row."""

    def run(fields, headings=("Company", "Requirement"), refused=False, **options):
        """refused: the save (add or edit) is refused with an error and nothing is written."""
        headings = list(headings)
        tab = SEPTEMBER if request.param == "edit a September lead" else "Active Leads"
        row = ["Acme", "SEO"]
        rows = [headings] if request.param == "add" else [headings, row]
        sheets = use_sheet({"Active Leads": [["Company"]], SEPTEMBER: [["Company"]], tab: rows}, **options)
        if request.param == "add":
            lead = {"Company": "Acme", "Requirement": "SEO", **fields}
            response = api.post("/api/sheets/lead", params={"sheet_range": tab}, json=lead)
        else:
            [lead] = load()
            response = save(lead, **fields)
        if refused:
            assert response.status_code == 500, response.text
            assert "has no column for" in response.json()["detail"]
            assert sheets.tabs[tab] == rows
            return None
        assert response.status_code == 200, response.text
        other = "Active Leads" if tab == SEPTEMBER else SEPTEMBER
        assert sheets.tabs[other] == [["Company"]]
        assert len(sheets.tabs[tab]) == 2
        assert sheets.row(tab, 1)[:len(headings)] == headings
        assert sheets.row(tab, 2)[:2] == row
        return sheets.row(tab, 1)[len(headings):], sheets.row(tab, 2)[2:]

    return run


@pytest.mark.parametrize("name", COPIES)
def test_a_copy_never_gets_its_own_column(save_fields, name):
    unchanged = name in ("Company/Brand Name", "Company Name")  # The lead's company is already "Acme"
    value = "Acme" if unchanged else "01-12-2026"
    # A known field is never given a column. Saving one this tab has no column for (adding or editing)
    # is refused, rather than reported as saved while the value is dropped. Lead ID is never written.
    refused = not unchanged and name != "Lead ID"
    result = save_fields({name: value}, refused=refused)
    if not refused:
        assert result == ([], [])


@pytest.mark.parametrize("sent", FOLLOW_UP)
@pytest.mark.parametrize("in_sheet", FOLLOW_UP)
def test_a_follow_up_date_uses_the_sheets_own_column(save_fields, sent, in_sheet):
    assert save_fields({sent: "01-12-2026"}, ["Company", "Requirement", in_sheet]) == ([], ["01-12-2026"])


@pytest.mark.parametrize("sent", REMARKS)
@pytest.mark.parametrize("in_sheet", REMARKS)
def test_a_note_uses_the_sheets_own_column(save_fields, sent, in_sheet):
    assert save_fields({sent: "Call back"}, ["Company", "Requirement", in_sheet]) == ([], ["Call back"])


@pytest.mark.parametrize("sent", POC_EMAIL)
@pytest.mark.parametrize("in_sheet", POC_EMAIL)
def test_a_poc_email_uses_the_sheets_own_column(save_fields, sent, in_sheet):
    assert save_fields({sent: "asha@x"}, ["Company", "Requirement", in_sheet]) == ([], ["asha@x"])


def test_clearing_a_poc_email_never_adds_a_column(save_fields):
    assert save_fields({"POC email": ""}) == ([], [])


@pytest.mark.parametrize("names, column", [
    (FOLLOW_UP, "Follow up date"), (REMARKS, "Remarks /Updates"), (POC_EMAIL, "POC email"),
])
def test_a_date_note_or_poc_email_gets_one_column_if_the_sheet_has_none_for_it(save_fields, names, column):
    for name in names:
        assert save_fields({name: "01-12-2026"}) == ([column], ["01-12-2026"])
    assert save_fields({name: "01-12-2026" for name in names}) == ([column], ["01-12-2026"])


def test_new_fields_still_get_a_column_unless_they_are_blank(save_fields):
    fields = {"Tender ID": "GEM/1", "Tender Value": "", "Client": "Council", "_note": "x"}

    assert save_fields(fields) == (["Tender ID", "Client"], ["GEM/1", "Council"])


def test_a_whole_edit_window_save_adds_no_copies(use_sheet, load, api):
    headings = ["Company", "Requirement", "Phone", "Last Update", "Revenue Estimations", "Due", "Follow Up Date"]
    row = ["Acme", "SEO", "98", "Call back", "900", "01-12-2026", "02-12-2026"]
    sheets = use_sheet({"Active Leads": [headings, row]})

    body = edit_window(load()[0], revenue="1000", remarks="Called", follow_up="2026-12-05", deadline="2026-12-06")
    assert api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body).status_code == 200

    assert sheets.tabs == {
        "Active Leads": [headings, ["Acme", "SEO", "98", "Called", "1000", "2026-12-06", "2026-12-05"]]
    }


TITLE = Formula('="Not"&"es"', "Notes")


@pytest.mark.parametrize("headings", [
    ["", "Company", "Requirement"],
    [" Company ", "Requirement", "Notes", "Notes", "", "Notes"],
    ["Company", "Requirement", TITLE, "Lead ID"],
])
def test_existing_headings_are_not_rewritten(use_sheet, load, save, api, headings):
    cells = ["01-11-2026", "Acme", "SEO"] if headings[0] == "" else ["Acme", "SEO"]
    sheets = use_sheet({"Active Leads": [headings, cells], "Other": [headings]})

    assert save(load()[0], **{"Tender ID": "GEM/1"}).status_code == 200
    new_lead = {"Company": "Globex", "Tender ID": "GEM/2"}
    assert api.post("/api/sheets/lead", params={"sheet_range": "Other"}, json=new_lead).status_code == 200

    blanks = [""] * (len(headings) - len(cells))
    globex = [name.strip() == "Company" and "Globex" or "" for name in map(str, headings)]
    assert sheets.tabs == {
        "Active Leads": [[*headings, "Tender ID"], [*cells, *blanks, "GEM/1"]],
        "Other": [[*headings, "Tender ID"], [*globex, "GEM/2"]],
    }


def test_a_new_column_never_goes_over_cells_without_a_heading(use_sheet, load, save, api):
    tab = [["Company", "Requirement"], ["Acme", "SEO", "a loose note"], ["Globex", "PR", "", "another"]]
    sheets = use_sheet({"Active Leads": tab, "Other": tab})

    assert save(load()[0], **{"Tender ID": "GEM/1"}).status_code == 200
    new_lead = {"Company": "Initech", "Tender ID": "GEM/2"}
    assert api.post("/api/sheets/lead", params={"sheet_range": "Other"}, json=new_lead).status_code == 200

    headings = ["Company", "Requirement", "", "", "Tender ID"]
    assert sheets.tabs == {
        "Active Leads": [headings, ["Acme", "SEO", "a loose note", "", "GEM/1"], tab[2]],
        "Other": [headings, *tab[1:], ["Initech", "", "", "", "GEM/2"]],
    }


class TestWhenAColumnCannotBeAdded:
    HEADINGS = ["Company", "Status"]

    def test_the_other_changes_are_saved(self, use_sheet, load, save):
        sheets = use_sheet({"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}, max_columns=2)

        response = save(load()[0], Status="Hot", **{"Tender ID": "GEM/1"})

        assert response.status_code == 200
        assert sheets.tabs == {"Active Leads": [self.HEADINGS, ["Acme", "Hot"]]}

    def test_a_new_lead_is_still_added(self, use_sheet, api):
        sheets = use_sheet({"Active Leads": [self.HEADINGS]}, max_columns=2)

        response = api.post(
            "/api/sheets/lead",
            params={"sheet_range": "Active Leads"},
            json={"Company": "Acme", "Status": "Warm", "Tender ID": "GEM/1"},
        )

        assert response.status_code == 200
        assert sheets.tabs == {"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}

    @pytest.mark.parametrize("name", ["POC email", "Cog POC Email", "Follow up date", "Last Update"])
    @pytest.mark.parametrize("action", ["edit", "add"])
    def test_a_value_that_must_not_be_lost_stops_the_whole_save(self, use_sheet, load, save, api, name, action):
        before = {"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}
        sheets = use_sheet(before, max_columns=2)

        if action == "edit":
            response = save(load()[0], Status="Hot", **{name: "01-12-2026"})
        else:
            lead = {"Company": "Globex", "Status": "Hot", name: "01-12-2026"}
            response = api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json=lead)

        assert response.status_code == 500
        assert "nothing was saved" in response.json()["detail"]
        assert "exceeds grid limits" in response.json()["detail"]
        assert sheets.tabs == before

    @pytest.mark.parametrize("action", ["edit", "add"])
    def test_view_only_access_keeps_a_poc_email_locally(self, use_sheet, load, save, api, action):
        before = {"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}
        sheets = use_sheet(before, read_only=True)

        if action == "edit":
            response = save(load()[0], Status="Hot", Lead="Hot", **{"Cog POC Email": "asha@x"})
        else:
            lead = {"Company": "Globex", "Cog POC Email": "asha@x"}
            response = api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json=lead)

        assert response.json()["local_fallback"] is True
        assert load()[0 if action == "edit" else 1]["POC email"] == "asha@x"
        assert sheets.tabs == before

    def test_an_edit_with_no_other_changes_says_it_failed(self, use_sheet, load, save):
        sheets = use_sheet({"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}, max_columns=2)

        response = save(load()[0], **{"Tender ID": "GEM/1"})

        assert response.status_code == 500
        assert "exceeds grid limits" in response.json()["detail"]
        assert sheets.tabs == {"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}

    def test_view_only_access_keeps_the_new_field_locally(self, use_sheet, load, save):
        sheets = use_sheet({"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}, read_only=True)

        response = save(load()[0], **{"Tender ID": "GEM/1"})

        assert response.json()["local_fallback"] is True
        assert load()[0]["Tender ID"] == "GEM/1"
        assert sheets.tabs == {"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]}


class TestWhenTheRowMovesWhileAColumnIsAdded:
    HEADINGS = ["Company", "Status"]

    def start(self, use_sheet):
        sheets = use_sheet({"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]})
        sheets.after_write = lambda: sheets.tabs["Active Leads"].insert(1, ["Globex", "Cold"])
        return sheets

    def test_no_lead_is_changed(self, use_sheet, load, save):
        sheets = self.start(use_sheet)

        assert save(load()[0], Status="Hot", **{"Tender ID": "GEM/1"}).status_code == 409

        assert sheets.tabs == {
            "Active Leads": [[*self.HEADINGS, "Tender ID"], ["Globex", "Cold"], ["Acme", "Warm"]]
        }

    @pytest.mark.parametrize("status", [403, 503])
    def test_an_error_reading_the_row_again_saves_nothing_locally(self, use_sheet, load, save, status):
        sheets = use_sheet({"Active Leads": [self.HEADINGS, ["Acme", "Warm"]]})
        [acme] = load()
        sheets.after_write = lambda: setattr(sheets, "read_error", http_error(status, "No permission"))

        assert save(acme, Status="Hot", **{"Tender ID": "GEM/1"}).status_code >= 400

        sheets.read_error = None
        assert load() == [{**acme, "Tender ID": ""}]


@pytest.mark.parametrize("revenue", ["", "500", "900"])
@pytest.mark.parametrize("on_september_only", [False, True])
def test_a_cost_edit_never_changes_or_adds_a_revenue_column(use_sheet, load, api, revenue, on_september_only):
    headings = ["Company", "Requirement", "Revenue Estimations"]
    row = ["Acme", "SEO", "500"]
    if not on_september_only:
        headings, row = [*headings, "Revenue"], [*row, revenue]
    september = [["Company", "Revenue"], ["Globex", "9"]]
    sheets = use_sheet({"Active Leads": [headings, row], SEPTEMBER: september})
    acme = next(lead for lead in load() if lead["Company"] == "Acme")

    # What Quick Edit sends
    body = {"Revenue Estimations": "700", "_row_version": acme["_row_version"]}
    assert api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body).status_code == 200

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "SEO", "700", *row[3:]]], SEPTEMBER: september}
