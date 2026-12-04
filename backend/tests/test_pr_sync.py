"""Keeping a PR lead the same on Active Leads and PR Leads. Each test checks the whole sheet, so extra writes are caught."""
import copy
import json
import os

import pytest

from tests.fake_sheets import Formula, http_error

ACTIVE, PR, SEPTEMBER = "Active Leads", "PR Leads", "Active Leads from Sept "
ACTIVE_HEADINGS = ["Date", "Company", "Requirement", "Status", "Phone"]
PR_HEADINGS = ["", "Company", "Contact No.", "Status", "Publication", "Requirement"]
BOTH_WAYS = pytest.mark.parametrize("tab, other", [(ACTIVE, PR), (PR, ACTIVE)])


def active(date="01-11-2026", company="Acme", requirement="PR", status="Warm", phone="98"):
    return [date, company, requirement, status, phone]


def pr(date="01-11-2026", company="Acme", phone="98", status="Warm", publication="Herald", requirement="Media plan"):
    return [date, company, phone, status, publication, requirement]


def tabs(active_rows, pr_rows, september=()):
    return {
        ACTIVE: [ACTIVE_HEADINGS, *active_rows],
        PR: [PR_HEADINGS, *pr_rows],
        SEPTEMBER: [ACTIVE_HEADINGS, *september],
    }


@pytest.fixture
def lead_on(load):
    """The lead in this sheet row: lead_on("Active Leads", 2)."""
    return lambda tab, row: next(lead for lead in load(tab) if lead["_row_num"] == row)


@pytest.mark.parametrize("changes, active_row, pr_row", [
    ({"Status": "Hot", "Lead": "Hot"}, active(status="Hot"), pr(status="Hot")),
    ({"Phone": "99"}, active(phone="99"), pr(phone="99")),
    ({"Contact No.": ""}, active(phone=""), pr(phone="")),
    ({"Company": "Acme India"}, active(company="Acme India"), pr(company="Acme India")),
    ({"Date": "2026-11-20"}, active(date="2026-11-20"), pr(date="2026-11-20")),
])
@BOTH_WAYS
def test_a_clear_pair_is_kept_the_same_both_ways(use_sheet, save, lead_on, tab, other, changes, active_row, pr_row):
    sheets = use_sheet(tabs([active()], [pr()]))

    assert save(lead_on(tab, 2), **changes).status_code == 200

    assert sheets.tabs == tabs([active_row], [pr_row])


@pytest.mark.parametrize("requirement, synced", [
    ("PR", True), ("pr", True), ("SEO, PR", True), ("Digital-PR", True),
    ("SEO", False), ("PRINT", False), ("", False),
])
def test_only_pr_leads_on_active_leads_are_synced(use_sheet, save, lead_on, requirement, synced):
    sheets = use_sheet(tabs([active(requirement=requirement)], [pr()]))

    save(lead_on(ACTIVE, 2), Status="Hot")

    assert sheets.tabs == tabs([active(requirement=requirement, status="Hot")], [pr(status="Hot" if synced else "Warm")])


@pytest.mark.parametrize("first", ["SEO deal first", "PR lead first"])
def test_a_separate_seo_deal_with_the_same_company_is_not_touched(use_sheet, save, lead_on, first):
    seo, pr_lead = active(requirement="SEO", phone="11"), active(requirement="PR, SEO")
    rows = [seo, pr_lead] if first == "SEO deal first" else [pr_lead, seo]
    sheets = use_sheet(tabs(rows, [pr()]))

    save(lead_on(PR, 2), Status="Hot")
    rows[rows.index(pr_lead)] = active(requirement="PR, SEO", status="Hot")
    assert sheets.tabs == tabs(rows, [pr(status="Hot")])

    save(lead_on(ACTIVE, rows.index(seo) + 2), Status="Lost")
    rows[rows.index(seo)] = active(requirement="SEO", phone="11", status="Lost")
    assert sheets.tabs == tabs(rows, [pr(status="Hot")])


