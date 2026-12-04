"""A save returns the lead as the server now shows it. The edit window shows that until it's closed."""
import pytest

from tests.fake_sheets import Formula, http_error

ACTIVE, PR, SEPTEMBER = "Active Leads", "PR Leads", "Active Leads from Sept "
HEADINGS = ["Company", "Phone", "Email Id", "Status", "Requirement"]
ROW = ["Acme", "111", "a@acme.in", "Warm", "SEO"]


def shown(lead):
    """The lead without details like its row number, or blanks for the other tab's headings."""
    return {name: value for name, value in lead.items() if value and not name.startswith("_")}


@pytest.mark.parametrize("options", [{}, {"read_only": True}], ids=["saved in the sheet", "saved locally"])
@pytest.mark.parametrize("tab", [ACTIVE, PR, SEPTEMBER])
@pytest.mark.parametrize("changes", [
    {"Contact No.": ""},
    {"Contact No.": "", "Email Id": "", "Status": "Hot"},
    {"Tender ID": "GEM/1", "Remarks /Updates": "Call back"},
    {},
], ids=["clear", "several", "new columns", "nothing"])
def test_it_matches_what_a_reload_shows(use_sheet, load, api, tab, options, changes):
    use_sheet({ACTIVE: [["Company"]], SEPTEMBER: [["Company"]], PR: [["Company"]], tab: [HEADINGS, ROW]}, **options)
    loaded_tab = PR if tab == PR else ACTIVE
    [lead] = load(loaded_tab)

    response = api.put(
        f"/api/sheets/lead/{lead['_row_num']}",
        params={"sheet_range": lead["_sheet_tab"]},
        json={**changes, "_row_version": lead["_row_version"]},
    )

    assert response.status_code == 200
    [reloaded] = load(loaded_tab)
    assert shown(response.json()["lead"]) == shown(reloaded)
    if "Contact No." in changes:
        assert [response.json()["lead"][name] for name in ("Contact No.", "Phone")] == ["", ""]


@pytest.mark.parametrize("options", [{}, {"read_only": True}], ids=["editable", "view-only"])
@pytest.mark.parametrize("tab", [ACTIVE, PR])
def test_a_known_field_the_tab_has_no_column_for_is_refused(use_sheet, load, save, tab, options):
    """These tabs have no Stage column. The edit used to report success and drop the value."""
    sheets = use_sheet({ACTIVE: [["Company"]], PR: [["Company"]], tab: [HEADINGS, ROW]}, **options)
    [lead] = load(tab)

    response = save(lead, Stage="Contacted", Status="Hot")

    assert response.status_code == 500
    assert response.json()["detail"] == "This tab has no column for Stage, so nothing was saved."
    assert sheets.tabs[tab] == [HEADINGS, ROW]
    assert load(tab) == [lead]


@pytest.mark.parametrize("tab", [ACTIVE, PR])
def test_a_known_field_the_tab_has_no_column_for_is_refused_on_add_too(use_sheet, api, tab):
    """Adding a lead used to report success and silently drop a known field with no column here."""
    sheets = use_sheet({ACTIVE: [["Company"]], PR: [["Company"]], tab: [HEADINGS]})

    response = api.post(
        "/api/sheets/lead", params={"sheet_range": tab},
        json={"Company": "Newco", "Stage": "Contacted"},
    )

    assert response.status_code == 500
    assert response.json()["detail"] == "This tab has no column for Stage, so nothing was saved."
    assert sheets.tabs[tab] == [HEADINGS]


def test_a_value_the_sheet_could_not_store_is_not_returned(use_sheet, load, save):
    use_sheet({ACTIVE: [["Company", "Status"], ["Acme", "Warm"]]}, max_columns=2)

    saved = save(load()[0], Status="Hot", **{"Intro Call": "Done"}).json()["lead"]

    assert (saved["Status"], saved.get("Intro Call", "")) == ("Hot", "")


def test_a_lead_added_locally(use_sheet, load, save, api):
    use_sheet({ACTIVE: [HEADINGS]}, read_only=True)
    api.post("/api/sheets/lead", params={"sheet_range": ACTIVE}, json={"Company": "Newco", "Phone": "111"})

    saved = save(load()[0], **{"Contact No.": "", "Phone": ""}).json()["lead"]

    assert shown(saved) == shown(load()[0])
    assert (saved["Phone"], saved["Contact No."]) == ("", "")


def test_a_recalculated_formula_is_included(use_sheet, load, save):
    is_open = Formula('=IF(B2="Won","No","Yes")', lambda row: "No" if row[1] == "Won" else "Yes")
    use_sheet({ACTIVE: [["Company", "Status", "Open?"], ["Acme", "Warm", is_open]]})

    saved = save(load()[0], Status="Won", Lead="Won").json()

    assert (saved["lead"]["Open?"], saved["row_version"]) == ("No", load()[0]["_row_version"])


@pytest.mark.parametrize("tab", [ACTIVE, SEPTEMBER])
@pytest.mark.parametrize("someone_else", [
    lambda rows: rows[1].__setitem__(2, "someone@else.in"),
    lambda rows: rows[1].__setitem__(1, "999"),
    lambda rows: rows.insert(1, ["Globex", "777", "g@globex.in", "Cold", "PR"]),
    lambda rows: rows.pop(1),
], ids=["edits another cell", "edits the same cell", "moves the row", "deletes the row"])
def test_it_never_includes_someone_elses_change(use_sheet, load, save, tab, someone_else):
    sheets = use_sheet({ACTIVE: [["Company"]], SEPTEMBER: [["Company"]], tab: [HEADINGS, ROW]})
    sheets.after_write = lambda: someone_else(sheets.tabs[tab])

    response = save(load()[0], Phone="", **{"Contact No.": ""}).json()

    assert response["row_version"] is None
    assert [response["lead"][name] for name in ("Company", "Phone", "Email Id")] == ["Acme", "", "a@acme.in"]


def test_it_is_returned_even_if_the_row_cannot_be_read_after_the_save(use_sheet, load, save):
    sheets = use_sheet({ACTIVE: [HEADINGS, ROW]})
    sheets.after_write = lambda: setattr(sheets, "read_error", http_error(503, "Try again"))

    response = save(load()[0], Phone="", **{"Contact No.": ""}).json()

    assert (response["row_version"], response["lead"]["Phone"], response["lead"]["Status"]) == (None, "", "Warm")
