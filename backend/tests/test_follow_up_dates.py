"""Clear and Postpone on Follow-Ups. Each test checks the whole sheet, so extra writes are caught."""
import json
import os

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

    assert sheets.tabs == {**tabs, tab: [headings[tab], ["Acme", "SEO", *[new_date] * len(names[tab])]]}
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
    assert sheets.tabs == {**tabs, tab: [headings, ["Acme", "SEO", new_date]]}


FIRST, SECOND = "05-12-2026", "20-11-2026"
BOTH = ["Follow up date", LATEST]


class TestDifferentDates:
    """One lead has a different date in each of two follow-up columns."""

    HEADINGS = ["Company", "Requirement", *BOTH]

    @pytest.fixture(params=["Active Leads", SEPTEMBER, "PR Leads", "view-only"])
    def saved_dates(self, request, use_sheet, load, api):
        """Save these dates and return what the row's two columns hold, after checking everything else."""

        def run(changes):
            read_only = request.param == "view-only"
            tab = "Active Leads" if read_only else request.param
            row = ["Acme", "PR", FIRST, SECOND]
            tabs = {name: [["Company"]] for name in ("Active Leads", SEPTEMBER, "PR Leads")}
            tabs[tab] = [self.HEADINGS, row]
            sheets = use_sheet(tabs, read_only=read_only)
            [lead] = load("PR Leads" if tab == "PR Leads" else "Active Leads")
            assert [lead[name] for name in BOTH] == [FIRST, SECOND]

            response = api.put(
                f"/api/sheets/lead/{lead['_row_num']}",
                params={"sheet_range": lead["_sheet_tab"]},
                json={**changes, "_row_version": lead["_row_version"]},
            )

            assert response.status_code == 200
            if read_only:
                assert sheets.tabs == tabs
                with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json")) as file:
                    local = json.load(file)["updated"]["active leads!2"]
                assert set(local) <= set(BOTH)
                return [local.get(name, old) for name, old in zip(BOTH, row[2:])]
            [headings, cells] = sheets.tabs[tab]
            assert (headings, cells[:2]) == (self.HEADINGS, row[:2])
            assert {**sheets.tabs, tab: None} == {**tabs, tab: None}
            return cells[2:]

        return run

    @pytest.mark.parametrize("names", [BOTH, BOTH[::-1], [*BOTH, "Follow Up Date", "Follow-up Date"]])
    def test_clear_removes_both(self, saved_dates, names):
        assert saved_dates(dict.fromkeys(names, "")) == ["", ""]

    def test_postpone_changes_both(self, saved_dates):
        assert saved_dates(dict.fromkeys([*BOTH, "Follow Up Date"], "16/12/2026")) == ["16/12/2026", "16/12/2026"]

    @pytest.mark.parametrize("name, expected", [(BOTH[0], ["", SECOND]), (BOTH[1], [FIRST, ""])])
    def test_clearing_one_only_clears_that_one(self, saved_dates, name, expected):
        assert saved_dates({name: ""}) == expected

    def test_one_can_be_cleared_while_the_other_changes(self, saved_dates):
        assert saved_dates({BOTH[0]: "", BOTH[1]: "2026-12-25"}) == ["", "2026-12-25"]


def test_matching_dates_can_be_changed_differently(use_sheet, load, api):
    headings = ["Company", "Requirement", *BOTH]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "SEO", FIRST, FIRST]]})

    body = {BOTH[0]: "", BOTH[1]: "2026-12-25", "_row_version": load()[0]["_row_version"]}
    api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body)

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "SEO", "", "2026-12-25"]]}


def test_clearing_different_dates_also_clears_them_on_the_other_pr_tab(use_sheet, load, api):
    headings = ["Company", "Requirement", *BOTH]
    tabs = {name: [headings, ["Acme", "PR", FIRST, SECOND]] for name in ("Active Leads", "PR Leads")}
    sheets = use_sheet(tabs)

    body = {**dict.fromkeys(BOTH, ""), "_row_version": load()[0]["_row_version"]}
    api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body)

    assert sheets.tabs == {name: [headings, ["Acme", "PR", "", ""]] for name in tabs}
