"""A save only writes the cells the user changed. Each test checks the whole sheet, so extra writes are caught."""
import copy
import json
import os

import pytest

from tests.fake_sheets import Formula

SEPTEMBER = "Active Leads from Sept "
TOTAL = Formula("=SUM(A2:A9)", "₹1,00,000")


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
def test_a_formula_stays_a_formula_after_another_cell_is_edited(use_sheet, load, save, tab):
    headings = ["Company", "Status", "Revenue Estimations", "Notes"]
    row = ["Acme", "Warm", TOTAL, "Call back"]
    sheets = use_sheet({"Active Leads": [headings], SEPTEMBER: [headings], tab: [headings, row]})
    before = copy.deepcopy(sheets.tabs)

    assert save(load()[0], Status="Hot").status_code == 200

    assert sheets.tabs == {**before, tab: [headings, ["Acme", "Hot", TOTAL, "Call back"]]}


@pytest.mark.parametrize("tab, headings, row", [
    ("Active Leads", ["Date", "Company", "Deadline", "Total"], ["46216", "Acme", "15/7/26", TOTAL]),
    ("Active Leads", ["", "Company", "Status"], ["13-07-26", "Acme", "Warm"]),
    ("Active Leads", ["", "Client", "Company"], ["13-07-26", "Beta", "Acme"]),
    ("Active Leads", ["Date", "Company", "", ""], ["13-07-26", "Acme", "loose", "cells"]),
    ("Active Leads", [" Status ", "Company", "Status", "Status (1)"], ["Hot", "Acme", "Warm", "Cold"]),
    ("Active Leads", ["Company", "Status", "Lead", "Stage", "Lead Status"], ["Acme", "Hot", "Warm", "Won", "Lead"]),
    ("Active Leads", ["Company", "Phone", "Contact No."], ["Acme", "111", "222"]),
    ("PR Leads", ["Company", "Requirement"], ["Acme", "Media plan"]),
    (SEPTEMBER, ["Company", "Lead", "Remarks /Updates"], ["Acme", "Discovery", "Proposal shared"]),
    (SEPTEMBER, ["Company", "Lead", "Lead Status"], ["Acme", "Warm", "Closed Won"]),
    (SEPTEMBER, ["", "Company", "Notes", "", "Notes"], ["46216", "Acme", "first", "loose", "second"]),
])
def test_saving_without_changes_writes_nothing(use_sheet, load, save, tab, headings, row):
    sheets = use_sheet({"Active Leads": [["Date", "Company", "Intro Call"]], SEPTEMBER: [[]], tab: [headings, row]})
    before = copy.deepcopy(sheets.tabs)
    [lead] = load("PR Leads" if tab == "PR Leads" else "Active Leads")
    sheets.write_error = AssertionError("Nothing should be written")

    response = save(lead)

    assert (response.status_code, response.json()["row_version"]) == (200, lead["_row_version"])
    assert sheets.tabs == before


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("headings, field, column", [
    (["Company", "  Notes  ", "Other"], "Notes", 1),
    (["Company", "Notes", "Notes", "Notes"], "Notes", 1),
    (["Company", "Notes", "Notes", "Notes"], "Notes (1)", 2),
    (["Company", "Notes", "Notes", "Notes"], "Notes (2)", 3),
    (["Company", "", "", "Notes"], "Unnamed", 1),
    (["Company", "", "", "Notes"], "Unnamed (1)", 2),
    (["", "Company", "Notes"], "Date", 0),
    (["", "company ", "Date"], "Date", 0),
    (["", "company ", "Date"], "Date (1)", 2),
])
def test_a_change_is_written_to_the_column_it_was_shown_from(use_sheet, load, save, tab, headings, field, column):
    row = [f"cell {number}" for number in range(len(headings))]
    sheets = use_sheet({"Active Leads": [["Company"]], SEPTEMBER: [["Company"]], tab: [headings, row]})
    before = copy.deepcopy(sheets.tabs)
    [lead] = load()
    assert lead[field] == f"cell {column}"

    assert save(lead, **{field: "new"}).status_code == 200

    expected = list(row)
    expected[column] = "new"
    assert sheets.tabs == {**before, tab: [headings, expected]}


