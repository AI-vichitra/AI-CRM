"""The date that the reminder and email code sees in tests.

It is fixed, so a test can't fail because midnight in India falls between when the test works out its
dates and when the app checks them. The time is 01:30 in India on 1 December, when the date in UTC is
still 30 November, so the tests still catch code that uses the UTC date instead of the Indian one.
"""
from datetime import datetime, timedelta

import pytest

from app.services import alert_service, email_service

NOW = datetime(2026, 11, 30, 20, 0)  # UTC
TODAY = (NOW + timedelta(hours=5, minutes=30)).date()


class FixedClock(datetime):
    @classmethod
    def utcnow(cls):
        return NOW


@pytest.fixture
def fixed_clock(monkeypatch):
    for module in (alert_service, email_service):
        monkeypatch.setattr(module, "datetime", FixedClock)