def test_other_columns_and_formulas_keep_their_values(use_sheet, save, lead_on):
    total = Formula("=A1", "Herald")
    sheets = use_sheet(tabs([active()], [pr(phone="different", publication=total)]))

    save(lead_on(ACTIVE, 2), Status="Hot")

    assert sheets.tabs == tabs([active(status="Hot")], [pr(phone="different", status="Hot", publication=total)])


def test_the_company_matches_without_case_or_spaces_at_the_ends(use_sheet, save, lead_on):
    sheets = use_sheet(tabs([active(company=" ACME ")], [pr(company="Acme")]))

    save(lead_on(ACTIVE, 2), Status="Hot")

    assert sheets.tabs == tabs([active(company=" ACME ", status="Hot")], [pr(status="Hot")])


@BOTH_WAYS
def test_the_date_chooses_between_leads_with_the_same_company(use_sheet, save, lead_on, tab, other):
    active_rows = [active(date="05-11-2026"), active(date="1 Nov 2026"), active(company="Globex")]
    pr_rows = [pr(date="2026-11-09"), pr(date="05/11/26"), pr(date="46327")]
    sheets = use_sheet(tabs(active_rows, pr_rows))

    # 46327 is how Sheets stores 1 November 2026.
    save(lead_on(tab, 3 if tab == ACTIVE else 4), Status="Hot", Date="2026-12-01")

    active_rows[1] = active(date="2026-12-01", status="Hot")
    pr_rows[2] = pr(date="2026-12-01", status="Hot")
    assert sheets.tabs == tabs(active_rows, pr_rows)


@pytest.mark.parametrize("active_dates, pr_dates", [
    (["01-11-2026"], ["02-11-2026", "03-11-2026"]),
    (["01-11-2026"], ["01-11-2026", "01/11/26"]),
    (["01-11-2026", "2026-11-01"], ["01-11-2026"]),
    (["01-11-2026", "02-11-2026"], ["02-11-2026"]),
    ([""], ["", "02-11-2026"]),
    (["", "02-11-2026"], [""]),
    (["TBD"], ["TBD", "02-11-2026"]),
    (["01-11-2026"], []),
], ids=["no date matches", "two match there", "two match here", "only another lead matches", "blank dates",
        "blank dates here", "not dates", "no PR lead there"])
@BOTH_WAYS
def test_an_unclear_match_is_not_synced(use_sheet, save, lead_on, tab, other, active_dates, pr_dates):
    dates = {ACTIVE: active_dates, PR: pr_dates} if tab == ACTIVE else {ACTIVE: pr_dates, PR: active_dates}
    before = tabs([active(date=d) for d in dates[ACTIVE]], [pr(date=d) for d in dates[PR]])
    sheets = use_sheet(before)

    save(lead_on(tab, 2), Status="Hot")

    expected = copy.deepcopy(before)
    expected[tab][1][3] = "Hot"
    assert sheets.tabs == expected


def test_leads_without_a_company_never_match(use_sheet, save, lead_on):
    sheets = use_sheet(tabs([active(company="")], [pr(company="")]))

    save(lead_on(ACTIVE, 2), Status="Hot")

    assert sheets.tabs == tabs([active(company="", status="Hot")], [pr(company="")])


def test_dividers_do_not_count_as_leads(use_sheet, save, lead_on):
    divider = ["", "Acme"]
    sheets = use_sheet(tabs([active()], [divider, pr()]))

    save(lead_on(ACTIVE, 2), Status="Hot")

    assert sheets.tabs == tabs([active(status="Hot")], [divider, pr(status="Hot")])


def test_september_leads_are_never_synced(use_sheet, save, load):
    sheets = use_sheet(tabs([], [pr()], september=[active()]))
    [acme] = load(ACTIVE)

    save(acme, Phone="99")

    assert sheets.tabs == tabs([], [pr()], september=[active(phone="99")])


