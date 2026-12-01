"""Editing and deleting leads in the Google Sheet. Each test checks the whole sheet, so extra writes are caught."""
import copy
import threading

import pytest

from app.services import config_service
from tests.fake_sheets import http_error

SEPTEMBER = "Active Leads from Sept "
CHANGED_OR_MOVED = (
    "This lead changed or moved in the Google Sheet, so nothing was saved. "
    "Click Sync Now, open the lead again and retry."
)
HEADINGS = ["Date", "Company", "Status", "S. No."]
ACME = ["01-11-2026", "Acme", "Warm", "1"]
GLOBEX = ["02-11-2026", "Globex", "Hot", "2"]
INITECH = ["03-11-2026", "Initech", "Cold", "3"]


def by_company(rows):
    return {row["Company"]: row for row in rows}


def assert_refused(response):
    assert (response.status_code, response.json().get("detail")) == (409, CHANGED_OR_MOVED)


def insert_above(rows):
    rows.insert(1, list(INITECH))


def edit_a_cell(rows):
    rows[2][0] = "09-11-2026"


def remove_the_row(rows):
    del rows[2:]


def clear_the_row(rows):
    rows[2] = []


def turn_into_a_divider(rows):
    rows[2] = ["OCTOBER LEADS"]


@pytest.mark.parametrize("change", [insert_above, edit_a_cell, remove_the_row, clear_the_row, turn_into_a_divider])
@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("action", ["save", "delete"])
def test_nothing_is_written_when_the_row_changed_or_moved(use_sheet, load, save, delete, tab, change, action):
    sheets = use_sheet({"Active Leads": [HEADINGS], SEPTEMBER: [HEADINGS], tab: [HEADINGS, ACME, GLOBEX]})
    globex = by_company(load())["Globex"]
    change(sheets.tabs[tab])
    before = copy.deepcopy(sheets.tabs)

    response = save(globex, Status="Won") if action == "save" else delete(globex)

    assert_refused(response)
    assert sheets.tabs == before


@pytest.mark.parametrize("row_num", [-1, 0, 1, 99, 10000, 10001, 10099])
def test_a_row_number_that_is_not_a_lead_is_refused(use_sheet, load, save, delete, row_num):
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME], SEPTEMBER: [HEADINGS, GLOBEX]})
    before = copy.deepcopy(sheets.tabs)
    lead = {**by_company(load())["Acme"], "_row_num": row_num}

    assert save(lead, Status="Won").status_code == 409
    assert delete(lead).status_code == 409
    assert sheets.tabs == before


@pytest.mark.parametrize("heading_row, tab", [(1, "Active Leads"), (10001, SEPTEMBER)])
def test_the_heading_row_is_refused_even_with_its_own_version(use_sheet, load, save, delete, heading_row, tab):
    # Someone pasted the headings again as row 2, so that row has the same version as the real heading row.
    sheets = use_sheet({"Active Leads": [HEADINGS], SEPTEMBER: [HEADINGS], tab: [HEADINGS, HEADINGS]})
    before = copy.deepcopy(sheets.tabs)
    lead = {**load()[0], "_row_num": heading_row}

    assert_refused(save(lead, Status="Won"))
    assert_refused(delete(lead))
    assert sheets.tabs == before


@pytest.mark.parametrize("version", [{}, {"_row_version": ""}, {"_row_version": None}])
@pytest.mark.parametrize("row_num", [2, 10002])
def test_a_lead_without_a_version_is_refused_even_when_the_sheet_is_down(use_sheet, api, version, row_num):
    """Leads from the local database are shown while the sheet is down, and their IDs aren't sheet rows."""
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME], SEPTEMBER: [HEADINGS, GLOBEX]})
    before = copy.deepcopy(sheets.tabs)
    sheets.read_error = http_error(503, "The service is currently unavailable.")

    assert_refused(api.put(f"/api/sheets/lead/{row_num}", json={"Company": "Acme", "Status": "Won", **version}))
    assert_refused(api.delete(f"/api/sheets/lead/{row_num}"))
    assert sheets.tabs == before