def test_when_two_columns_end_up_with_the_same_name_the_one_shown_is_written(use_sheet, load, save):
    headings = ["Company", "Notes", "Notes (1)", "Notes"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "first", "second", "third"]]})
    [acme] = load()
    assert acme["Notes (1)"] == "third"

    save(acme, **{"Notes (1)": "new"})

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "first", "second", "new"]]}


def test_a_date_shown_from_a_column_without_a_heading_can_be_changed_and_cleared(use_sheet, load, save):
    headings = ["", "Client", "Company", ""]
    sheets = use_sheet({"Active Leads": [headings, ["01-11-2026", "Beta", "Acme", "loose"]]})

    save(load()[0], Date="2026-11-20")
    assert sheets.tabs == {"Active Leads": [headings, ["2026-11-20", "Beta", "Acme", "loose"]]}

    save(load()[0], Date="")
    assert sheets.tabs == {"Active Leads": [headings, ["", "Beta", "Acme", "loose"]]}


def test_columns_that_moved_after_loading_are_found_by_their_headings(use_sheet, load, save):
    sheets = use_sheet({"Active Leads": [["Date", "Company", "Phone", "Notes"], ["01-11-2026", "Acme"]]})
    [acme] = load()
    moved = ["Date", "Company", "Notes", "Fax", "Phone"]
    sheets.tabs["Active Leads"][0] = moved

    assert save(acme, Notes="Call back").status_code == 200

    assert sheets.tabs == {"Active Leads": [moved, ["01-11-2026", "Acme", "Call back"]]}


def test_fields_that_are_not_sent_are_left_alone(use_sheet, load, api):
    headings = ["Date", "Company", "Status", "Phone"]
    sheets = use_sheet({"Active Leads": [headings, ["01-11-2026", "Acme", "Warm", "98"]]})

    response = api.put(
        "/api/sheets/lead/2",
        params={"sheet_range": "Active Leads"},
        json={"Phone": "99", "_row_version": load()[0]["_row_version"], "_made_up": "x"},
    )

    assert response.status_code == 200
    assert sheets.tabs == {"Active Leads": [headings, ["01-11-2026", "Acme", "Warm", "99"]]}


class TestCalculatedValues:
    def test_changing_a_september_status_does_not_save_the_calculated_stage(self, use_sheet, load, save):
        headings = ["Company", "Lead", "Lead Status", "Remarks /Updates"]
        tabs = {"Active Leads": [["Date", "Company"]], SEPTEMBER: [headings, ["Acme", "Warm", "Contacted", "Meeting done"]]}
        sheets = use_sheet(tabs)
        [acme] = load()
        assert acme["Stage"] == "Meeting Scheduled"

        save(acme, Status="Hot", Lead="Hot")

        assert sheets.tabs == {**tabs, SEPTEMBER: [headings, ["Acme", "Hot", "Contacted", "Meeting done"]]}

    def test_choosing_the_value_the_sheet_already_has_writes_nothing(self, use_sheet, load, save):
        tabs = {
            "Active Leads": [["Date", "Company"]],
            SEPTEMBER: [["Company", "Lead", "Lead Status"], ["Acme", "Warm", Formula("=B9", "Contacted")]],
        }
        sheets = use_sheet(tabs)
        [acme] = load()
        assert acme["Stage"] == "In Conversation"
        sheets.write_error = AssertionError("Nothing should be written")

        assert save(acme, Stage="Contacted", **{"Lead Status": "Contacted"}).status_code == 200
        assert sheets.tabs == tabs

    def test_pr_leads_keep_their_own_requirement(self, use_sheet, load, save):
        headings = ["Date", "Company", "Requirement", "Status"]
        sheets = use_sheet({"PR Leads": [headings, ["01-11-2026", "Acme", "Media plan", "Warm"]]})

        save(load("PR Leads")[0], Status="Hot")

        assert sheets.tabs == {"PR Leads": [headings, ["01-11-2026", "Acme", "Media plan", "Hot"]]}

    def test_a_local_change_is_not_copied_to_the_sheet_by_another_edit(self, use_sheet, load, save):
        headings = ["Date", "Company", "Status", "Notes"]
        sheets = use_sheet({"Active Leads": [headings, ["01-11-2026", "Acme", "Warm", "Call back"]]})
        with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), "w") as file:
            json.dump({"updated": {"2": {"Status": "Local status"}}, "added": [], "deleted": []}, file)
        [acme] = load()
        assert acme["Status"] == "Local status"

        assert save(acme, Notes="Called").status_code == 200

        assert sheets.tabs == {"Active Leads": [headings, ["01-11-2026", "Acme", "Warm", "Called"]]}


