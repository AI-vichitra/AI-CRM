"""Changes saved locally because the sheet is view-only. The sheet must stay exactly as it is."""
import json
import os
from types import SimpleNamespace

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


INTERNAL = "Internal Leads"
SAME_ROWS = {
    tab: [HEADINGS, *([f"0{row}-11-2026", f"{tab.strip()} {row}", "SEO", "98", "Warm"] for row in (2, 3, 4))]
    for tab in (ACTIVE, PR, INTERNAL, SEPTEMBER)
}


def local_file():
    return os.path.join(os.environ["DATA_DIR"], "local_overrides.json")


def write_local_file(changes):
    with open(local_file(), "w", encoding="utf-8") as file:
        json.dump(changes, file)


@pytest.fixture
def shown(load):
    """What every tab shows, as {tab: {company: status}}. September's leads are shown with Active Leads."""

    def read():
        tabs = {tab: {} for tab in (ACTIVE, SEPTEMBER, PR, INTERNAL)}
        for loaded in (ACTIVE, PR, INTERNAL):
            for row in load(loaded):
                tabs[row["_sheet_tab"]][row["Company"]] = row["Status"]
        return tabs

    return read


def all_shown(changes):
    """What every tab shows without local changes, apart from these companies. None means it's hidden."""
    tabs = {tab: {rows[n][1]: "Warm" for n in (1, 2, 3)} for tab, rows in SAME_ROWS.items()}
    for company, status in changes.items():
        tab = next(tab for tab in tabs if company in tabs[tab])
        if status is None:
            del tabs[tab][company]
        else:
            tabs[tab][company] = status
    return tabs


class TestLocalChangesStayOnTheirOwnTab:
    def lead(self, load, tab, number):
        rows = load(ACTIVE if tab == SEPTEMBER else tab)
        return next(row for row in rows if row["Company"] == f"{tab.strip()} {number}")

    @pytest.mark.parametrize("tab", [ACTIVE, PR, INTERNAL, SEPTEMBER])
    def test_edits_and_deletes(self, use_sheet, load, save, delete, shown, tab):
        sheets = use_sheet(SAME_ROWS, read_only=True)

        assert save(self.lead(load, tab, 2), Status="Hot", Lead="Hot").json()["local_fallback"] is True
        assert delete(self.lead(load, tab, 3)).json()["local_fallback"] is True

        name = tab.strip()
        assert shown() == all_shown(changes={f"{name} 2": "Hot", f"{name} 3": None})
        assert sheets.tabs == SAME_ROWS

    def test_a_september_change_is_also_shown_when_that_tab_is_loaded_by_itself(self, use_sheet, load, save, delete):
        use_sheet(SAME_ROWS, read_only=True)
        save(self.lead(load, SEPTEMBER, 2), Status="Hot", Lead="Hot")
        delete(self.lead(load, SEPTEMBER, 3))

        rows = load(SEPTEMBER)

        assert [(r["_row_num"], r["Status"]) for r in rows] == [(2, "Hot"), (4, "Warm")]

    def test_added_leads(self, use_sheet, load, add):
        use_sheet(SAME_ROWS, read_only=True)
        for tab in (ACTIVE, PR, INTERNAL, SEPTEMBER):
            add(tab=tab, Company=f"New on {tab}")

        added = {
            tab: [(r["_sheet_tab"], r["Company"]) for r in load(tab) if r["_row_num"] < 0]
            for tab in (ACTIVE, PR, INTERNAL, SEPTEMBER)
        }

        assert added == {
            ACTIVE: [(ACTIVE, f"New on {ACTIVE}"), (SEPTEMBER, f"New on {SEPTEMBER.strip()}")],
            PR: [(PR, f"New on {PR}")],
            INTERNAL: [(INTERNAL, f"New on {INTERNAL}")],
            SEPTEMBER: [(SEPTEMBER, f"New on {SEPTEMBER.strip()}")],
        }

    def test_their_fields_do_not_add_headings_to_other_tabs(self, use_sheet, load, save, add, api):
        use_sheet(SAME_ROWS, read_only=True)
        save(self.lead(load, PR, 2), **{"Publication": "Herald", "Contact No.": "99"})
        add(tab=INTERNAL, Company="Newco", Budget="900", **{"Company POC Phone Number": "97"})

        def headings(tab):
            return api.get("/api/sheets/data", params={"sheet_range": tab, "bypass_cache": True}).json()["headers"]

        # Phone is already a heading, so its other names aren't added.
        assert headings(ACTIVE) == HEADINGS
        assert headings(PR) == [*HEADINGS, "Publication"]
        assert headings(INTERNAL) == [*HEADINGS, "Budget"]


