"""The settings file holds the sheet link and who gets emails, so saving or reading it must never lose them."""
import json
import os
import threading
from concurrent.futures import Future, wait
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.services import config_service
from tests.test_daily_schedule import LEADS, PROPOSALS, due_lead, start_server
from tests.clock import fixed_clock  # noqa: F401 (a pytest fixture, used by name below)

LINK = "https://docs.google.com/spreadsheets/d/KEEP/edit"
HALF_A_FILE = '{"sheet_url": "https://docs.google.com/spreadsheets/d/KEEP/edit", "email_test_mo'

settings_file = Path(settings.config_store_path)


def in_background(work, *args):
    """Run this on another thread. Check its result with a timeout, so a deadlock fails the test."""
    result = Future()

    def run():
        try:
            result.set_result(work(*args))
        except Exception as error:
            result.set_exception(error)

    threading.Thread(target=run, daemon=True).start()
    return result


class Pause:
    """Stops the first thread that gets here until the test lets it carry on."""

    def __init__(self):
        self.reached = threading.Event()
        self.carry_on = threading.Event()

    def here(self):
        if not self.reached.is_set():
            self.reached.set()
            assert self.carry_on.wait(timeout=5)


@pytest.fixture
def saved():
    config_service.save_config({"sheet_url": LINK, "email_test_mode": True, "visible_columns": []})


def write_half(content, file):
    text = json.dumps(content)
    file.write(text[:len(text) // 2])
    file.flush()
    return text[len(text) // 2:]


def test_reading_during_a_save_gets_complete_settings_and_loses_nothing(saved, monkeypatch):
    pause = Pause()

    def write_in_two_parts(content, file, **options):
        rest = write_half(content, file)
        pause.here()
        file.write(rest)

    monkeypatch.setattr("json.dump", write_in_two_parts)
    save = in_background(config_service.update_config, {"visible_columns": ["Company"]})
    assert pause.reached.wait(timeout=5)
    read = in_background(config_service.load_config)
    wait([read], timeout=1)  # It either reads the file during the save, or waits for the save to finish
    pause.carry_on.set()
    save.result(timeout=5)

    during = read.result(timeout=5)
    assert (during.get("sheet_url"), during.get("email_test_mode")) == (LINK, True)
    assert json.loads(settings_file.read_text()) == {
        "sheet_url": LINK, "email_test_mode": True, "visible_columns": ["Company"],
    }


def test_a_save_that_fails_partway_keeps_the_old_settings(saved, monkeypatch):
    def run_out_of_space(content, file, **options):
        write_half(content, file)
        raise OSError("No space left on device")

    with monkeypatch.context() as full_disk:
        full_disk.setattr("json.dump", run_out_of_space)
        with pytest.raises(OSError, match="No space left"):
            config_service.update_config({"email_test_mode": False})

    assert json.loads(settings_file.read_text()) == {"sheet_url": LINK, "email_test_mode": True, "visible_columns": []}
    # load_config fills in defaults for keys the file doesn't have, but the stored values win.
    loaded = config_service.load_config()
    assert {k: loaded[k] for k in ("sheet_url", "email_test_mode", "visible_columns")} == {
        "sheet_url": LINK, "email_test_mode": True, "visible_columns": [],
    }


def test_updates_at_the_same_time_are_all_saved(saved, monkeypatch):
    pause = Pause()
    real_load = json.load

    def load_then_pause(file):
        content = real_load(file)
        pause.here()
        return content

    monkeypatch.setattr("json.load", load_then_pause)
    first = in_background(config_service.update_config, {"visible_columns": ["Company"]})
    assert pause.reached.wait(timeout=5)
    second = in_background(config_service.update_config, {"email_test_mode": False})
    wait([second], timeout=1)  # It either saves now, or waits for the first update to finish
    pause.carry_on.set()
    first.result(timeout=5)
    second.result(timeout=5)

    assert json.loads(settings_file.read_text()) == {
        "sheet_url": LINK, "email_test_mode": False, "visible_columns": ["Company"],
    }


def test_a_file_that_cannot_be_read_is_an_error_and_is_never_replaced(api):
    settings_file.write_text(HALF_A_FILE)
    browser = TestClient(app, cookies=api.cookies, raise_server_exceptions=False)

    # The dashboard shows Retry if these fail. If they said the CRM isn't set up, it would show setup instead.
    assert browser.get("/api/sheets/data").status_code == 500
    assert browser.get("/api/dashboard/summary").status_code == 500
    assert browser.patch("/api/config/", json={"visible_columns": ["Company"]}).status_code == 500

    assert settings_file.read_text() == HALF_A_FILE


# due_lead() uses the tests' fixed date, so the reminder code must see the same date, whatever day the tests run.
@pytest.mark.usefixtures("fixed_clock")
def test_no_scheduled_email_is_sent_or_recorded_while_the_file_cannot_be_read(use_sheet, outbox):
    use_sheet(
        {"Active Leads": [["Company", "Stage", "Follow up date", "POC email"], due_lead("Acme")]},
        config={"sheet_tabs": ["Active Leads"], "email_test_mode": True, "email_test_recipient": "tester@cog"},
    )
    good_file = settings_file.read_text()

    def subjects():
        return [message["Subject"].split(" · ")[0] for _, message in outbox]

    settings_file.write_text(HALF_A_FILE)
    start_server()("2026-12-01 10:00")
    sent = subjects()
    assert sent == []

    # Any that had been recorded as sent wouldn't be sent now.
    settings_file.write_text(good_file)
    start_server()("2026-12-01 10:05")
    sent = subjects()
    assert sent == [LEADS, PROPOSALS, "Follow-up Scheduled: Acme"]


def test_a_missing_file_is_created_with_defaults_that_callers_cannot_change():
    config_service.load_config()["sheet_tabs"].append("Added by a caller")
    assert json.loads(settings_file.read_text())["sheet_tabs"] == ["Active Leads", "PR Leads", "Internal Leads"]

    os.remove(settings_file)
    assert config_service.load_config()["sheet_tabs"] == ["Active Leads", "PR Leads", "Internal Leads"]