class TestDates:
    @pytest.mark.parametrize("heading", ["Deadline", "Submission Date", "Follow up date", "Due"])
    @pytest.mark.parametrize("in_sheet, submitted", [
        ("46216", "2026-07-13"),
        ("13-07-2026", "2026-07-13"),
        ("13/7/26", "2026-07-13"),
        ("7/13/2026", "2026-07-13"),
        ("13.07.2026", "13-07-26"),
        ("13-Jul-2026", "2026-07-13"),
        ("13 July 26", "2026-07-13"),
        ("Jul 13, 2026", "2026-07-13"),
        ("2026-07-13", "13/07/2026"),
        ("13-07-2026 14:30:00", "2026-07-13"),
        ("13/07/2026 2:30 PM", "2026-07-13"),
        ("2026-07-13T14:30:00.000Z", "2026-07-13"),
    ])
    def test_the_same_day_in_another_format_is_not_a_change(
        self, use_sheet, load, save, heading, in_sheet, submitted
    ):
        tabs = {"Active Leads": [["Company", heading], ["Acme", in_sheet]]}
        sheets = use_sheet(tabs)
        [acme] = load()
        sheets.write_error = AssertionError("Nothing should be written")

        assert save(acme, **{heading: submitted}).status_code == 200
        assert sheets.tabs == tabs

    @pytest.mark.parametrize("heading, in_sheet, submitted", [
        ("Deadline", "13-07-2026", "2026-07-14"),
        ("Deadline", "07-08-2026", "2026-07-08"),
        ("Deadline", "", "2026-07-13"),
        ("Deadline", "13-07-2026", ""),
        ("Deadline", "TBD", "ASAP"),
        ("Deadline", "31-02-2026", "2026-03-03"),
        ("Deadline", "13-07-2026 call back", "13-07-2026 call Monday"),
        ("Deadline", "13-07-2026 14:30", "13-07-2026 16:00"),
        ("Deadline", "13-07-2026", "13-07-2026 16:30"),
        ("Deadline", "13-07-2026 16:30", "13-07-2026"),
        ("Deadline", "13-07-2026", "13-07-2026 16:30 if the client agrees"),
        ("Deadline", "13-07-2026 16:30 if the client agrees", "2026-07-13"),
        ("Deadline", "13-07-2026 25:99", "2026-07-13"),
        ("Deadline", "13-07-2026 13:30 PM", "2026-07-13"),
        ("Submission Date", "13-07-2026 16:30 sharp", "2026-07-13"),
        ("Follow-up 1", "13-07-2026", "13-07-2026 16:30 client rejected the price, send a new proposal"),
        ("Follow-up 1", "13-07-2026 16:30 client rejected the price", "13-07-2026"),
        ("Follow-up 1", "13-07-2026", "13-07-2026 16:30"),
        ("Follow-up 1", "13-07-2026", "2026-07-13"),
        ("Follow-up 2", "13-07-2026 16:30", "2026-07-13"),
        ("Follow up", "13-07-2026", "13/07/2026"),
        ("Amount due", "13-07-2026", "2026-07-13"),
        ("Last Update", "13-07-2026", "2026-07-13"),
        ("Date notes", "13-07-2026", "2026-07-13"),
        ("Remarks /Updates", "13-07-2026", "2026-07-13"),
        ("Notes", "13-07-2026", "2026-07-13"),
    ])
    def test_other_changes_are_saved(self, use_sheet, load, save, heading, in_sheet, submitted):
        sheets = use_sheet({"Active Leads": [["Company", heading, "Status"], ["Acme", in_sheet, "Warm"]]})

        assert save(load()[0], **{heading: submitted}).status_code == 200

        assert sheets.tabs == {"Active Leads": [["Company", heading, "Status"], ["Acme", submitted, "Warm"]]}