def test_only_the_changed_fields_are_saved_locally(use_sheet, load, save):
    sheets = use_sheet(TABS, read_only=True)
    acme = next(row for row in load() if row["Company"] == "Acme")
    save(acme, Status="Hot", Lead="Hot")

    # Someone with edit access changes other cells in the sheet.
    sheets.tabs[ACTIVE][1] = ["05-11-2026", "Acme", "Branding", "55", "Cold"]

    after = next(row for row in load() if row["Company"] == "Acme")
    assert [after[name] for name in HEADINGS] == ["05-11-2026", "Acme", "Branding", "55", "Hot"]
    assert after["_row_version"] != acme["_row_version"]


def test_a_second_local_edit_keeps_the_first_and_can_change_it_back(use_sheet, load, save):
    use_sheet(TABS, read_only=True)
    acme = lambda: next(row for row in load() if row["Company"] == "Acme")

    save(acme(), Status="Hot", Lead="Hot")
    save(acme(), **{"Contact No.": ""})
    assert (acme()["Status"], acme()["Phone"], acme()["Contact No."]) == ("Hot", "", "")

    save(acme(), Status="Warm", Lead="Warm")
    assert (acme()["Status"], acme()["Phone"]) == ("Warm", "")


def test_a_follow_up_date_added_locally_can_be_cleared_under_any_name(use_sheet, load, save):
    use_sheet({
        ACTIVE: [["Company", "Status", "Follow up date"], ["Acme", "Warm", ""]],
        SEPTEMBER: [["Company", "Follow Up Date (Latest )"]],
    }, read_only=True)
    save(load()[0], **{"Follow up date": "2026-12-01"})
    assert load()[0]["Follow Up Date (Latest )"] == "2026-12-01"

    save(load()[0], **{"Follow Up Date (Latest )": ""})

    assert (load()[0]["Follow up date"], load()[0].get("Follow Up Date (Latest )", "")) == ("", "")


