from app.services import config_service, leads_service


def test_a_new_install_has_no_leads_so_the_setup_screen_shows(api):
    body = api.get("/api/sheets/data").json()

    assert (body["rows"], body["configured"]) == ([], False)


def test_choosing_mock_data_shows_the_sample_leads(api):
    config_service.update_config({"sheet_url": "mock"})

    body = api.get("/api/sheets/data").json()

    assert len(body["rows"]) == 4
    assert body["rows"][0]["Campaign"] == "ROQ\nSearch/brand"


HEADINGS = ["Date", "Company", "Requirement", "Source", "Status"]
LOCAL_LEADS = [
    {"Date": "01-11-2026", "Company": "Acme", "Requirement": "PR campaign", "Source": "Web", "Status": "Hot"},
    {"Date": "02-11-2026", "Company": "Globex", "Requirement": "Website", "Source": "pr", "Status": "Warm"},
    {"Date": "03-11-2026", "Company": "Initech", "Requirement": "Sprint planning", "Source": "Web", "Status": "Cold"},
]


def add_local_leads(api):
    config_service.save_config({**config_service.DEFAULT_CONFIG, "sheet_url": "local_db", "headers": HEADINGS})
    for lead in LOCAL_LEADS:
        assert api.post("/api/sheets/lead", json=lead).status_code == 200


def companies(api, tab):
    return [lead["Company"] for lead in api.get("/api/sheets/data", params={"sheet_range": tab}).json()["rows"]]


def test_local_leads_follow_the_tab_asked_for(api):
    add_local_leads(api)

    assert companies(api, "Active Leads") == ["Acme", "Globex", "Initech"]
    assert companies(api, "PR Leads") == ["Acme", "Globex"]
    assert companies(api, "Internal Leads") == []
    assert companies(api, "Sheet1") == ["Acme", "Globex", "Initech"]


def test_local_leads_shown_for_a_failed_sheet_follow_the_tab_too(api, use_sheet):
    sheets = use_sheet({"Active Leads": [HEADINGS]})
    for lead in LOCAL_LEADS:
        leads_service.add_lead(lead)
    sheets.read_error = RuntimeError("Sheets is down")

    body = api.get("/api/sheets/data", params={"sheet_range": "PR Leads", "bypass_cache": True}).json()

    assert [lead["Company"] for lead in body["rows"]] == ["Acme", "Globex"]
    assert body["error"]


def test_the_digest_counts_each_local_lead_once(api):
    add_local_leads(api)

    preview = api.get("/api/dashboard/preview-daily-leads-digest").json()

    assert preview["displayed_leads_count"] == 3


def test_a_saved_sheet_that_fails_to_load_is_still_configured(api, use_sheet):
    sheets = use_sheet({"Active Leads": [HEADINGS]})
    sheets.read_error = RuntimeError("Sheets is down")

    data = api.get("/api/sheets/data", params={"bypass_cache": True}).json()
    summary = api.get("/api/dashboard/summary", params={"bypass_cache": True}).json()

    assert (data["configured"], data["rows"]) == (True, [])
    assert data["error"]
    assert summary["configured"] is True
