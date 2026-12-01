"""Column names that mean the same thing. Each test checks the whole sheet, so extra writes are caught."""
import copy

import pytest

SEPTEMBER = "Active Leads from Sept "
REVENUE = "Revenue Estimation (In INR) (Oct 26 - Mar 27)"


def shown(lead, *names):
    return next((lead[name] for name in names if lead.get(name)), "")


def edit_window(lead, **edits):
    """
    What ActionConversationModal.handleSaveLeadDetails can send: every form field, under every name it uses.
    It only sends Lead Status and Lead if the user changed them.
    """
    def copy(name, first, value):
        return {name: value} if lead.get(name, "") == lead.get(first, "") else {}

    form = {
        "company": shown(lead, "Company", "Company Name"),
        "date": shown(lead, "Date", "date"),
        "cog_poc": shown(lead, "Cog POC", "Cog POC Name"),
        "source": shown(lead, "Lead Source", "Source", "Sources"),
        "poc_name": shown(lead, "POC Name", "Name"),
        "phone": shown(lead, "Contact No.", "Phone"),
        "email": shown(lead, "Email Id", "Email"),
        "retainer": shown(lead, "Retainer Cost", "Retainer cost"),
        "revenue": shown(lead, REVENUE, "Revenue Estimations", "Revenue Estimation"),
        "stage": shown(lead, "Stage", "Lead Status"),
        "status": shown(lead, "Status", "Lead"),
        "follow_up": shown(lead, "Follow up date", "Follow-up Date", "follow up date"),
        "deadline": shown(lead, "Deadline", "deadline", "Due Date", "Due"),
        "remarks": shown(lead, "Remarks /Updates", "Last Update"),
        **edits,
    }
    return {
        **lead,
        "Company": form["company"],
        **copy("Company Name", "Company", form["company"]),
        "Date": form["date"],
        "Cog POC": form["cog_poc"],
        "POC email": "",
        "Lead Source": form["source"],
        **copy("Source", "Lead Source", form["source"]),
        "POC Name": form["poc_name"],
        "Contact No.": form["phone"],
        "Email Id": form["email"],
        "Type of Project": "",
        "Retainer Cost": form["retainer"],
        REVENUE: form["revenue"],
        **copy("Revenue Estimation", REVENUE, form["revenue"]),
        "Stage": form["stage"],
        **(copy("Lead Status", "Stage", form["stage"]) if "stage" in edits else {}),
        "Status": form["status"],
        **(copy("Lead", "Status", form["status"]) if "status" in edits else {}),
        "Follow up date": form["follow_up"],
        "Deadline": form["deadline"],
        **copy("Due Date", "Deadline", form["deadline"]),
        "Remarks /Updates": form["remarks"],
        "Message from Prospect": "",
        "Intro Call": "",
        "Follow-up 1": "",
        "Follow-up 2": "",
        "Linkedin Ad Link": "",
    }


# The name the edit window shows each field under
WINDOW_NAMES = ["Company", "Date", "Cog POC", "Lead Source", "POC Name", "Contact No.", "Email Id", "Retainer Cost",
                REVENUE, "Stage", "Status", "Deadline", "Remarks /Updates"]

