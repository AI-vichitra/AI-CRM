"""Saving to a sheet laid out like the team's real one. Leads are made up; only the headings are real.

The real sheet repeats some headings ("Date" twice), keeps both names of a field as separate columns
(Stage and Lead Status, Source and Lead Source) and names the September tab's first column "le".
"""
import copy
import json
import os

from tests.fake_sheets import http_error

SEPTEMBER = "Active Leads from Sept "
ACTIVE_HEADINGS = [
    "Date", "Company", "Requirement", "Status", "Stage", "Source", "Deadline", "Revenue Estimations", "Retainer cost",
    "Type of Project", "Lead Type", "Last Update", "Follow up date", "Cog POC", "POC email", "Name", "Email", "Phone",
    "Message from Prospect", "Intro Call", "Follow-up", "Follow-up 2", "Linkedin Ad Link", "Lead ID", "Date", "POC Name",
    "Lead Source", "Retainer Cost", "Lead Status", "Lead", "Revenue Estimation (In INR) (Oct 26 - Mar 27)",
    "Remarks /Updates", "Revenue Estimation",
]
SEPTEMBER_HEADINGS = [
    "le", "Date", "Lead Source", "Company", "POC Name", "Contact No.", "Email Id", "Requirement", "Type of Project",
    "Revenue Estimation (In INR) (Oct 26 - Mar 27)", "Retainer Cost", "Lead", "Lead Status", "Cog POC",
    "Follow Up Date (Latest )", "Remarks /Updates",
]


def active_row(**cells):
    return [cells.get(heading, "") for heading in ACTIVE_HEADINGS[:24]] + [
        cells.get(f"{heading} (2)" if heading == "Date" else heading, "") for heading in ACTIVE_HEADINGS[24:]
    ]


ACME = active_row(Date="01-11-2026", Company="Acme", Requirement="SEO", Status="Warm", Stage="Contacted", Source="LinkedIn",
                  **{"Lead Source": "LinkedIn", "Lead Status": "Contacted", "Lead": "Warm", "Cog POC": "Asha", "Phone": "111"})
GLOBEX = active_row(Date="02-11-2026", Company="Globex", Requirement="Website", Status="Hot", Stage="Lead", Source="Referral",
                    **{"Lead Source": "Referral", "Lead Status": "Lead", "Lead": "Hot"})


def sheet_tabs():
    september_lead = ["1", "05-09-2026", "LinkedIn", "Initech", "Meera", "900", "m@example.test", "SEO", "Retainer", "", "700",
                      "Warm", "Contacted", "Asha", "", "Old note"]
    return {
        "Active Leads": [list(ACTIVE_HEADINGS), list(ACME), list(GLOBEX)],
        SEPTEMBER: [list(SEPTEMBER_HEADINGS), september_lead],
        "PR Leads": [["Date", "Company", "Requirement", "Status", "Stage"]],
        "Internal Leads": [["Date", "Company", "Requirement", "Status", "Stage"]],
    }


def filled(row, headings):
    return {(index, headings[index]): value for index, value in enumerate(row) if value != ""}


def test_adding_a_lead_writes_one_row_with_both_names_of_each_field(use_sheet, api):
    sheets = use_sheet(sheet_tabs())
    before = copy.deepcopy(sheets.tabs)

    response = api.post("/api/sheets/lead", params={"sheet_range": "Active Leads"}, json={
        "Date": "02-12-2026", "Company": "Newco", "Requirement": "BRANDING", "Source": "LinkedIn", "Name": "Ravi",
        "Cog POC": "Asha", "Retainer cost": "1000", "Retainer Cost": "1000", "Type of Project": "Retainer",
    })

    assert response.status_code == 200, response.text
    rows = sheets.tabs["Active Leads"]
    assert rows[:3] == before["Active Leads"] and len(rows) == 4
    assert {k: v for k, v in sheets.tabs.items() if k != "Active Leads"} == {k: v for k, v in before.items() if k != "Active Leads"}
    assert filled(rows[3], ACTIVE_HEADINGS) == {
        (0, "Date"): "02-12-2026", (1, "Company"): "Newco", (2, "Requirement"): "BRANDING", (5, "Source"): "LinkedIn",
        (8, "Retainer cost"): "1000", (9, "Type of Project"): "Retainer", (13, "Cog POC"): "Asha", (15, "Name"): "Ravi",
        (25, "POC Name"): "Ravi", (26, "Lead Source"): "LinkedIn", (27, "Retainer Cost"): "1000",
    }


