from app.services import config_service


def test_a_new_install_has_no_leads_so_the_setup_screen_shows(api):
    body = api.get("/api/sheets/data").json()

    assert (body["rows"], body["configured"]) == ([], False)


def test_choosing_mock_data_shows_the_sample_leads(api):
    config_service.update_config({"sheet_url": "mock"})

    body = api.get("/api/sheets/data").json()

    assert len(body["rows"]) == 4
    assert body["rows"][0]["Campaign"] == "ROQ\nSearch/brand"
