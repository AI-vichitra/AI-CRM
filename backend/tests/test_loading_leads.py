import copy

from app.services import sheets_service

HEADINGS = ["Date", "Company", "Status"]


def test_loaded_leads_keep_their_sheet_row_number_and_hidden_flag(use_sheet, load):
    use_sheet(
        {"Active Leads": [HEADINGS, ["01-11-2026", "Acme", "Hot"], ["OCTOBER LEADS"], ["02-11-2026", "Globex", "Warm"]]},
        hidden={"Active Leads": {4}},
    )

    rows = load("Active Leads")

    # The single-cell divider is skipped, but Globex must still point at sheet row 4.
    assert [(r["Company"], r["_row_num"], r["_is_hidden"]) for r in rows] == [("Acme", 2, False), ("Globex", 4, True)]


def test_reading_leads_never_changes_the_cached_ones(use_sheet, load, api):
    """The dashboard summary and the screens can use the same cached leads."""
    use_sheet({
        "Active Leads": [["Company", "Due Date", "POC email", "Stage"], ["Acme", "01-12-2026", "asha@x", "Won"]],
        "Active Leads from Sept ": [["Company", "Follow Up Date (Latest )"], ["Globex", "02-12-2026"]],
    })
    load()
    cached = copy.deepcopy(dict(sheets_service._cache))
    assert len(cached) == 1
    summary = api.get("/api/dashboard/summary").json()

    for _ in range(2):
        shown = api.get("/api/sheets/data", params={"sheet_range": "Active Leads"}).json()["rows"]
        assert next(lead for lead in shown if lead["Company"] == "Acme")["Cog POC Email"] == "asha@x"
        assert {key: sheets_service._cache[key] for key in cached} == cached
        assert api.get("/api/dashboard/summary").json() == summary
        # Building the emails adds to the leads it reads.
        assert api.get("/api/dashboard/preview-daily-leads-digest").status_code == 200
        assert not any("_origin_tab" in lead for data in sheets_service._cache.values() for lead in data["rows"])
