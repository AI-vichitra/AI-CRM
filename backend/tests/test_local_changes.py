"""Changes saved locally because the sheet is view-only. The sheet must stay exactly as it is."""
import pytest

from app.services import sheets_service
from tests.fake_sheets import http_error

ACTIVE, PR, SEPTEMBER = "Active Leads", "PR Leads", "Active Leads from Sept "
HEADINGS = ["Date", "Company", "Requirement", "Phone", "Status"]
TABS = {
    ACTIVE: [HEADINGS, ["01-11-2026", "Acme", "SEO", "98", "Warm"], ["02-11-2026", "Globex", "PR", "97", "Hot"]],
    PR: [HEADINGS, ["01-11-2026", "Herald", "PR", "96", "Warm"]],
    SEPTEMBER: [HEADINGS, ["01-11-2026", "Initech", "SEO", "95", "Warm"]],
}


@pytest.fixture
def add(api):
    def send(tab=ACTIVE, **fields):
        return api.post("/api/sheets/lead", params={"sheet_range": tab}, json=fields)

    return send


@pytest.fixture
def without_google(monkeypatch):
    """After this is called, connecting to Google fails the test."""

    def block():
        def fail():
            raise AssertionError("Google should not be used")

        monkeypatch.setattr(sheets_service, "_get_service", fail)

    return block


class TestLeadsAddedWithViewOnlyAccess:
    def added(self, rows):
        return [(row["_row_num"], row["Company"]) for row in rows if row["_row_num"] < 0]

    def test_each_one_gets_its_own_negative_number_and_its_tab(self, use_sheet, load, add):
        sheets = use_sheet(TABS, read_only=True)

        first = add(Company="Newco", Phone="11", Requirement="PR")
        second = add(Company="Nextco", **{"Contact No.": "22"})

        assert [(r.status_code, r.json()) for r in (first, second)] == [(200, {"ok": True, "local_fallback": True})] * 2
        newco, nextco = [row for row in load() if row["_row_num"] < 0]
        assert (newco["_row_num"], newco["_sheet_tab"], newco["Company"]) == (-1, ACTIVE, "Newco")
        assert (nextco["_row_num"], nextco["_sheet_tab"], nextco["Company"]) == (-2, ACTIVE, "Nextco")
        assert sheets.tabs == TABS

    def test_they_show_the_same_names_as_sheet_leads(self, use_sheet, load, add):
        use_sheet(TABS, read_only=True)

        add(Company="Newco", **{"Company POC Phone Number": "11", "Last Update": "Call back", "Lead": "Hot"})

        [newco] = [row for row in load() if row["_row_num"] < 0]
        assert [newco[n] for n in ("Phone", "Contact No.", "Remarks /Updates", "Status")] == ["11", "11", "Call back", "Hot"]

    def test_editing_and_deleting_them_only_changes_local_data(
        self, use_sheet, load, add, save, delete, without_google
    ):
        sheets = use_sheet(TABS, read_only=True)
        for company in ("Newco", "Nextco", "Lastco"):
            add(Company=company, Phone="11", Status="Warm")
        newco, nextco, lastco = [row for row in load() if row["_row_num"] < 0]
        real_service = sheets_service._get_service
        without_google()

        assert save(newco, Status="Hot", Lead="Hot", _row_version="made up").status_code == 200
        assert delete(nextco).status_code == 200

        sheets_service._get_service = real_service
        rows = load()
        assert self.added(rows) == [(-1, "Newco"), (-3, "Lastco")]
        newco_after, lastco_after = [row for row in rows if row["_row_num"] < 0]
        assert newco_after == {**newco, "Status": "Hot", "Lead": "Hot"}
        assert lastco_after == lastco
        assert sheets.tabs == TABS

    def test_a_cleared_field_stays_cleared_after_reloading(self, use_sheet, load, add, save):
        use_sheet(TABS, read_only=True)
        add(Company="Newco", Phone="11", Status="Warm")
        [newco] = [row for row in load() if row["_row_num"] < 0]

        save(newco, **{"Contact No.": ""})

        [newco] = [row for row in load() if row["_row_num"] < 0]
        assert (newco["Phone"], newco["Contact No."], newco["Status"]) == ("", "", "Warm")

    def test_a_deleted_leads_number_is_never_used_again(self, use_sheet, load, add, save, delete):
        use_sheet(TABS, read_only=True)
        add(Company="Newco")
        add(Company="Nextco")
        newco, nextco = [row for row in load() if row["_row_num"] < 0]
        assert (delete(nextco).status_code, delete(newco).status_code) == (200, 200)

        add(Company="Lastco")

        assert self.added(load()) == [(-3, "Lastco")]
        assert save(nextco, Company="Wrong lead").status_code == 409
        assert delete(nextco).status_code == 409
        assert self.added(load()) == [(-3, "Lastco")]

    def test_adding_on_one_tab_does_not_add_a_copy_for_the_other(self, use_sheet, load, add):
        use_sheet(TABS, read_only=True)

        add(tab=PR, Company="Newco", Requirement="PR")

        assert [(row["_row_num"], row["_sheet_tab"]) for row in load(PR) if row["_row_num"] < 0] == [(-1, PR)]

    @pytest.mark.parametrize("problem, error", [
        ("write_error", http_error(429, "Quota exceeded: 403 permission checks per minute")),
        ("write_error", OSError("403: permission problem on the network")),
        ("read_error", http_error(403, "The caller does not have permission")),
        ("read_error", http_error(503, "The service is currently unavailable.")),
    ], ids=["too many requests", "network", "no access", "down"])
    def test_other_errors_do_not_add_the_lead_locally(self, use_sheet, load, add, problem, error):
        sheets = use_sheet(TABS)
        setattr(sheets, problem, error)

        assert add(Company="Newco").status_code in (403, 500)

        setattr(sheets, problem, None)
        assert self.added(load()) == []
        assert sheets.tabs == TABS
