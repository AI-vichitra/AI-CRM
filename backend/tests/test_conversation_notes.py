"""Conversation notes are found by company name, so they must follow a lead whose company is renamed."""
import logging

import pytest

from app.services import config_service, conversation_service
from tests.fake_sheets import http_error

HEADINGS = ["Company", "Phone", "Status"]
ACME = ["Acme", "111", "Warm"]
GLOBEX = ["Globex", "222", "Hot"]


@pytest.fixture
def notes(api):
    def write(company, message="Called", lead_id=None):
        response = api.post(
            "/api/conversations/",
            json={"lead_id": lead_id or company, "lead_key": company, "date": "2026-11-01",
                  "conversation_type": "Call", "message": message},
        )
        assert response.status_code == 200, response.text

    def read(company):
        return [n["message"] for n in api.get("/api/conversations/", params={"lead_key": company}).json()]

    return write, read


@pytest.mark.parametrize("options", [{}, {"read_only": True}], ids=["saved in the sheet", "saved locally"])
def test_notes_follow_a_company_that_is_renamed(use_sheet, load, save, notes, options):
    use_sheet({"Active Leads": [HEADINGS, ACME, GLOBEX]}, **options)
    write, read = notes
    write("Acme", "new note")
    write("Acme", "old note", lead_id="lead_row_2")  # saved before notes were kept by company
    write("Globex", "other note")
    [acme, _] = load()

    assert save(acme, Company="Acme Ltd").status_code == 200

    assert (read("Acme Ltd"), read("Acme"), read("Globex")) == (
        ["old note", "new note"], ["old note", "new note"], ["other note"]
    )


def test_notes_follow_a_renamed_lead_in_the_local_database(api, load, notes):
    config_service.save_config({**config_service.DEFAULT_CONFIG, "sheet_url": "local_db", "headers": HEADINGS})
    api.post("/api/sheets/lead", json={"Company": "Acme", "Status": "Warm"})
    write, read = notes
    write("Acme")
    [acme] = load()

    assert api.put(f"/api/sheets/lead/{acme['_row_num']}", json={**acme, "Company": "Acme Ltd"}).status_code == 200

    assert (read("Acme Ltd"), read("Acme")) == (["Called"], ["Called"])


def test_the_old_name_keeps_its_notes_for_another_lead_that_still_uses_it(use_sheet, load, save, notes):
    use_sheet({"Active Leads": [HEADINGS, ACME, ["Acme", "333", "Cold"]]})
    write, read = notes
    write("Acme")
    [first, _] = load()

    assert save(first, Company="Acme Ltd").status_code == 200

    assert (read("Acme"), read("Acme Ltd")) == (["Called"], ["Called"])


def test_renaming_back_and_forth_does_not_repeat_notes(use_sheet, load, save, notes):
    use_sheet({"Active Leads": [HEADINGS, ACME]})
    write, read = notes
    write("Acme")
    [acme] = load()

    assert save(acme, Company="Acme Ltd").status_code == 200
    [renamed] = load()
    assert save(renamed, Company="Acme").status_code == 200

    assert (read("Acme"), read("Acme Ltd")) == (["Called"], ["Called"])


def test_notes_of_a_lead_without_a_company_show_after_it_gets_one(use_sheet, load, save, notes):
    use_sheet({"Active Leads": [HEADINGS, ["", "111", "Warm"]]})
    write, read = notes
    write("Active Leads:2", "first call")
    [lead] = load()

    assert save(lead, Company="Acme").status_code == 200

    assert (read("Acme"), read("Active Leads:2")) == (["first call"], [])


def test_a_save_still_moves_notes_when_the_sheet_cannot_be_read_afterwards(use_sheet, load, save, notes):
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME]})
    write, read = notes
    write("Acme")
    [acme] = load()
    sheets.after_write = lambda: setattr(sheets, "read_error", http_error(503, "The service is currently unavailable."))

    response = save(acme, Company="Acme Ltd")

    assert (response.status_code, response.json()["row_version"]) == (200, None)
    assert (read("Acme Ltd"), read("Acme")) == (["Called"], ["Called"])


def test_a_save_is_not_reported_as_failed_when_the_notes_cannot_be_moved(
    use_sheet, load, save, notes, monkeypatch, caplog
):
    sheets = use_sheet({"Active Leads": [HEADINGS, ACME]})
    notes[0]("Acme")
    [acme] = load()

    def broken():
        raise RuntimeError("database is locked for Acme Ltd")

    monkeypatch.setattr(conversation_service, "get_connection", broken)
    with caplog.at_level(logging.ERROR):
        response = save(acme, Company="Acme Ltd")

    assert response.status_code == 200
    assert sheets.tabs["Active Leads"][1][0] == "Acme Ltd"
    assert "Acme" not in caplog.text