class TestFilesFromTheOldVersion:
    OLD_FILE = {
        "updated": {
            "2": {"Company": "Active Leads 2", "Status": "Old edit", "Notes": "kept"},
            "10003": {"Status": "Old September edit", "Lead": "Old September edit"},
            "57": {"Status": "Edited after adding"},
        },
        "added": [
            {"Company": "Added long ago", "Status": "Hot", "_row_num": 57},
            {"Company": "Added for September", "Status": "Cold", "_row_num": 10040},
            {"Company": "Deleted after adding", "Status": "Hot", "_row_num": "58"},
        ],
        "deleted": [3, "10004", 58],
    }

    def expected(self):
        tabs = all_shown(changes={
            "Active Leads 2": "Old edit", "Active Leads 3": None,
            "Active Leads from Sept 3": "Old September edit", "Active Leads from Sept 4": None,
        })
        tabs[ACTIVE]["Added long ago"] = "Edited after adding"
        tabs[SEPTEMBER]["Added for September"] = "Cold"
        return tabs

    def test_entries_without_a_tab_only_apply_to_active_leads_or_september(self, use_sheet, load, shown):
        use_sheet(SAME_ROWS, read_only=True)
        write_local_file(self.OLD_FILE)

        assert shown() == self.expected()
        numbers = [(r["Company"], r["_row_num"]) for r in load() if r["_row_num"] < 0]
        assert numbers == [("Added long ago", -1), ("Added for September", -2)]
        assert [(r["Company"], r["_row_num"]) for r in load() if r["_row_num"] < 0] == numbers
        assert next(r for r in load() if r["Company"] == "Active Leads 2")["Notes"] == "kept"

    def test_saving_keeps_every_other_entry(self, use_sheet, load, save, delete, add, shown):
        sheets = use_sheet(SAME_ROWS, read_only=True)
        write_local_file(self.OLD_FILE)
        find = lambda tab, company: next(row for row in load(tab) if row["Company"] == company)
        expected = self.expected()

        assert save(find(PR, "PR Leads 2"), Status="Hot", Lead="Hot").status_code == 200
        expected[PR]["PR Leads 2"] = "Hot"
        assert shown() == expected

        assert delete(find(INTERNAL, "Internal Leads 3")).status_code == 200
        del expected[INTERNAL]["Internal Leads 3"]
        assert shown() == expected

        assert add(tab=PR, Company="Newco", Status="Hot").status_code == 200
        expected[PR]["Newco"] = "Hot"
        assert shown() == expected

        assert save(find(ACTIVE, "Added long ago"), Status="Won", Lead="Won").status_code == 200
        expected[ACTIVE]["Added long ago"] = "Won"
        assert shown() == expected

        assert delete(find(ACTIVE, "Added for September")).status_code == 200
        del expected[SEPTEMBER]["Added for September"]
        assert shown() == expected

        assert save(find(ACTIVE, "Active Leads from Sept 2"), Phone="55").status_code == 200
        assert shown() == expected
        assert find(ACTIVE, "Active Leads from Sept 2")["Phone"] == "55"
        assert find(ACTIVE, "Active Leads 2")["Notes"] == "kept"
        assert find(PR, "Newco")["_row_num"] == -3
        assert sheets.tabs == SAME_ROWS


class TestWhenTheLocalFileDoesNotWork:
    @pytest.mark.parametrize("content", ['{"updated": {"2": {"Status": "Ho', "[]", ""])
    def test_a_file_that_cannot_be_read_is_never_replaced(self, use_sheet, load, save, delete, add, content):
        use_sheet(TABS, read_only=True)
        with open(local_file(), "w") as file:
            file.write(content)
        acme = next(row for row in load() if row["Company"] == "Acme")

        for response in (save(acme, Status="Hot"), delete(acme), add(Company="Newco")):
            assert response.status_code == 500
            assert "nothing was saved" in response.json()["detail"]

        with open(local_file()) as file:
            assert file.read() == content

    def test_a_failed_save_says_so_and_keeps_the_old_file(self, use_sheet, load, save, delete, add, monkeypatch):
        use_sheet(TABS, read_only=True)
        add(Company="Newco")
        before = load()
        acme = next(row for row in before if row["Company"] == "Acme")
        newco = next(row for row in before if row["Company"] == "Newco")

        def disk_full(*args):
            raise OSError("No space left on device")

        with monkeypatch.context() as patch:
            patch.setattr("os.replace", disk_full)
            for response in (save(acme, Status="Hot"), delete(acme), add(Company="Nextco"), save(newco, Phone="1")):
                assert response.status_code == 500
                assert "No space left on device" in response.json()["detail"]

        assert load() == before


