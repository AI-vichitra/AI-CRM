"""What the daily schedule sends, and when. Its times are in IST."""
import asyncio
import contextlib
import json
import smtplib
import threading
from datetime import datetime, timedelta

import httpx
import pytest

from app.main import run_daily_jobs
from app.services import config_service, db_service, email_service
from app.services.alert_service import check_and_send_alerts
from tests.clock import TODAY, fixed_clock

LEADS = "Leads Report"
PROPOSALS = "Proposals & Follow-ups"

uses_today = pytest.mark.usefixtures("fixed_clock")


def start_server():
    """Start a new server run and return its check, which the schedule runs every minute."""
    started = {}
    return lambda time: asyncio.run(run_daily_jobs(datetime.fromisoformat(time), started))


def due_lead(company):
    return [company, "Contacted", (TODAY + timedelta(days=1)).strftime("%d-%m-%Y"), "owner@cog"]


@pytest.fixture
def sheet(use_sheet):
    """A sheet with no leads. A lead from due_lead() gets a reminder."""
    headings = ["Company", "Stage", "Follow up date", "POC email"]
    return use_sheet({"Active Leads": [headings]}, config={"sheet_tabs": ["Active Leads"]})


@pytest.fixture
def sent(sheet, outbox):
    """Returns what was sent since the last time it was called."""

    def take():
        subjects = [message["Subject"].split(" · ")[0] for _, message in outbox]
        outbox.clear()
        return subjects

    return take


@uses_today
def test_each_email_is_sent_once_a_day_from_10am(sheet, sent):
    sheet.tabs["Active Leads"].append(due_lead("Acme"))
    check = start_server()
    check("2026-12-01 09:59")
    assert sent() == []
    check("2026-12-01 10:07")
    assert sent() == [LEADS, PROPOSALS, "Follow-up Scheduled: Acme"]

    # Reminders only run once a day too, so a new lead waits until the next run.
    sheet.tabs["Active Leads"].append(due_lead("Globex"))
    check("2026-12-01 10:08")
    assert sent() == []

    check = start_server()
    check("2026-12-01 15:00")
    assert sent() == ["Follow-up Scheduled: Globex"]
    check("2026-12-02 10:00")
    assert sent() == [LEADS, PROPOSALS]


def test_a_failed_email_is_only_tried_again_after_a_restart(sent, monkeypatch):
    attempts = []

    def broken_smtp(*args, **kwargs):
        attempts.append(args)
        raise smtplib.SMTPException("Try again later")

    check = start_server()
    with monkeypatch.context() as broken:
        broken.setattr("smtplib.SMTP", broken_smtp)
        check("2026-12-01 10:00")
        check("2026-12-01 10:01")
    assert len(attempts) == 2  # One for each email
    check("2026-12-01 10:02")
    assert sent() == []

    start_server()("2026-12-01 10:05")
    assert sent() == [LEADS, PROPOSALS]


@uses_today
def test_a_job_that_crashes_does_not_stop_the_others_or_start_again(sheet, sent, monkeypatch, capsys):
    crashes = []
    client = "ravi@acme"

    def crash():
        crashes.append(1)
        raise ValueError(client)

    sheet.tabs["Active Leads"].append(due_lead("Acme"))
    monkeypatch.setattr(email_service, "dispatch_daily_leads_digest", crash)
    check = start_server()

    check("2026-12-01 10:00")
    assert sent() == [PROPOSALS, "Follow-up Scheduled: Acme"]
    log = capsys.readouterr()
    assert "daily_leads_digest failed (ValueError)" in log.out
    assert client not in log.out + log.err

    check("2026-12-01 10:01")
    assert (sent(), len(crashes)) == ([], 1)


def test_an_email_is_not_sent_again_if_only_closing_the_connection_failed(sent, monkeypatch):
    def lose_connection(self):
        raise smtplib.SMTPServerDisconnected("Connection unexpectedly closed")

    monkeypatch.setattr(smtplib.SMTP, "quit", lose_connection)
    start_server()("2026-12-01 10:00")
    assert sent() == [LEADS, PROPOSALS]

    start_server()("2026-12-01 10:05")
    assert sent() == []