NAMES = [
    ("company", "Company", "Initech"),
    ("company", "Company Name", "Initech"),
    ("company", "Company/Brand Name", "Initech"),
    ("date", "Date", "02-12-2026"),
    ("date", "date", "02-12-2026"),
    ("cog_poc", "Cog POC", "Meera"),
    ("cog_poc", "Cog POC Name", "Meera"),
    ("source", "Lead Source", "Website"),
    ("source", "Source", "Website"),
    ("poc_name", "POC Name", "Kiran"),
    ("poc_name", "Name", "Kiran"),
    ("poc_name", "Company POC Name", "Kiran"),
    ("phone", "Contact No.", "222"),
    ("phone", "Phone", "222"),
    ("phone", "Company POC Phone Number", "222"),
    ("email", "Email Id", "new@acme.in"),
    ("email", "Email", "new@acme.in"),
    ("email", "Company POC Email ID", "new@acme.in"),
    ("retainer", "Retainer Cost", "900"),
    ("retainer", "Retainer cost", "900"),
    ("revenue", REVENUE, "900"),
    ("revenue", "Revenue Estimations", "900"),
    ("revenue", "Revenue Estimation", "900"),
    ("stage", "Stage", "Pitch again"),
    ("stage", "Lead Status", "Pitch again"),
    ("status", "Status", "Hot"),
    ("status", "Lead", "Hot"),
    ("deadline", "Deadline", "02-12-2026"),
    ("deadline", "deadline", "02-12-2026"),
    ("deadline", "Due Date", "02-12-2026"),
    ("deadline", "Due", "02-12-2026"),
    ("remarks", "Remarks /Updates", "Called"),
    ("remarks", "Last Update", "Called"),
    ("remarks", "Notes / Remarks", "Called"),
]
OLD = {"date": "01-11-2026", "deadline": "01-11-2026", "stage": "Pitch", "status": "Trial"}


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("field, heading, new", NAMES)
@pytest.mark.parametrize("action", ["change", "clear"])
def test_the_edit_window_can_change_and_clear_every_name(use_sheet, load, api, tab, field, heading, new, action):
    value = new if action == "change" else ""
    headings = ["Requirement", heading, "Publication", "Priority"]
    row = ["SEO", OLD.get(field, "old value"), "Herald", "1"]
    sheets = use_sheet({"Active Leads": [["Requirement"]], SEPTEMBER: [["Requirement"]], tab: [headings, row]})
    before = copy.deepcopy(sheets.tabs)
    [lead] = load()

    response = api.put(
        f"/api/sheets/lead/{lead['_row_num']}",
        params={"sheet_range": lead["_sheet_tab"]},
        json=edit_window(lead, **{field: value}),
    )

    assert response.status_code == 200
    assert sheets.tabs == {**before, tab: [headings, ["SEO", value, "Herald", "1"]]}


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("field, names", [
    ("company", ["Company Name", "Company", "Company/Brand Name"]),
    ("date", ["date", "Date"]),
    ("cog_poc", ["Cog POC", "Cog POC Name"]),
    ("poc_name", ["Name", "POC Name", "Company POC Name"]),
    ("phone", ["Phone", "Contact No.", "Company POC Phone Number"]),
    ("email", ["Email", "Email Id", "Company POC Email ID"]),
    ("retainer", ["Retainer cost", "Retainer Cost"]),
    ("revenue", ["Revenue Estimations", REVENUE, "Revenue Estimation"]),
    ("deadline", ["Due", "Due Date", "deadline", "Deadline"]),
    ("remarks", ["Last Update", "Notes / Remarks", "Remarks /Updates"]),
    ("status", ["Lead", "Status"]),
    ("stage", ["Lead Status", "Stage"]),
])
class TestWhenTheSheetHasSeveralNames:
    def save(self, use_sheet, load, api, tab, names, edits, cells=None):
        headings = ["Requirement", *names, "Publication"]
        self.cells = cells or [f"old {number}" for number in range(len(names))]
        self.before = {"Active Leads": [["Requirement"]], SEPTEMBER: [["Requirement"]],
                       tab: [headings, ["SEO", *self.cells, "Herald"]]}
        sheets = use_sheet(self.before)
        [lead] = load()
        self.window_showed = lead[next(name for name in WINDOW_NAMES if name in names)]
        response = api.put(
            f"/api/sheets/lead/{lead['_row_num']}",
            params={"sheet_range": lead["_sheet_tab"]},
            json={**edit_window(lead, **edits), **({} if edits else {"Publication": "Times"})},
        )
        assert response.status_code == 200
        return sheets.tabs, headings

    def test_another_edit_leaves_their_different_values_alone(self, use_sheet, load, api, tab, field, names):
        saved, headings = self.save(use_sheet, load, api, tab, names, {})

        assert saved == {**self.before, tab: [headings, ["SEO", *self.cells, "Times"]]}

    @pytest.mark.parametrize("value", ["new", ""])
    def test_a_change_never_replaces_a_different_value(self, use_sheet, load, api, tab, field, names, value):
        saved, headings = self.save(use_sheet, load, api, tab, names, {field: value})

        # Only the value the window showed may change. The other columns keep theirs.
        cells = saved[tab][1][1:-1]
        assert saved == {**self.before, tab: [headings, ["SEO", *cells, "Herald"]]}
        changed = [number for number in range(len(names)) if cells[number] != self.cells[number]]
        assert (len(changed), cells[changed[0]]) == (1, value)
        assert self.cells[changed[0]] == self.window_showed

    @pytest.mark.parametrize("value", ["new", ""])
    @pytest.mark.parametrize("rest", ["same", "blank"])
    def test_a_change_goes_to_all_of_them_if_the_others_are_the_same_or_blank(
        self, use_sheet, load, api, tab, field, names, rest, value
    ):
        others = ["old 0" if rest == "same" else ""] * (len(names) - 1)
        saved, headings = self.save(use_sheet, load, api, tab, names, {field: value}, ["old 0", *others])

        # Blank columns stay blank when the value is cleared.
        assert saved == {**self.before, tab: [headings, ["SEO", *[value] * len(names), "Herald"]]}


@pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
@pytest.mark.parametrize("heading", ["Phone", "Contact No."])
@pytest.mark.parametrize("changed", ["Phone", "Contact No."])
@pytest.mark.parametrize("value", ["222", ""])
def test_an_old_copy_never_replaces_the_name_the_user_changed(
    use_sheet, load, save, tab, heading, changed, value
):
    headings = ["Company", "Requirement", heading]
    tabs = {"Active Leads": [["Company"]], SEPTEMBER: [["Company"]], tab: [headings, ["Acme", "SEO", "111"]]}
    sheets = use_sheet(tabs)
    [lead] = load()
    assert (lead["Phone"], lead["Contact No."]) == ("111", "111")

    save(lead, **{changed: value})

    assert sheets.tabs == {**tabs, tab: [headings, ["Acme", "SEO", value]]}
    assert (load()[0]["Phone"], load()[0]["Contact No."]) == (value, value)


def test_a_copy_in_a_blank_column_is_not_a_change(use_sheet, load, api):
    tabs = {"Active Leads": [["Company", "Deadline", "Due Date", "Phone"], ["Acme", "01-11-2026", "", "98"]]}
    sheets = use_sheet(tabs)
    [lead] = load()
    sheets.write_error = AssertionError("Nothing should be written")

    body = edit_window(lead, deadline="2026-11-01")
    response = api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body)

    assert response.status_code == 200
    assert sheets.tabs == tabs


def test_a_cleared_value_stays_cleared_after_reloading(use_sheet, load, api):
    headings = ["Company", "Requirement", "Phone", "Email Id", "Due Date", "Retainer cost", "Last Update"]
    row = ["Acme", "SEO", "98", "a@acme.in", "01-11-2026", "500", "Call back"]
    sheets = use_sheet({"Active Leads": [headings, row]})
    [lead] = load()

    body = edit_window(lead, phone="", email="", deadline="", retainer="", remarks="")
    api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body)

    [reloaded] = load()
    form_names = ["Contact No.", "Phone", "Email Id", "Email", "Deadline", "Due Date", "Retainer Cost",
                  "Remarks /Updates", "Last Update"]
    assert [reloaded.get(name, "") for name in form_names] == [""] * len(form_names)
    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "SEO", "", "", "", "", ""]]}


@pytest.mark.parametrize("changes, cells", [
    ({"Contact No.": "", "Phone": "222"}, ["222", ""]),
    ({"Contact No.": "222", "Phone": "222"}, ["222", "222"]),
    ({"Contact No.": "", "Phone": ""}, ["", ""]),
])
@pytest.mark.parametrize("old", [["111", "111"], ["111", "999"]])
def test_if_two_names_change_each_change_is_used(use_sheet, load, api, changes, cells, old):
    headings = ["Company", "Requirement", "Phone", "Contact No."]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "SEO", *old]]})

    body = {**changes, "_row_version": load()[0]["_row_version"]}
    api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body)

    assert sheets.tabs == {"Active Leads": [headings, ["Acme", "SEO", *cells]]}


ADDED = {
    "Company/Brand Name": "Acme",
    "date": "01-11-2026",
    "Cog POC Name": "Asha",
    "Source": "Website",
    "Company POC Name": "Ravi",
    "Company POC Phone Number": "98",
    "Company POC Email ID": "a@acme.in",
    "Stage": "Contacted",
    "Lead": "Hot",
    "Retainer cost": "500",
    "Revenue Estimations": "900",
    "Deadline": "02-12-2026",
}


@pytest.mark.parametrize("headings", [
    ["Company", "Date", "Cog POC", "Lead Source", "POC Name", "Contact No.", "Email Id", "Lead Status", "Status",
     "Retainer Cost", REVENUE, "Due Date"],
    ["Company Name", "date", "Cog POC Name", "Source", "Name", "Phone", "Email", "Stage", "Lead",
     "Retainer cost", "Revenue Estimation", "Due"],
    ["Company/Brand Name", "Date", "Cog POC", "Source", "Company POC Name", "Company POC Phone Number",
     "Company POC Email ID", "Lead Status", "Lead", "Retainer Cost", "Revenue Estimations", "deadline"],
])
def test_a_new_lead_fills_whichever_names_the_sheet_uses(use_sheet, api, headings):
    sheets = use_sheet({"Active Leads": [headings]})

    assert api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json=ADDED).status_code == 200

    assert sheets.tabs == {"Active Leads": [headings, list(ADDED.values())]}