class TestAfterGettingEditAccess:
    def start(self, use_sheet):
        sheets = use_sheet(SAME_ROWS)
        write_local_file({
            "updated": {
                "2": {"Status": "Local", "Lead": "Local", "Phone": "55", "Contact No.": "55"},
                "4": {"Status": "Local on 4"},
                "10004": {"Status": "Local September", "Lead": "Local September"},
            },
            "added": [],
            "deleted": [3],
        })
        return sheets

    def find(self, load, company):
        return next(row for row in load() if row["Company"] == company)

    @pytest.mark.parametrize("new, in_sheet", [("Hot", "Hot"), ("Warm", "Warm")], ids=["new value", "sheet's value"])
    def test_a_new_edit_replaces_the_local_value_for_that_field_only(self, use_sheet, load, save, shown, new, in_sheet):
        sheets = self.start(use_sheet)

        response = save(self.find(load, "Active Leads 2"), Status=new, Lead=new)

        assert response.status_code == 200
        after = self.find(load, "Active Leads 2")
        assert (after["Status"], after["Lead"], after["Phone"]) == (new, new, "55")
        assert shown() == all_shown(changes={
            "Active Leads 2": new, "Active Leads 3": None, "Active Leads 4": "Local on 4",
            "Active Leads from Sept 4": "Local September",
        })
        rows = SAME_ROWS[ACTIVE]
        assert sheets.tabs == {**SAME_ROWS, ACTIVE: [rows[0], [*rows[1][:4], in_sheet], *rows[2:]]}

    def test_a_local_field_without_a_column_can_be_cleared(self, use_sheet, load, save):
        sheets = use_sheet(SAME_ROWS)
        write_local_file({"updated": {"2": {"Budget": "900"}}, "added": [], "deleted": []})

        save(self.find(load, "Active Leads 2"), Budget="")

        assert self.find(load, "Active Leads 2").get("Budget", "") == ""
        assert sheets.tabs == SAME_ROWS

    def test_deleting_a_row_moves_the_local_changes_below_it(self, use_sheet, load, delete, shown):
        sheets = self.start(use_sheet)

        assert delete(self.find(load, "Active Leads 2")).status_code == 200

        assert shown() == all_shown(changes={
            "Active Leads 2": None, "Active Leads 3": None, "Active Leads 4": "Local on 4",
            "Active Leads from Sept 4": "Local September",
        })
        rows = SAME_ROWS[ACTIVE]
        assert sheets.tabs == {**SAME_ROWS, ACTIVE: [rows[0], *rows[2:]]}

    def test_the_sheet_save_still_works_if_the_local_file_cannot_be_updated(
        self, use_sheet, load, save, monkeypatch
    ):
        sheets = self.start(use_sheet)
        acme = self.find(load, "Active Leads 2")

        def disk_full(*args):
            raise OSError("No space left on device")

        monkeypatch.setattr("os.replace", disk_full)

        assert save(acme, Status="Hot", Lead="Hot").status_code == 200
        assert sheets.tabs[ACTIVE][1][4] == "Hot"


def test_rows_from_a_public_link_have_no_tab_so_local_changes_are_not_applied(use_sheet, load, monkeypatch):
    sheets = use_sheet(TABS)
    write_local_file({
        "updated": {"2": {"Status": "Local"}}, "added": [{"Company": "Newco", "_row_num": -1, "_sheet_tab": ACTIVE}],
        "deleted": [3],
    })
    sheets.read_error = http_error(403, "The caller does not have permission")
    csv = "Company,Status\nAcme,Warm\nGlobex,Hot\n"
    monkeypatch.setattr("httpx.get", lambda *args, **kwargs: SimpleNamespace(status_code=200, text=csv))

    assert [(row["Company"], row["Status"]) for row in load()] == [("Acme", "Warm"), ("Globex", "Hot")]


def test_a_local_change_never_hides_a_different_value_under_another_name(use_sheet, load, save, api):
    headings = ["Company", "Company/Brand Name", "Phone", "Company POC Phone Number"]
    use_sheet({ACTIVE: [headings, ["Acme Ltd", "RoadRunner", "111", "222"]]}, read_only=True)

    for name in ("Company/Brand Name", "Phone"):
        body = {name: "new", "_row_version": load()[0]["_row_version"]}
        assert api.put("/api/sheets/lead/2", params={"sheet_range": ACTIVE}, json=body).json()["local_fallback"] is True

    [lead] = load()
    assert [lead[name] for name in headings] == ["Acme Ltd", "new", "new", "222"]
    assert lead["Contact No."] == "new"
