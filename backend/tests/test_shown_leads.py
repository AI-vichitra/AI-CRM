"""How sheet rows are shown as leads. Loading and saving must both use these values."""
import pytest

SEPTEMBER = "Active Leads from Sept "


def test_a_lead_shows_its_cells_and_the_other_names_for_them(use_sheet, load):
    use_sheet({
        "Active Leads": [
            [" Date ", "Company", "Lead", "Lead Status", "Contact No.", "Email Id", "POC Name", "Lead Source",
             "Due Date", "Retainer Cost", "Revenue Estimation", "Notes", "Notes", "", "Lead ID"],
            ["46216", " Acme ", "Hot", "Contacted", "98", "a@acme.in", "Ravi", "LinkedIn",
             "46217", "500", "900", "first", "second", "loose", "L1"],
        ],
    })

    [row] = load("Active Leads")

    assert {name: value for name, value in row.items() if not name.startswith("_")} == {
        "Date": "13-07-26",
        "date": "13-07-26",
        "Company": "Acme",
        "Company/Brand Name": "Acme",
        "Company Name": "Acme",
        "Company POC Phone Number": "98",
        "Company POC Email ID": "a@acme.in",
        "Company POC Name": "Ravi",
        "Due": "14-07-26",
        "Lead": "Hot",
        "Status": "Hot",
        "Lead Status": "Contacted",
        "Stage": "Contacted",
        "Contact No.": "98",
        "Phone": "98",
        "Email Id": "a@acme.in",
        "Email": "a@acme.in",
        "POC Name": "Ravi",
        "Name": "Ravi",
        "Lead Source": "LinkedIn",
        "Source": "LinkedIn",
        "Due Date": "14-07-26",
        "Deadline": "14-07-26",
        "deadline": "14-07-26",
        "Follow up date": "",
        "Retainer Cost": "500",
        "Retainer cost": "500",
        "Revenue Estimation": "900",
        "Revenue Estimations": "900",
        "Revenue Estimation (In INR) (Oct 26 - Mar 27)": "900",
        "Notes": "first",
        "Notes (1)": "second",
        "Unnamed": "loose",
        "Lead ID": "L1",
    }
    assert (row["_row_num"], row["_sheet_tab"], row["_is_hidden"]) == (2, "Active Leads", False)


@pytest.mark.parametrize("headings, cells, date", [
    (["", "Company"], ["01-11-2026", "Acme"], "01-11-2026"),
    (["", "Client", "Company"], ["01-11-2026", "", "Acme"], "01-11-2026"),
    (["Date", "Company", "Date"], ["", "Acme", "02-11-2026"], "02-11-2026"),
    (["Date", "Company", "Date"], ["01-11-2026", "Acme", "02-11-2026"], "01-11-2026"),
])
def test_where_a_leads_date_comes_from(use_sheet, load, headings, cells, date):
    use_sheet({"Active Leads": [headings, cells]})

    [row] = load("Active Leads")

    assert (row["Company"], row["Date"]) == ("Acme", date)


def test_when_two_columns_mean_the_same_thing(use_sheet, load):
    use_sheet({
        "Active Leads": [
            ["Company", "Status", "Lead", "Stage", "Lead Status", "Phone", "Contact No."],
            ["Acme", "Hot", "Warm", "Won", "Contacted", "111", "222"],
        ],
    })

    [row] = load("Active Leads")

    assert (row["Status"], row["Lead"], row["Stage"], row["Lead Status"]) == ("Hot", "Warm", "Won", "Contacted")
    assert (row["Phone"], row["Contact No."]) == ("111", "222")


def test_pr_leads_shows_its_stored_requirement_and_blank_when_blank(use_sheet, load):
    use_sheet({"PR Leads": [
        ["Company", "Requirement", "Status"],
        ["Herald", "Media plan", ""], ["Globex", "", ""], ["Initech", "PR", ""], ["Hooli", "", "Warm"],
    ]})

    assert [(r["Company"], r["Requirement"]) for r in load("PR Leads")] == [
        ("Herald", "Media plan"), ("Initech", "PR"), ("Hooli", ""),
    ]