@pytest.mark.parametrize("before, after", [("PR", "PR, SEO"), ("PR", "SEO"), ("SEO", "PR"), ("PR", "")])
def test_requirement_is_never_synced(use_sheet, save, lead_on, before, after):
    sheets = use_sheet(tabs([active(requirement=before)], [pr()]))

    save(lead_on(ACTIVE, 2), Requirement=after)

    assert sheets.tabs == tabs([active(requirement=after)], [pr()])


@pytest.mark.parametrize("before, after", [("PR", "SEO"), ("SEO", "PR")])
def test_a_lead_must_be_pr_before_and_after_the_edit(use_sheet, save, lead_on, before, after):
    sheets = use_sheet(tabs([active(requirement=before)], [pr()]))

    save(lead_on(ACTIVE, 2), Requirement=after, Status="Hot")

    assert sheets.tabs == tabs([active(requirement=after, status="Hot")], [pr()])


def test_pr_leads_requirement_is_not_copied_to_active_leads(use_sheet, save, lead_on):
    sheets = use_sheet(tabs([active(requirement="PR, SEO")], [pr(requirement="PR")]))

    save(lead_on(PR, 2), Requirement="SEO", Status="Hot")

    assert sheets.tabs == tabs([active(requirement="PR, SEO", status="Hot")], [pr(requirement="SEO", status="Hot")])


def test_syncing_never_adds_a_column(use_sheet, save, lead_on):
    sheets = use_sheet(tabs([active()], [pr()]))
    # No Email Id here: Active Leads has no column for it, and that edit is now refused (see test_new_columns).
    changes = {"Tender ID": "GEM/1", "Follow up date": "2026-12-01", "Remarks /Updates": "Called"}

    save(lead_on(ACTIVE, 2), Publication="Times", **changes)

    expected = tabs([active()], [pr(publication="Times")])
    # Publication is a new field here, but PR Leads already has that column.
    expected[ACTIVE][0] = [*ACTIVE_HEADINGS, *sheets.tabs[ACTIVE][0][5:]]
    expected[ACTIVE][1] = [*active(), *sheets.tabs[ACTIVE][1][5:]]
    assert dict(zip(sheets.tabs[ACTIVE][0][5:], sheets.tabs[ACTIVE][1][5:])) == {
        "Publication": "Times", "Tender ID": "GEM/1", "Follow up date": "2026-12-01", "Remarks /Updates": "Called",
    }
    assert sheets.tabs == expected


def test_a_local_change_does_not_affect_the_match(use_sheet, save, lead_on):
    sheets = use_sheet(tabs([active(requirement="SEO")], [pr()]))
    with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), "w") as file:
        json.dump({"updated": {"2": {"Requirement": "PR"}}, "added": [], "deleted": []}, file)
    lead = lead_on(ACTIVE, 2)
    assert lead["Requirement"] == "PR"

    save(lead, Status="Hot")

    assert sheets.tabs == tabs([active(requirement="SEO", status="Hot")], [pr()])