def test_a_new_lead_from_the_crm_goes_to_the_september_tab_under_its_own_headings(use_sheet, api):
    # The user's decision (2 Dec 2026): new leads made in the CRM go to "Active Leads from Sept ".
    # The form sends the Active Leads names; the tab has its own ("Lead Source", "Contact No.", "Email Id", ...).
    sheets = use_sheet(sheet_tabs())
    before = copy.deepcopy(sheets.tabs)

    response = api.post("/api/sheets/lead", params={"sheet_range": "Active Leads from Sept"}, json={
        "Date": "02-12-2026", "Company": "Newco", "Name": "Ravi", "POC Name": "Ravi", "Email": "r@example.test",
        "Phone": "901", "Cog POC": "Asha", "Source": "Website", "Requirement": "BRANDING", "Retainer cost": "1000",
        "Retainer Cost": "1000", "Type of Project": "Retainer", "Follow up date": "05-12-2026",
    })

    assert response.status_code == 200, response.text
    rows = sheets.tabs[SEPTEMBER]
    assert rows[:2] == before[SEPTEMBER][:2] and len(rows) == 3
    assert rows[0] == SEPTEMBER_HEADINGS  # no new columns
    assert {k: v for k, v in sheets.tabs.items() if k != SEPTEMBER} == {k: v for k, v in before.items() if k != SEPTEMBER}
    assert filled(rows[2], SEPTEMBER_HEADINGS) == {
        (1, "Date"): "02-12-2026", (2, "Lead Source"): "Website", (3, "Company"): "Newco", (4, "POC Name"): "Ravi",
        (5, "Contact No."): "901", (6, "Email Id"): "r@example.test", (7, "Requirement"): "BRANDING",
        (8, "Type of Project"): "Retainer", (10, "Retainer Cost"): "1000", (13, "Cog POC"): "Asha",
        (14, "Follow Up Date (Latest )"): "05-12-2026",
    }


def test_changing_stage_and_status_writes_only_their_cells(use_sheet, load, save):
    sheets = use_sheet(sheet_tabs())
    acme = next(lead for lead in load() if lead["Company"] == "Acme")
    expected = copy.deepcopy(sheets.tabs)

    assert save(acme, Stage="Negotiation", **{"Lead Status": "Negotiation"}).status_code == 200
    acme = next(lead for lead in load() if lead["Company"] == "Acme")
    assert save(acme, Status="Hot", Lead="Hot").status_code == 200

    row = expected["Active Leads"][1]
    for heading, value in (("Stage", "Negotiation"), ("Lead Status", "Negotiation"), ("Status", "Hot"), ("Lead", "Hot")):
        row[ACTIVE_HEADINGS.index(heading)] = value
    assert sheets.tabs == expected


def test_a_september_lead_loads_and_saves_with_the_real_headings(use_sheet, load, save):
    sheets = use_sheet(sheet_tabs())
    initech = next(lead for lead in load() if lead["Company"] == "Initech")
    assert (initech["Contact No."], initech["Requirement"], initech["_sheet_tab"]) == ("900", "SEO", SEPTEMBER)
    expected = copy.deepcopy(sheets.tabs)

    assert save(initech, **{"Contact No.": "901"}).status_code == 200

    expected[SEPTEMBER][1][SEPTEMBER_HEADINGS.index("Contact No.")] = "901"
    assert sheets.tabs == expected


def test_a_save_google_refuses_for_too_many_requests_is_an_error_and_not_kept_locally(use_sheet, load, save):
    # Google allows 60 reads a minute for the connected account. Only a real 403 means view-only access,
    # so a busy Google must not have the change saved on this computer instead.
    sheets = use_sheet(sheet_tabs())
    acme = next(lead for lead in load() if lead["Company"] == "Acme")
    before = copy.deepcopy(sheets.tabs)
    sheets.write_error = http_error(429, "Quota exceeded for quota metric 'Read requests'")

    response = save(acme, Status="Hot", Lead="Hot")

    assert response.status_code >= 400
    assert sheets.tabs == before
    overrides = os.path.join(os.environ["DATA_DIR"], "local_overrides.json")
    assert not os.path.exists(overrides) or json.load(open(overrides)).get("updated", {}) == {}