def test_september_leads_come_first_with_their_own_row_numbers(use_sheet, load, api):
    use_sheet({
        "Active Leads": [["Date", "Company", "Intro Call"], ["01-11-2026", "Acme", "Done"]],
        SEPTEMBER: [
            [" S. No.", "Date", "Company", "Requirement", "Lead", "Lead Status", "Cog POC", "Lead Source", "POC Name",
             "Contact No.", "Email Id", "Remarks /Updates", "Retainer Cost", "Revenue Estimations",
             "Follow Up Date (Latest )"],
            ["7", "46216", "Globex", "SEO", "Warm", "", "Asha", "Referral", "Meera",
             "99", "m@globex.in", "Will call", "500", "900", "46218"],
            ["8"],
            [],
            ["", "", "Initech", "", "Discovery", "Lost"],
        ],
    })

    globex, initech, acme = load("Active Leads")

    assert {name: value for name, value in globex.items() if name != "_row_version"} == {
        "S. No.": "7",
        "Date": "13-07-26",
        "date": "13-07-26",
        "Company": "Globex",
        "Company/Brand Name": "Globex",
        "Company Name": "Globex",
        "Cog POC Name": "Asha",
        "Company POC Name": "Meera",
        "Company POC Phone Number": "99",
        "Company POC Email ID": "m@globex.in",
        "Notes / Remarks": "Will call",
        "Revenue Estimation": "900",
        "Intro Call": "",
        "Requirement": "SEO",
        "Lead": "Warm",
        "Status": "Warm",
        "Lead Status": "In Conversation",
        "Stage": "In Conversation",
        "Cog POC": "Asha",
        "Lead Source": "Referral",
        "Source": "Referral",
        "POC Name": "Meera",
        "Name": "Meera",
        "Contact No.": "99",
        "Phone": "99",
        "Email Id": "m@globex.in",
        "Email": "m@globex.in",
        "Remarks /Updates": "Will call",
        "Last Update": "Will call",
        "Retainer Cost": "500",
        "Retainer cost": "500",
        "Revenue Estimations": "900",
        "Revenue Estimation (In INR) (Oct 26 - Mar 27)": "900",
        "Follow Up Date (Latest )": "15-07-26",
        "Follow Up Date": "15-07-26",
        "Follow up date": "15-07-26",
        "follow up date": "15-07-26",
        "Follow-up Date": "15-07-26",
        "_row_num": 10002,
        "_sheet_tab": SEPTEMBER,
        "_is_hidden": False,
    }
    # A lost lead's Discovery status becomes Cold. The number column counts the blank rows.
    assert (initech["_row_num"], initech["S. No."], initech["Status"], initech["Stage"]) == (10005, "4", "Cold", "Lost")
    assert (acme["_row_num"], acme["_sheet_tab"], acme["Follow Up Date (Latest )"]) == (2, "Active Leads", "")
    headings = api.get("/api/sheets/data", params={"sheet_range": "Active Leads"}).json()["headers"]
    assert headings == [
        "Date", "Company", "Intro Call", "S. No.", "Requirement", "Lead", "Lead Status", "Cog POC", "Lead Source",
        "POC Name", "Contact No.", "Email Id", "Remarks /Updates", "Retainer Cost", "Revenue Estimations",
        "Follow Up Date (Latest )",
    ]


@pytest.mark.parametrize("lead, lead_status, remarks, status, stage", [
    ("Won", "Contacted", "", "Won", "Won"),
    ("Warm", "Closed Won", "", "Won", "Won"),
    ("Warm", "Proposal Shared", "", "Warm", "Proposal sent"),
    ("Warm", "Contacted", "Meeting scheduled for Monday", "Warm", "Meeting Scheduled"),
    ("", "", "Working on proposal", "", "Proposal to be Sent"),
    ("Discovery", "Dropped", "", "Discovery", "Lost"),
    ("", "Pitch", "", "", "Pitch"),
])
def test_status_and_stage_of_a_september_lead(use_sheet, load, lead, lead_status, remarks, status, stage):
    use_sheet({
        "Active Leads": [["Date", "Company"]],
        SEPTEMBER: [["Company", "Lead", "Lead Status", "Remarks /Updates"], ["Acme", lead, lead_status, remarks]],
    })

    [row] = load("Active Leads")

    assert (row["Status"], row["Lead"], row["Stage"], row["Lead Status"]) == (status, status, stage, stage)