class TestWhenSyncingDoesNotWork:
    def assert_saved(self, response, lead_on, expected, sheets):
        assert response.status_code == 200
        assert sheets.tabs == expected
        assert response.json()["row_version"] == lead_on(ACTIVE, 2)["_row_version"]

    def test_the_main_save_still_works_if_the_other_tab_cannot_be_written(self, use_sheet, save, lead_on):
        sheets = use_sheet(tabs([active()], [pr()]))
        sheets.after_write = lambda: setattr(sheets, "write_error", http_error(403, "Protected range"))

        response = save(lead_on(ACTIVE, 2), Status="Hot")

        self.assert_saved(response, lead_on, tabs([active(status="Hot")], [pr()]), sheets)
        assert lead_on(PR, 2)["Status"] == "Warm"

    def test_the_main_save_still_works_if_the_other_tab_does_not_exist(self, use_sheet, save, lead_on):
        sheets = use_sheet({ACTIVE: [ACTIVE_HEADINGS, active()]})

        response = save(lead_on(ACTIVE, 2), Status="Hot")

        self.assert_saved(response, lead_on, {ACTIVE: [ACTIVE_HEADINGS, active(status="Hot")]}, sheets)

    def test_the_main_save_still_works_if_the_other_tab_cannot_be_read(self, use_sheet, save, lead_on):
        sheets = use_sheet(tabs([active()], [pr()]))
        lead = lead_on(ACTIVE, 2)

        def fail_on_pr_leads(tab):
            if tab == PR:
                raise http_error(503, "The service is currently unavailable.")

        sheets.on_read = fail_on_pr_leads

        response = save(lead, Status="Hot")

        sheets.on_read = lambda tab: None
        self.assert_saved(response, lead_on, tabs([active(status="Hot")], [pr()]), sheets)

    @pytest.mark.parametrize("someone_else", [
        lambda rows: rows.insert(1, pr(company="Globex")),
        lambda rows: rows[1].__setitem__(4, "Times"),
        lambda rows: rows.pop(1),
    ], ids=["moves the row", "edits the row", "deletes the row"])
    def test_a_matching_row_that_changed_during_the_save_is_not_touched(
        self, use_sheet, save, lead_on, someone_else
    ):
        sheets = use_sheet(tabs([active()], [pr()]))
        sheets.after_write = lambda: someone_else(sheets.tabs[PR])
        expected = tabs([active(status="Hot")], [pr()])
        someone_else(expected[PR])

        response = save(lead_on(ACTIVE, 2), Status="Hot")

        self.assert_saved(response, lead_on, expected, sheets)

    def test_view_only_access_changes_neither_tab(self, use_sheet, save, lead_on):
        before = tabs([active()], [pr()])
        sheets = use_sheet(before, read_only=True)

        assert save(lead_on(ACTIVE, 2), Status="Hot").json()["local_fallback"] is True

        assert sheets.tabs == before


@BOTH_WAYS
@pytest.mark.parametrize("other_rows", [1, 0], ids=["match", "no match"])
def test_a_row_that_moves_while_the_other_tab_is_read_is_not_changed(
    use_sheet, save, lead_on, tab, other, other_rows
):
    rows = {ACTIVE: [active()], PR: [pr()]}
    rows[other] = rows[other][:other_rows]
    sheets = use_sheet(tabs(rows[ACTIVE], rows[PR]))
    lead = lead_on(tab, 2)
    globex = active(company="Globex") if tab == ACTIVE else pr(company="Globex")

    def move_row(read_tab):
        if read_tab == other:
            sheets.on_read = lambda tab: None
            sheets.tabs[tab].insert(1, list(globex))

    sheets.on_read = move_row

    assert save(lead, Status="Hot").status_code == 409

    rows[tab].insert(0, globex)
    assert sheets.tabs == tabs(rows[ACTIVE], rows[PR])


def test_syncing_never_replaces_a_different_value_in_the_other_tab(use_sheet, save, lead_on):
    two_phones = ["", "Company", "Contact No.", "Phone", "Status"]
    for other_row, synced in [
        (["", "Acme", "98", "77", "Warm"], ["", "Acme", "99", "77", "Hot"]),
        (["", "Acme", "66", "77", "Warm"], ["", "Acme", "66", "77", "Hot"]),
        (["", "Acme", "98", "", "Warm"], ["", "Acme", "99", "99", "Hot"]),
    ]:
        sheets = use_sheet({ACTIVE: [ACTIVE_HEADINGS, active()], PR: [two_phones, other_row]})

        save(lead_on(ACTIVE, 2), Phone="99", Status="Hot", Lead="Hot")

        assert sheets.tabs == {ACTIVE: [ACTIVE_HEADINGS, active(phone="99", status="Hot")], PR: [two_phones, synced]}