def test_versions_stay_the_same_until_the_row_changes(use_sheet, load):
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME, GLOBEX], SEPTEMBER: [HEADINGS, ACME]})
    before = [row["_row_version"] for row in load()]

    for tab in (SEPTEMBER, "Active Leads"):
        for row in sheets.tabs[tab]:
            row.extend(["", ""])
    assert [row["_row_version"] for row in load()] == before

    sheets.tabs["Active Leads"][1][2] = "Hot"
    changed = [row["_row_version"] for row in load()]
    assert [new == old for new, old in zip(changed, before)] == [True, False, True]


def test_a_version_covers_cells_that_have_no_heading(use_sheet, load, save):
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME + ["", "a note beside the table"]]})
    [acme] = load()
    sheets.tabs["Active Leads"][1][5] = "a newer note"
    before = copy.deepcopy(sheets.tabs)

    assert_refused(save(acme, Status="Won"))
    assert sheets.tabs == before


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
class TestUnchangedRows:
    def tabs(self, tab):
        return {"Active Leads": [HEADINGS], SEPTEMBER: [HEADINGS], tab: [HEADINGS, ACME, GLOBEX]}

    def test_an_edit_is_saved(self, use_sheet, load, save, tab):
        sheets = use_sheet(self.tabs(tab))

        response = save(by_company(load())["Acme"], Status="Won")

        assert response.status_code == 200
        assert sheets.tabs == {**self.tabs(tab), tab: [HEADINGS, ["01-11-2026", "Acme", "Won", "1"], GLOBEX]}
        # The load must not reuse leads cached before the save.
        assert by_company(load())["Acme"]["Status"] == "Won"

    def test_a_second_edit_can_use_the_version_from_the_first(self, use_sheet, load, save, api, tab):
        sheets = use_sheet(self.tabs(tab), date_format="%d-%m-%Y")
        acme = {**by_company(load())["Acme"], "Date": "2026-11-20"}

        first = save(acme)
        assert first.json()["row_version"] == by_company(load())["Acme"]["_row_version"]
        second = api.put(
            f"/api/sheets/lead/{acme['_row_num']}",
            params={"sheet_range": acme["_sheet_tab"]},
            json={"Status": "Won", "_row_version": first.json()["row_version"]},
        )

        assert second.status_code == 200
        assert sheets.tabs == {**self.tabs(tab), tab: [HEADINGS, ["20-11-2026", "Acme", "Won", "1"], GLOBEX]}
        assert_refused(save(acme, Status="Cold"))

    def test_a_delete_removes_only_that_row(self, use_sheet, load, delete, tab):
        sheets = use_sheet(self.tabs(tab))

        response = delete(by_company(load())["Acme"])

        assert response.status_code == 200
        assert sheets.tabs == {**self.tabs(tab), tab: [HEADINGS, GLOBEX]}

    def test_a_save_or_delete_waiting_behind_a_delete_is_refused(self, use_sheet, load, save, delete, tab):
        sheets = use_sheet({**self.tabs(tab), tab: [HEADINGS, ACME, GLOBEX, INITECH]})
        leads = by_company(load())

        assert delete(leads["Acme"]).status_code == 200
        for waiting in ("Globex", "Initech"):
            assert_refused(save(leads[waiting], Status="Won"))
            assert_refused(delete(leads[waiting]))

        assert sheets.tabs == {**self.tabs(tab), tab: [HEADINGS, GLOBEX, INITECH]}

    @pytest.mark.parametrize("someone_else", [
        lambda rows: rows.insert(1, list(INITECH)),
        lambda rows: rows[1].__setitem__(0, "09-11-2026"),
        lambda rows: rows[1].__setitem__(2, "Lost"),
        lambda rows: rows[1].extend(["", "a note beside the table"]),
        lambda rows: rows.pop(1),
    ], ids=["moves the row", "edits another cell", "edits the same cell", "adds a cell", "deletes the row"])
    def test_a_save_never_returns_a_version_with_someone_elses_change(self, use_sheet, load, save, tab, someone_else):
        sheets = use_sheet(self.tabs(tab))
        sheets.after_write = lambda: someone_else(sheets.tabs[tab])

        response = save(by_company(load())["Acme"], Status="Won")

        assert (response.status_code, response.json()["row_version"]) == (200, None)

    def test_a_save_still_works_when_its_new_version_cannot_be_read(self, use_sheet, load, save, tab):
        sheets = use_sheet(self.tabs(tab))

        def lose_connection():
            sheets.read_error = http_error(503, "The service is currently unavailable.")

        sheets.after_write = lose_connection

        response = save(by_company(load())["Acme"], Status="Won")

        assert (response.status_code, response.json()["row_version"]) == (200, None)
        assert sheets.tabs == {**self.tabs(tab), tab: [HEADINGS, ["01-11-2026", "Acme", "Won", "1"], GLOBEX]}


