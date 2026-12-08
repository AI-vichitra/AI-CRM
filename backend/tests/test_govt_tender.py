"""The Government screen's tenders, from the sheet's own "Govt Tender " tab. Tenders are made up; the tab title
and headings are the real ones, including their trailing spaces."""
import copy

GOVT = "Govt Tender "
HEADINGS = ["Date ", "Tender Name ", "Brief Link ", "Requirement ", "Due On", "Status ", "Last Update ", "Remarks"]
METRO = ["03-11-2026", "Metro Rail Corp", "https://example.test/metro", "Signage design", "20-12-2026", "Submitted",
         "Pre-bid done", "EMD paid"]
COUNCIL = ["05-11-2026", "City Council", "", "Website revamp", "01-12-2026", "Active"]


def sheet_tabs():
    return {
        "Active Leads": [["Date", "Company", "Requirement", "Source", "Stage", "Status"],
                         ["01-11-2026", "Acme", "SEO", "LinkedIn", "Contacted", "Warm"]],
        GOVT: [list(HEADINGS), list(METRO), list(COUNCIL)],
    }


def tender(load, name):
    return next(row for row in load("Govt Tender") if row["Tender Name"] == name)


def others(tabs):
    return {title: rows for title, rows in tabs.items() if title != GOVT}


def test_loads_the_tab_with_its_headings_trimmed(use_sheet, load):
    use_sheet(sheet_tabs())

    rows = load("Govt Tender")

    assert [row["Tender Name"] for row in rows] == ["Metro Rail Corp", "City Council"]
    metro = rows[0]
    assert {name: metro[name] for name in ("Date", "Requirement", "Due On", "Status", "Last Update", "Remarks")} == {
        "Date": "03-11-2026", "Requirement": "Signage design", "Due On": "20-12-2026", "Status": "Submitted",
        "Last Update": "Pre-bid done", "Remarks": "EMD paid",
    }
    assert {row["_sheet_tab"] for row in rows} == {GOVT}
    assert all(row["_row_version"] for row in rows)


def test_editing_a_tender_writes_only_its_changed_cells(use_sheet, load, save):
    sheets = use_sheet(sheet_tabs())
    expected = copy.deepcopy(sheets.tabs)

    response = save(tender(load, "Metro Rail Corp"), Status="Won", **{"Last Update": "Awarded"})

    assert response.status_code == 200, response.text
    assert response.json()["row_version"]
    expected[GOVT][1][5] = "Won"
    expected[GOVT][1][6] = "Awarded"
    assert sheets.tabs == expected


def test_a_tender_edit_with_an_old_version_is_refused(use_sheet, load, save):
    sheets = use_sheet(sheet_tabs())
    metro = tender(load, "Metro Rail Corp")
    sheets.tabs[GOVT][1][5] = "Lost"  # Someone else's change
    expected = copy.deepcopy(sheets.tabs)

    response = save(metro, Status="Won")

    assert response.status_code == 409
    assert sheets.tabs == expected


def test_adding_a_tender_appends_one_row_to_the_tab(use_sheet, api):
    sheets = use_sheet(sheet_tabs())
    before = copy.deepcopy(sheets.tabs)

    response = api.post("/api/sheets/lead", params={"sheet_range": "Govt Tender", "tab_required": True}, json={
        "Date": "15-11-2026", "Tender Name": "Port Trust", "Requirement": "Brand film", "Due On": "10-12-2026",
        "Status": "Active", "Last Update": "Found on GeM",
    })

    assert response.status_code == 200, response.text
    assert others(sheets.tabs) == others(before)
    assert sheets.tabs[GOVT][:3] == before[GOVT] and len(sheets.tabs[GOVT]) == 4
    assert sheets.row(GOVT, 4) == ["15-11-2026", "Port Trust", "", "Brand film", "10-12-2026", "Active", "Found on GeM"]


def test_deleting_a_tender_removes_only_its_row(use_sheet, load, delete):
    sheets = use_sheet(sheet_tabs())
    before = copy.deepcopy(sheets.tabs)

    response = delete(tender(load, "Metro Rail Corp"))

    assert response.status_code == 200, response.text
    assert others(sheets.tabs) == others(before)
    assert sheets.tabs[GOVT] == [before[GOVT][0], before[GOVT][2]]


def test_a_tender_is_not_added_to_another_tab_when_the_tab_is_missing(use_sheet, api):
    tabs = sheet_tabs()
    del tabs[GOVT]
    sheets = use_sheet(tabs)
    before = copy.deepcopy(sheets.tabs)

    response = api.post("/api/sheets/lead", params={"sheet_range": "Govt Tender", "tab_required": True}, json={
        "Tender Name": "Port Trust", "Requirement": "Brand film", "Due On": "10-12-2026",
    })

    assert response.status_code == 404
    assert "Govt Tender" in response.json()["detail"]
    assert sheets.tabs == before


def test_a_stage_edit_adds_its_own_column_without_touching_status(use_sheet, load, save):
    """Unlike other tabs (see test_a_known_field_the_tab_has_no_column_for_is_refused), the "Govt Tender" tab
    gets a Stage column of its own the first time a stage is saved, purely additively - every other column
    and cell, including Status, is left exactly as it was."""
    sheets = use_sheet(sheet_tabs())
    before = copy.deepcopy(sheets.tabs)

    response = save(tender(load, "Metro Rail Corp"), Stage="Won")

    assert response.status_code == 200, response.text
    assert others(sheets.tabs) == others(before)
    assert sheets.tabs[GOVT][0] == [*before[GOVT][0], "Stage"]
    assert sheets.tabs[GOVT][1] == [*before[GOVT][1], "Won"]
    assert sheets.tabs[GOVT][2] == before[GOVT][2]
    # Status is untouched by the Stage edit.
    assert tender(load, "Metro Rail Corp")["Status"] == "Submitted"


def test_once_a_stage_column_exists_stage_and_status_update_independently(use_sheet, load, save):
    tabs = sheet_tabs()
    tabs[GOVT][0] = [*tabs[GOVT][0], "Stage"]
    tabs[GOVT][1] = [*tabs[GOVT][1], "Technical Evaluation"]
    sheets = use_sheet(tabs)

    assert save(tender(load, "Metro Rail Corp"), Status="Won").status_code == 200
    metro = tender(load, "Metro Rail Corp")
    assert (metro["Status"], metro["Stage"]) == ("Won", "Technical Evaluation")

    assert save(metro, Stage="Lost").status_code == 200
    metro = tender(load, "Metro Rail Corp")
    assert (metro["Status"], metro["Stage"]) == ("Won", "Lost")


def test_rows_read_from_another_tab_after_a_failed_read_keep_that_tab(use_sheet, load):
    from tests.fake_sheets import http_error

    sheets = use_sheet(sheet_tabs())
    failures = [http_error(503, "Try again")]

    def fail_once(tab):
        if tab == GOVT and failures:
            raise failures.pop()

    sheets.on_read = fail_once

    rows = load("Govt Tender")

    # The server reads the first tab instead. Its leads must not look like tenders, or be saved to the tender tab.
    assert [row["Company"] for row in rows] == ["Acme"]
    assert {row["_sheet_tab"] for row in rows} == {"Active Leads"}