class TestTheVersionAfterSavingARowWithFormulas:
    HEADINGS = ["Company", "Status", "Open?", "Notes"]

    def tabs(self):
        is_open = Formula('=IF(B2="Won","No","Yes")', lambda row: "No" if row[1] == "Won" else "Yes")
        return {"Active Leads": [self.HEADINGS, ["Acme", "Warm", is_open, "Call back"]]}

    def test_a_recalculated_formula_still_allows_a_second_quick_edit(self, use_sheet, load, save, api):
        sheets = use_sheet(self.tabs())

        first = save(load()[0], Status="Won")
        assert load()[0]["Open?"] == "No"
        second = api.put(
            "/api/sheets/lead/2",
            params={"sheet_range": "Active Leads"},
            json={"Notes": "Called", "_row_version": first.json()["row_version"]},
        )

        assert second.status_code == 200
        [formula] = [cell for cell in sheets.tabs["Active Leads"][1] if isinstance(cell, Formula)]
        assert sheets.tabs == {"Active Leads": [self.HEADINGS, ["Acme", "Won", formula, "Called"]]}

    @pytest.mark.parametrize("someone_else", [
        lambda rows: rows[1].__setitem__(3, "Someone else's note"),
        lambda rows: rows.insert(1, ["Globex", "Won", Formula("=1", "No"), "Call back"]),
    ], ids=["edits another cell", "moves the row"])
    def test_someone_elses_change_is_still_noticed(self, use_sheet, load, save, someone_else):
        sheets = use_sheet(self.tabs())
        sheets.after_write = lambda: someone_else(sheets.tabs["Active Leads"])

        response = save(load()[0], Status="Won")

        assert (response.status_code, response.json()["row_version"]) == (200, None)


@pytest.mark.parametrize("due", ["13-07-2026 16:30", "13-07-2026 if the client agrees"])
def test_a_deadline_edit_keeps_a_different_due_date(use_sheet, load, save, due):
    headings = ["Company", "Deadline", "Due Date"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "2026-07-13", due]]})

    save(load()[0], Deadline="2026-07-20")

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "2026-07-20", due]]}


def test_a_due_date_edit_keeps_a_deadline_with_a_time(use_sheet, load, save):
    headings = ["Company", "Deadline", "Due Date"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "13-07-2026 16:30", "2026-07-13"]]})

    save(load()[0], **{"Due Date": "2026-07-20"})

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "13-07-2026 16:30", "2026-07-20"]]}


def test_matching_days_in_different_formats_stay_in_sync(use_sheet, load, save):
    headings = ["Company", "Deadline", "Due Date"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "13-07-2026", "2026-07-13"]]})

    save(load()[0], Deadline="2026-07-20")

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "2026-07-20", "2026-07-20"]]}


class TestPrLeadsRequirement:
    """PR Leads shows the sheet's Requirement as stored, blank included, and it can be edited like any other tab."""

    HEADINGS = ["Company", "Requirement", "Status"]

    @pytest.mark.parametrize("in_sheet, shown", [("Media plan", "Media plan"), ("Video Production, ATL", "Video Production, ATL"), ("", "")])
    def test_the_stored_value_is_shown(self, use_sheet, load, in_sheet, shown):
        use_sheet({"PR Leads": [self.HEADINGS, ["Acme", in_sheet, "Warm"]]})

        assert load("PR Leads")[0]["Requirement"] == shown

    def test_a_different_stored_value_can_be_changed(self, use_sheet, load, save):
        sheets = use_sheet({"PR Leads": [self.HEADINGS, ["Acme", "Media plan", "Warm"]]})

        assert save(load("PR Leads")[0], Requirement="Media plan, Video Production", Status="Hot").status_code == 200

        assert sheets.tabs == {"PR Leads": [self.HEADINGS, ["Acme", "Media plan, Video Production", "Hot"]]}

    def test_clearing_it_saves_and_shows_blank(self, use_sheet, load, save):
        sheets = use_sheet({"PR Leads": [self.HEADINGS, ["Acme", "PR, ATL", "Warm"]]})

        assert save(load("PR Leads")[0], Requirement="").status_code == 200

        assert sheets.tabs == {"PR Leads": [self.HEADINGS, ["Acme", "", "Warm"]]}
        assert load("PR Leads")[0]["Requirement"] == ""

    @pytest.mark.parametrize("in_sheet", ["PR", " pr ", ""])
    def test_it_can_be_changed_if_nothing_different_is_hidden(self, use_sheet, load, save, in_sheet):
        sheets = use_sheet({"PR Leads": [self.HEADINGS, ["Acme", in_sheet, "Warm"]]})

        assert save(load("PR Leads")[0], Requirement="PR, SEO").status_code == 200

        assert sheets.tabs == {"PR Leads": [self.HEADINGS, ["Acme", "PR, SEO", "Warm"]]}