class TestTabs:
    TABS = {"Leads 2026": [HEADINGS, ACME], "Archive": [HEADINGS, ACME]}

    @pytest.mark.parametrize("gid", ["", "#gid=1"])
    def test_an_edit_or_delete_for_a_tab_that_does_not_exist_is_refused(self, use_sheet, load, save, delete, gid):
        sheets = use_sheet(self.TABS, {"sheet_url": f"https://docs.google.com/spreadsheets/d/TEST/edit{gid}"})
        [acme] = load("Archive")

        for response in (save(acme, tab="Old name", Status="Won"), delete(acme, tab="Old name")):
            assert response.status_code == 404
            assert response.json().get("detail") == (
                'The Google Sheet doesn\'t have a tab called "Old name", so nothing was saved.'
            )
        assert sheets.tabs == self.TABS

    def test_a_september_row_is_never_looked_for_in_another_tab(self, use_sheet, load, api):
        sheets = use_sheet(self.TABS)
        version = load("Archive")[0]["_row_version"]

        assert_refused(api.put("/api/sheets/lead/10002", json={"Status": "Won", "_row_version": version}))
        assert_refused(api.delete("/api/sheets/lead/10002", params={"row_version": version}))
        assert sheets.tabs == self.TABS

    @pytest.mark.parametrize("gid, used, other", [("", "Leads 2026", "Archive"), ("#gid=1", "Archive", "Leads 2026")])
    def test_without_a_tab_name_the_linked_tab_is_used_and_the_version_still_checked(
        self, use_sheet, load, api, gid, used, other
    ):
        sheets = use_sheet(self.TABS, {"sheet_url": f"https://docs.google.com/spreadsheets/d/TEST/edit{gid}"})
        [acme] = load(used)

        assert_refused(api.put("/api/sheets/lead/2", json={**acme, "Status": "Won", "_row_version": "older"}))
        assert_refused(api.delete("/api/sheets/lead/2", params={"row_version": "older"}))
        assert sheets.tabs == self.TABS

        edit = api.put("/api/sheets/lead/2", json={**acme, "Status": "Won"})
        assert edit.status_code == 200
        assert sheets.tabs == {other: [HEADINGS, ACME], used: [HEADINGS, ["01-11-2026", "Acme", "Won", "1"]]}
        deleted = api.delete("/api/sheets/lead/2", params={"row_version": edit.json()["row_version"]})
        assert deleted.status_code == 200
        assert sheets.tabs == {other: [HEADINGS, ACME], used: [HEADINGS]}