@pytest.mark.parametrize("edited, value, main_row, synced", [
    ("Company POC Phone Number", "333", ["Acme Ltd", "RoadRunner", "111", "333"], ["Acme Ltd", "111"]),
    ("Company POC Phone Number", "", ["Acme Ltd", "RoadRunner", "111", ""], ["Acme Ltd", "111"]),
    ("Company/Brand Name", "Road Runner 2", ["Acme Ltd", "Road Runner 2", "111", "222"], ["Acme Ltd", "111"]),
    ("Company/Brand Name", "", ["Acme Ltd", "", "111", "222"], ["Acme Ltd", "111"]),
    ("Phone", "333", ["Acme Ltd", "RoadRunner", "333", "222"], ["Acme Ltd", "333"]),
    ("Phone", "", ["Acme Ltd", "RoadRunner", "", "222"], ["Acme Ltd", ""]),
    ("Company", "Acme India", ["Acme India", "RoadRunner", "111", "222"], ["Acme India", "111"]),
])
@BOTH_WAYS
def test_if_the_main_rows_values_differ_only_the_edited_ones_old_value_is_synced(
    use_sheet, lead_on, api, tab, other, edited, value, main_row, synced
):
    main = ["Date", "Requirement", "Company", "Company/Brand Name", "Phone", "Company POC Phone Number"]
    short = ["Date", "Requirement", "Company", "Phone"]
    start = ["01-11-2026", "PR"]
    sheets = use_sheet({
        tab: [main, [*start, "Acme Ltd", "RoadRunner", "111", "222"]],
        other: [short, [*start, "Acme Ltd", "111"]],
    })
    lead = lead_on(tab, 2)

    response = api.put(
        "/api/sheets/lead/2", params={"sheet_range": tab}, json={edited: value, "_row_version": lead["_row_version"]}
    )

    assert response.status_code == 200
    assert sheets.tabs == {tab: [main, [*start, *main_row]], other: [short, [*start, *synced]]}


def test_a_blank_cell_on_the_other_tab_stays_blank_if_the_main_rows_values_differ(use_sheet, lead_on, api):
    headings = ["Company", "Requirement", "Phone", "Company POC Phone Number"]
    other = [["Company", "Requirement", "Phone"], ["Acme", "PR", ""]]
    sheets = use_sheet({ACTIVE: [headings, ["Acme", "PR", "111", "222"]], PR: other})

    body = {"Phone": "333", "_row_version": lead_on(ACTIVE, 2)["_row_version"]}
    api.put("/api/sheets/lead/2", params={"sheet_range": ACTIVE}, json=body)

    assert sheets.tabs == {ACTIVE: [headings, ["Acme", "PR", "333", "222"]], PR: other}