def test_a_new_leads_date_only_goes_to_a_column_without_a_heading_if_there_is_no_date_column(use_sheet, api):
    lead = {"Date": "01-11-2026", "Company": "Acme"}
    sheets = use_sheet({"Dated": [["Date", "Company", "", "Notes"]], "Undated": [["", "Client", "Company", "", "Notes"]]})

    api.post("/api/sheets/lead", params={"sheet_range": "Dated"}, json=lead)
    api.post("/api/sheets/lead", params={"sheet_range": "Undated"}, json=lead)

    assert sheets.row("Dated", 2) == ["01-11-2026", "Acme"]
    assert sheets.row("Undated", 2) == ["01-11-2026", "", "Acme"]


@pytest.mark.parametrize("tab, other", [("Active Leads", "PR Leads"), ("PR Leads", "Active Leads")])
def test_a_new_pr_lead_is_still_copied_to_the_other_tab(use_sheet, api, tab, other):
    sheets = use_sheet({
        tab: [["Date", "Company", "Requirement", "Phone"]],
        other: [["", "Company", "Contact No.", "Requirement"]],
    })

    api.post("/api/sheets/lead", params={"sheet_range": tab}, json={
        "Date": "01-11-2026", "Company": "Acme", "Requirement": "PR, SEO", "Phone": "98",
    })

    assert sheets.tabs == {
        tab: [["Date", "Company", "Requirement", "Phone"], ["01-11-2026", "Acme", "PR, SEO", "98"]],
        other: [["", "Company", "Contact No.", "Requirement"], ["01-11-2026", "Acme", "98", "PR"]],
    }


GROUPS = [
    ["Company", "Company/Brand Name", "Company Name"],
    ["Cog POC", "Cog POC Name"],
    ["POC email", "Cog POC Email"],
    ["Lead Source", "Source"],
    ["POC Name", "Name", "Company POC Name"],
    ["Contact No.", "Phone", "Company POC Phone Number"],
    ["Email Id", "Email", "Company POC Email ID"],
    [REVENUE, "Revenue Estimations", "Revenue Estimation"],
    ["Retainer Cost", "Retainer cost"],
    ["Remarks /Updates", "Last Update", "Notes / Remarks"],
    ["Deadline", "deadline", "Due Date", "Due"],
    ["Date", "date"],
    ["Follow up date", "Follow Up Date (Latest )", "Follow Up Date", "follow up date", "Follow-up Date"],
]


class TestNamesChosenFromAnotherTabsHeadings:
    """Screens choose a name from both tabs' headings, so a lead can be shown and saved under any name."""

    @pytest.mark.parametrize("tab", ["Active Leads", SEPTEMBER])
    @pytest.mark.parametrize("column, name", [(c, n) for group in GROUPS for c in group for n in group])
    @pytest.mark.parametrize("value", ["new", ""])
    def test_every_name_shows_the_value_it_saves_over(self, use_sheet, load, api, tab, column, name, value):
        headings = ["Requirement", column, "Publication"]
        tabs = {"Active Leads": [["Requirement"]], SEPTEMBER: [["Requirement"]], tab: [headings, ["SEO", "old", "Herald"]]}
        sheets = use_sheet(tabs)
        [lead] = load()
        assert lead[name] == "old"

        response = api.put(
            f"/api/sheets/lead/{lead['_row_num']}",
            params={"sheet_range": lead["_sheet_tab"]},
            json={name: value, "_row_version": lead["_row_version"]},
        )

        assert response.status_code == 200
        assert sheets.tabs == {**tabs, tab: [headings, ["SEO", value, "Herald"]]}

    def test_a_tender_note_is_shown_before_it_can_be_replaced(self, use_sheet, load, api):
        note = "EMD paid, ref 4471"
        tabs = {
            "Active Leads": [["Date", "Company", "Source", "Notes / Remarks"], ["01-07-2026", "Beta", "Tender", "b"]],
            SEPTEMBER: [["Date", "Company", "Lead Source", "Remarks /Updates"], ["01-09-2026", "Acme", "Tender", note]],
        }
        sheets = use_sheet(tabs)
        acme = next(lead for lead in load() if lead["Company"] == "Acme")
        assert acme["Notes / Remarks"] == note

        longer = f"{note}. Corrigendum issued"
        api.put(
            f"/api/sheets/lead/{acme['_row_num']}",
            params={"sheet_range": SEPTEMBER},
            json={"Notes / Remarks": longer, "_row_version": acme["_row_version"]},
        )

        assert sheets.tabs == {**tabs, SEPTEMBER: [tabs[SEPTEMBER][0], ["01-09-2026", "Acme", "Tender", longer]]}
        assert next(lead for lead in load() if lead["Company"] == "Acme")["Notes / Remarks"] == longer