class TestWhenGoogleRefuses:
    @pytest.mark.parametrize("error", [
        http_error(503, "The service is currently unavailable."),
        http_error(403, "The caller does not have permission"),
        OSError("403: permission problem on the network"),
    ], ids=["down", "no access", "network"])
    def test_nothing_is_saved_when_the_row_cannot_be_checked(self, use_sheet, load, save, delete, error):
        sheets = use_sheet({"Active Leads": [HEADINGS, ACME]})
        [acme] = load()
        sheets.read_error = error

        assert save(acme, Status="Won").status_code in (403, 500)
        assert delete(acme).status_code in (403, 500)

        sheets.read_error = None
        assert sheets.tabs == {"Active Leads": [HEADINGS, ACME]}
        assert load() == [acme]

    @pytest.mark.parametrize("error", [
        http_error(429, "Quota exceeded: 403 permission checks per minute"),
        OSError("403: permission problem on the network"),
    ], ids=["too many requests", "network"])
    def test_only_a_real_403_saves_a_change_locally(self, use_sheet, load, save, delete, error):
        sheets = use_sheet({"Active Leads": [HEADINGS, ACME]})
        [acme] = load()
        sheets.write_error = error

        assert save(acme, Status="Won").status_code >= 400
        assert delete(acme).status_code >= 400
        assert load() == [acme]

    @pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
    def test_a_view_only_change_is_saved_locally_with_the_real_rows_version(self, use_sheet, load, save, delete, tab):
        tabs = {"Active Leads": [HEADINGS], SEPTEMBER: [HEADINGS], tab: [HEADINGS, ACME, GLOBEX]}
        sheets = use_sheet(tabs, read_only=True)
        leads = by_company(load())

        edited = save(leads["Acme"], Status="Won")
        saved = {name: value for name, value in edited.json().items() if name != "lead"}
        assert saved == {"ok": True, "local_fallback": True, "row_version": leads["Acme"].get("_row_version")}
        assert delete(leads["Globex"]).json() == {"ok": True, "local_fallback": True}

        assert [(r["Company"], r["Status"], r["_row_version"]) for r in load()] == [
            ("Acme", "Won", leads["Acme"]["_row_version"])
        ]
        assert sheets.tabs == tabs

    @pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
    def test_a_view_only_change_to_a_row_that_moved_is_refused(self, use_sheet, load, save, delete, tab):
        sheets = use_sheet(
            {"Active Leads": [HEADINGS], SEPTEMBER: [HEADINGS], tab: [HEADINGS, ACME]}, read_only=True
        )
        [acme] = load()
        sheets.tabs[tab].insert(1, list(GLOBEX))
        moved = load()

        assert_refused(save(acme, Status="Won"))
        assert_refused(delete(acme))
        assert load() == moved


def test_two_people_saving_at_once_cannot_change_the_wrong_lead(use_sheet, load, save, delete):
    """Globex's edit arrives while Acme's row is being deleted. It must not be checked until the delete is done."""
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME, GLOBEX, INITECH]})
    leads = by_company(load())
    edits = []
    edit = threading.Thread(target=lambda: edits.append(save(leads["Globex"], Status="Won")))
    allow_write = sheets._require_write

    def delete_slowly():
        sheets._require_write = allow_write
        edit.start()
        edit.join(timeout=0.5)
        allow_write()

    sheets._require_write = delete_slowly

    assert delete(leads["Acme"]).status_code == 200
    edit.join()

    assert_refused(edits[0])
    assert sheets.tabs == {"Active Leads": [HEADINGS, GLOBEX, INITECH]}


def test_local_database_leads_need_no_version(api, load):
    config_service.save_config({**config_service.DEFAULT_CONFIG, "sheet_url": "local_db", "headers": HEADINGS})
    api.post("/api/sheets/lead", json={"Company": "Acme", "Status": "Warm"})
    [acme] = load()

    assert api.put(f"/api/sheets/lead/{acme['_row_num']}", json={**acme, "Status": "Won"}).status_code == 200
    assert load() == [{**acme, "Status": "Won"}]

    assert api.delete(f"/api/sheets/lead/{acme['_row_num']}").status_code == 200
    assert load() == []