def test_a_test_email_does_not_count_as_the_real_one(sheet, outbox):
    config_service.update_config({
        "email_test_mode": True,
        "email_test_recipient": "tester@cog",
        "email_prod_recipients": ["director@cog"],
        "email_bcc_recipients": [],
    })
    start_server()("2026-12-01 10:00")
    start_server()("2026-12-01 10:05")
    assert [recipients for recipients, _ in outbox] == [["tester@cog"]] * 2

    config_service.update_config({"email_test_mode": False})
    start_server()("2026-12-01 10:10")
    assert [recipients for recipients, _ in outbox[2:]] == [["director@cog"]] * 2


def test_an_email_sent_from_admin_does_not_count(sent, api):
    for email in ("daily-leads-digest", "proposals-followup-alert"):
        assert api.post(f"/api/dashboard/trigger-{email}").json()["success"] is True
    assert sent() == [LEADS, PROPOSALS]

    today = (datetime.utcnow() + timedelta(hours=5, minutes=30)).date()
    start_server()(f"{today} 10:00")
    assert sent() == [LEADS, PROPOSALS]


class Supabase:
    """The sent_alerts table in Supabase."""

    def __init__(self):
        self.keys = set()
        self.broken_method = None

    def reply(self, request):
        if request.method == self.broken_method:
            return httpx.Response(503, text="Service unavailable")
        if request.method == "POST":
            self.keys.add(json.loads(request.content)["lead_key"])
            return httpx.Response(201)
        key = request.url.params["lead_key"].removeprefix("eq.")
        return httpx.Response(200, json=[{"lead_key": key}] if key in self.keys else [])


@pytest.fixture
def supabase(monkeypatch):
    table = Supabase()
    real_client = httpx.Client
    monkeypatch.setattr("httpx.Client", lambda **options: real_client(transport=httpx.MockTransport(table.reply), **options))
    monkeypatch.setattr(db_service, "SUPABASE_URL", "https://supabase.test")
    monkeypatch.setattr(db_service, "SUPABASE_KEY", "test-key")
    return table


@uses_today
def test_nothing_is_sent_if_checking_what_was_sent_fails(sheet, sent, supabase, capsys):
    sheet.tabs["Active Leads"].append(due_lead("Acme"))
    supabase.broken_method = "GET"

    start_server()("2026-12-01 10:00")

    assert sent() == []
    log = capsys.readouterr().out
    assert log.count("not sent because checking whether it was already sent failed") == 3


@uses_today
def test_an_email_that_could_only_be_recorded_locally_is_not_sent_again(sheet, sent, supabase):
    sheet.tabs["Active Leads"].append(due_lead("Acme"))
    supabase.broken_method = "POST"
    start_server()("2026-12-01 10:00")
    assert sent() == [LEADS, PROPOSALS, "Follow-up Scheduled: Acme"]

    supabase.broken_method = None
    start_server()("2026-12-01 10:05")
    assert sent() == []


def test_the_server_keeps_responding_while_an_email_is_sent(sent, monkeypatch):
    responded = threading.Event()
    in_time = []
    monkeypatch.setattr(smtplib.SMTP, "login", lambda *args: in_time.append(responded.wait(timeout=2)))

    async def check():
        # This only runs when the event loop is free, like a request would.
        asyncio.get_running_loop().call_soon(responded.set)
        await run_daily_jobs(datetime(2026, 12, 1, 10, 0), {})

    asyncio.run(check())

    assert in_time == [True, True]
    assert sent() == [LEADS, PROPOSALS]


@uses_today
def test_two_runs_at_the_same_time_send_a_reminder_once(sheet, sent, monkeypatch):
    sheet.tabs["Active Leads"].append(due_lead("Acme"))
    both_sending = threading.Barrier(2)

    def wait_for_the_other_run(*args):
        with contextlib.suppress(threading.BrokenBarrierError):
            both_sending.wait(timeout=1)

    monkeypatch.setattr(smtplib.SMTP, "login", wait_for_the_other_run)
    runs = [threading.Thread(target=check_and_send_alerts) for _ in range(2)]
    for run in runs:
        run.start()
    for run in runs:
        run.join()

    assert sent() == ["Follow-up Scheduled: Acme"]