class TestDeletingAPrLead:
    """Deleting a PR lead also deletes its copy on the other tab, if the match is certain and the copy hasn't changed."""

    @BOTH_WAYS
    def test_a_clear_pair_is_deleted_from_both_tabs(self, use_sheet, delete, lead_on, tab, other):
        sheets = use_sheet(tabs(
            [active(company="Globex"), active(), active(company="Initech", requirement="SEO")],
            [pr(company="Globex Media"), pr(), pr(company="Umbrella")],
            september=[active()],
        ))

        response = delete(lead_on(tab, 3))

        assert response.status_code == 200
        assert response.json() == {"ok": True}
        assert sheets.tabs == tabs(
            [active(company="Globex"), active(company="Initech", requirement="SEO")],
            [pr(company="Globex Media"), pr(company="Umbrella")],
            september=[active()],
        )

    @pytest.mark.parametrize("deleted, active_rows, pr_rows", [
        ((PR, 2), [active(requirement="SEO", phone="11")], []),
        ((ACTIVE, 2), [active(requirement="PR, SEO")], [pr()]),
    ], ids=["the PR lead", "the SEO deal"])
    def test_a_separate_seo_deal_with_the_same_company_is_not_deleted(
        self, use_sheet, delete, lead_on, deleted, active_rows, pr_rows
    ):
        sheets = use_sheet(tabs([active(requirement="SEO", phone="11"), active(requirement="PR, SEO")], [pr()]))

        assert delete(lead_on(*deleted)).status_code == 200

        assert sheets.tabs == tabs(active_rows, pr_rows)

    @pytest.mark.parametrize("active_dates, pr_dates", [
        (["01-11-2026"], ["02-11-2026", "03-11-2026"]),
        (["01-11-2026"], ["01-11-2026", "01/11/26"]),
        ([""], ["", "02-11-2026"]),
    ], ids=["no date matches", "two match there", "blank dates"])
    @BOTH_WAYS
    def test_an_unclear_match_deletes_nothing_else(self, use_sheet, delete, lead_on, tab, other, active_dates, pr_dates):
        dates = {ACTIVE: active_dates, PR: pr_dates} if tab == ACTIVE else {ACTIVE: pr_dates, PR: active_dates}
        before = tabs([active(date=d) for d in dates[ACTIVE]], [pr(date=d) for d in dates[PR]])
        sheets = use_sheet(before)

        assert delete(lead_on(tab, 2)).status_code == 200

        expected = copy.deepcopy(before)
        del expected[tab][1]
        assert sheets.tabs == expected

    @BOTH_WAYS
    def test_a_copy_with_a_different_date_is_not_deleted(self, use_sheet, delete, lead_on, tab, other):
        before = tabs([active(date="01-11-2026")], [pr(date="05-11-2026")])
        sheets = use_sheet(before)

        assert delete(lead_on(tab, 2)).json() == {"ok": True}

        expected = copy.deepcopy(before)
        del expected[tab][1]
        assert sheets.tabs == expected

    @pytest.mark.parametrize("someone_else", [
        lambda rows: rows.insert(1, pr(company="Globex")),
        lambda rows: rows[1].__setitem__(4, "Times"),
    ], ids=["moves the copy", "edits the copy"])
    def test_a_copy_that_changed_since_it_was_found_is_not_deleted(self, use_sheet, delete, lead_on, someone_else):
        sheets = use_sheet(tabs([active()], [pr()]))
        sheets.after_write = lambda: someone_else(sheets.tabs[PR])
        expected = tabs([], [pr()])
        someone_else(expected[PR])

        assert delete(lead_on(ACTIVE, 2)).json() == {"ok": True}

        assert sheets.tabs == expected

    @BOTH_WAYS
    def test_a_row_that_moves_while_the_other_tab_is_read_is_not_deleted(self, use_sheet, delete, lead_on, tab, other):
        sheets = use_sheet(tabs([active()], [pr()]))
        lead = lead_on(tab, 2)
        globex = active(company="Globex") if tab == ACTIVE else pr(company="Globex")

        def move_row(read_tab):
            if read_tab == other:
                sheets.on_read = lambda tab: None
                sheets.tabs[tab].insert(1, list(globex))

        sheets.on_read = move_row

        assert delete(lead).status_code == 409

        rows = {ACTIVE: [active()], PR: [pr()]}
        rows[tab].insert(0, globex)
        assert sheets.tabs == tabs(rows[ACTIVE], rows[PR])

    def test_the_main_delete_still_works_if_the_copy_cannot_be_deleted(self, use_sheet, delete, lead_on):
        sheets = use_sheet(tabs([active()], [pr()]))
        sheets.after_write = lambda: setattr(sheets, "write_error", http_error(403, "Protected range"))

        assert delete(lead_on(PR, 2)).json() == {"ok": True}

        assert sheets.tabs == tabs([active()], [])

    def test_a_local_change_below_the_copy_stays_with_its_lead(self, use_sheet, delete, lead_on, load):
        use_sheet(tabs([active()], [pr(), pr(company="Umbrella")]))
        with open(os.path.join(os.environ["DATA_DIR"], "local_overrides.json"), "w") as file:
            json.dump({"updated": {"pr leads!3": {"Status": "Hot"}}, "added": [], "deleted": []}, file)

        delete(lead_on(ACTIVE, 2))

        assert [(lead["Company"], lead["Status"]) for lead in load(PR)] == [("Umbrella", "Hot")]

    def test_view_only_access_leaves_the_other_tab_alone(self, use_sheet, delete, lead_on):
        before = tabs([active()], [pr()])
        sheets = use_sheet(before, read_only=True)

        assert delete(lead_on(PR, 2)).json() == {"ok": True, "local_fallback": True}

        assert sheets.tabs == before
        assert lead_on(ACTIVE, 2)["Company"] == "Acme"
