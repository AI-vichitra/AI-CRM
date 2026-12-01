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
        "Company Name": form["company"],
        "Date": form["date"],
        "Cog POC": form["cog_poc"],
        "POC email": "",
        "Lead Source": form["source"],
        "Source": form["source"],
        "POC Name": form["poc_name"],
        "Contact No.": form["phone"],
        "Email Id": form["email"],
        "Type of Project": "",
        "Retainer Cost": form["retainer"],
        REVENUE: form["revenue"],
        "Revenue Estimation": form["revenue"],
        "Stage": form["stage"],
        **({"Lead Status": form["stage"]} if "stage" in edits else {}),
        "Status": form["status"],
        **({"Lead": form["status"]} if "status" in edits else {}),
        "Follow up date": form["follow_up"],
        "Deadline": form["deadline"],
        "Due Date": form["deadline"],
        "Remarks /Updates": form["remarks"],
        "Message from Prospect": "",
        "Intro Call": "",
        "Follow-up 1": "",
        "Follow-up 2": "",
        "Linkedin Ad Link": "",
    }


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
    def save(self, use_sheet, load, api, tab, names, edits):
        headings = ["Requirement", *names, "Publication"]
        self.cells = [f"old {number}" for number in range(len(names))]
        self.before = {"Active Leads": [["Requirement"]], SEPTEMBER: [["Requirement"]],
                       tab: [headings, ["SEO", *self.cells, "Herald"]]}
        sheets = use_sheet(self.before)
        [lead] = load()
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
    def test_a_change_goes_to_all_of_them(self, use_sheet, load, api, tab, field, names, value):
        saved, headings = self.save(use_sheet, load, api, tab, names, {field: value})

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


@pytest.mark.parametrize("value", ["111", ""], ids=["another column's value", "blank"])
def test_a_name_the_lead_is_not_shown_under_only_counts_for_a_new_value(use_sheet, load, save, value):
    tabs = {"Active Leads": [["Company", "Phone", "Contact No."], ["Acme", "111", "222"]]}
    sheets = use_sheet(tabs)
    [lead] = load()
    assert "Company POC Phone Number" not in lead

    assert save(lead, **{"Company POC Phone Number": value}).status_code == 200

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


def test_if_two_names_are_changed_differently_a_value_wins_over_a_blank(use_sheet, load, save):
    sheets = use_sheet({"Active Leads": [["Company", "Phone", "Contact No."], ["Acme", "111", "111"]]})

    save(load()[0], **{"Contact No.": "", "Phone": "222"})

    assert sheets.tabs == {"Active Leads": [["Company", "Phone", "Contact No."], ["Acme", "222", "222"]]}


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
