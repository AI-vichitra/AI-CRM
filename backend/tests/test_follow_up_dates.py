"""Clear and Postpone on Follow-Ups. Each test checks the whole sheet's own columns, so extra writes are caught."""
import pytest

from tests.test_alias_groups import edit_window

SEPTEMBER = "Active Leads from Sept "
LATEST = "Follow Up Date (Latest )"


@pytest.fixture
def follow_ups_column(api):
    """The column Follow-Ups saves to: the first follow-up heading in the list, which can be from another tab."""

    def find():
        headings = api.get("/api/sheets/data", params={"sheet_range": "Active Leads"}).json()["headers"]
        return next((h for h in headings if "follow up" in h.lower() or "followup" in h.lower()), "Follow up date")

    return find


def dates_shown(lead):
    """Follow-Ups shows the first date it finds under any of these names."""
    return {value for name, value in lead.items() if "follow" in name.lower() and "date" in name.lower() and value}


@pytest.mark.parametrize("new_date", ["", "16/11/2026"], ids=["clear", "postpone"])
@pytest.mark.parametrize("active, september, tab", [
    (["Follow up date"], [], "Active Leads"),
    ([LATEST], [], "Active Leads"),
    (["Follow Up Date"], [], "Active Leads"),
    (["follow up date"], [], "Active Leads"),
    (["Follow-up Date"], [], "Active Leads"),
    (["Follow up date", LATEST], [], "Active Leads"),
    ([LATEST, "Follow up date"], [], "Active Leads"),
    ([], ["Follow up date"], SEPTEMBER),
    ([], [LATEST], SEPTEMBER),
    (["Follow up date"], [LATEST], SEPTEMBER),
    (["Follow up date"], [LATEST], "Active Leads"),
    ([LATEST], ["Follow up date"], SEPTEMBER),
    ([LATEST], ["Follow up date"], "Active Leads"),
    ([], [LATEST, "Follow up date"], SEPTEMBER),
])
def test_clear_and_postpone(use_sheet, load, save, follow_ups_column, active, september, tab, new_date):
    names = {"Active Leads": active, SEPTEMBER: september}
    headings = {name: ["Company", "Requirement", *columns] for name, columns in names.items()}
    tabs = {name: [headings[name]] for name in names}
    tabs[tab] = [headings[tab], ["Acme", "SEO", *["20-11-2026"] * len(names[tab])]]
    sheets = use_sheet(tabs)
    [acme] = load()
    assert dates_shown(acme) == {"20-11-2026"}

    assert save(acme, **{follow_ups_column(): new_date}).status_code == 200

    expected = {**tabs, tab: [headings[tab], ["Acme", "SEO", *[new_date] * len(names[tab])]]}
    assert {n: [cells[:len(headings[n])] for cells in rows] for n, rows in sheets.tabs.items()} == expected
    assert dates_shown(load()[0]) == ({new_date} if new_date else set())


@pytest.mark.parametrize("filled", [["Follow up date"], [LATEST]])
@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
def test_clear_works_when_only_one_of_the_two_columns_has_the_date(
    use_sheet, load, save, follow_ups_column, filled, tab
):
    headings = ["Company", "Requirement", "Follow up date", LATEST]
    row = ["Acme", "SEO", *["20-11-2026" if name in filled else "" for name in headings[2:]]]
    tabs = {"Active Leads": [headings], SEPTEMBER: [headings], tab: [headings, row]}
    sheets = use_sheet(tabs)

    save(load()[0], **{follow_ups_column(): ""})

    assert sheets.tabs == {**tabs, tab: [headings, ["Acme", "SEO", "", ""]]}
    assert dates_shown(load()[0]) == set()


def test_clear_works_for_a_lead_on_a_tab_with_another_follow_up_name(use_sheet, load, save, follow_ups_column):
    tabs = {
        "Active Leads": [["Company", "Requirement", LATEST]],
        "Internal Leads": [["Company", "Requirement", "Follow up date"], ["Acme", "SEO", "20-11-2026"]],
    }
    sheets = use_sheet(tabs)
    [acme] = load("Internal Leads")
    assert follow_ups_column() == LATEST

    save(acme, **{LATEST: ""})

    assert sheets.tabs == {**tabs, "Internal Leads": [tabs["Internal Leads"][0], ["Acme", "SEO", ""]]}
    assert dates_shown(load("Internal Leads")[0]) == set()


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("heading", ["Follow up date", LATEST, "Follow Up Date", "follow up date", "Follow-up Date"])
@pytest.mark.parametrize("new_date", ["", "2026-11-25"])
def test_the_edit_window_shows_and_changes_the_follow_up_date(use_sheet, load, api, tab, heading, new_date):
    headings = ["Company", "Requirement", heading]
    tabs = {"Active Leads": [["Company"]], SEPTEMBER: [["Company"]], tab: [headings, ["Acme", "SEO", "20-11-2026"]]}
    sheets = use_sheet(tabs)
    [acme] = load()
    assert acme["Follow up date"] == "20-11-2026"

    body = edit_window(acme, follow_up=new_date)
    response = api.put(f"/api/sheets/lead/{acme['_row_num']}", params={"sheet_range": acme["_sheet_tab"]}, json=body)

    assert response.status_code == 200
    assert {n: [cells[:3] for cells in rows] for n, rows in sheets.tabs.items()} == {
        **tabs, tab: [headings, ["Acme", "SEO", new_date]]
    }