@pytest.mark.parametrize("edited, cells", [
    ("Company/Brand Name", ["Acme Ltd", "new", "111", "222"]),
    ("Company", ["new", "RoadRunner", "111", "222"]),
    ("Company Name", ["new", "RoadRunner", "111", "222"]),
    ("Company POC Phone Number", ["Acme Ltd", "RoadRunner", "111", "new"]),
    ("Contact No.", ["Acme Ltd", "RoadRunner", "new", "222"]),
])
def test_only_the_column_that_was_shown_and_edited_changes(use_sheet, load, api, edited, cells):
    headings = ["Company", "Company/Brand Name", "Phone", "Company POC Phone Number"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme Ltd", "RoadRunner", "111", "222"]]})
    [lead] = load()

    body = {edited: "new", "_row_version": lead["_row_version"]}
    assert api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body).status_code == 200

    assert sheets.tabs == {"Active Leads": [headings, cells]}
    assert load()[0][edited] == "new"


@pytest.mark.parametrize("edited", ["Status", "Lead"])
def test_a_calculated_september_value_is_saved_where_it_came_from(use_sheet, load, api, edited):
    # September shows its status from Lead. Won as a stage makes the status Won, which isn't in either column.
    headings = ["Company", "Lead", "Status", "Lead Status"]
    tabs = {"Active Leads": [["Company"]], SEPTEMBER: [headings, ["Acme", "Warm", "Trial", "Won"]]}
    sheets = use_sheet(tabs)
    [lead] = load()
    assert (lead["Status"], lead["Lead"]) == ("Won", "Won")

    body = {edited: "Hot", "_row_version": lead["_row_version"]}
    api.put("/api/sheets/lead/10002", params={"sheet_range": SEPTEMBER}, json=body)

    assert sheets.tabs == {**tabs, SEPTEMBER: [headings, ["Acme", "Hot", "Trial", "Won"]]}


def test_a_copy_of_a_value_that_was_shown_is_not_an_edit(use_sheet, load, save):
    """A page opened before the update can still send a whole lead with one shown value copied to other names."""
    headings = ["Company", "Company/Brand Name", "Email"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme Ltd", "RoadRunner", "a@acme.in"]]})

    save(load()[0], Company="RoadRunner", Email="new@acme.in", **{"Email Id": "new@acme.in"})

    assert sheets.tabs == {"Active Leads": [headings, ["Acme Ltd", "RoadRunner", "new@acme.in"]]}


def test_changing_the_email_in_quick_edit_keeps_a_different_company_and_phone(use_sheet, load, api):
    headings = ["Date", "Company", "Company/Brand Name", "Phone", "Company POC Phone Number", "Email"]
    sheets = use_sheet({"Active Leads": [headings, ["01-07-2026", "Acme Ltd", "RoadRunner", "111", "222", "a@x"]]})
    [lead] = load()
    assert [lead[name] for name in headings] == ["01-07-2026", "Acme Ltd", "RoadRunner", "111", "222", "a@x"]

    # What Quick Edit sends. It shows Company POC Email ID, and the lead's other email names match it.
    email = dict.fromkeys(["Company POC Email ID", "Email", "Email Id"], "new@x")
    body = {**email, "_row_version": lead["_row_version"]}
    assert api.put("/api/sheets/lead/2", params={"sheet_range": "Active Leads"}, json=body).status_code == 200

    assert sheets.tabs == {"Active Leads": [headings, ["01-07-2026", "Acme Ltd", "RoadRunner", "111", "222", "new@x"]]}


@pytest.mark.parametrize("link", ["Linkedin Ad Link", "Lead Source Link"])
def test_the_two_link_columns_are_separate(use_sheet, load, save, link):
    headings = ["Company", "Linkedin Ad Link", "Lead Source Link"]
    sheets = use_sheet({"Active Leads": [headings, ["Acme", "same link", "same link"]]})

    save(load()[0], **{link: "new link"})

    cells = ["Acme", *["new link" if name == link else "same link" for name in headings[1:]]]
    assert sheets.tabs == {"Active Leads": [headings, cells]}
