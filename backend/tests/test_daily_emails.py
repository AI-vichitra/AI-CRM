"""The emails sent to leadership every day."""
import re
from datetime import timedelta

import pytest

from tests.clock import TODAY, fixed_clock

pytestmark = pytest.mark.usefixtures("fixed_clock")


def days_ago(days, date_format="%d-%m-%Y"):
    return (TODAY - timedelta(days=days)).strftime(date_format)


def proposals_email(use_sheet, api, *leads):
    """The proposals email for these leads, given as (date, company, value)."""
    rows = [[date, company, "Proposal sent", value] for date, company, value in leads]
    use_sheet({"Active Leads": [["Date", "Company", "Stage", "Value"], *rows]}, config={"sheet_tabs": ["Active Leads"]})
    response = api.get("/api/dashboard/preview-proposals-followup-alert")
    assert response.status_code == 200, response.text
    return response.json()


def test_the_emails_read_dates_with_text_after_them(use_sheet, api):
    email = proposals_email(use_sheet, api, (f"{days_ago(8, '%d/%m/%y')} sent by post", "Acme", "100"))

    assert email["followups_overdue_count"] == 1


def test_value_at_risk_only_counts_proposals_from_day_6(use_sheet, api):
    email = proposals_email(
        use_sheet, api,
        (days_ago(-1), "Future", "1000"),
        (days_ago(5), "Day 5", "2000"),
        (days_ago(6), "Day 6", "40"),
        (days_ago(9), "Acme", "5"),
        (days_ago(8), "ACME", "7"),
        (days_ago(2), "Acme", "3000"),
    )

    assert email["total_val_at_risk"] == 47  # Day 6, and Acme's highest value from day 6 onwards


def test_view_all_overdue_deals_opens_the_follow_ups_screen(use_sheet, api):
    email = proposals_email(use_sheet, api, (days_ago(6), "Acme", "100"))

    link = re.search(r'<a href="([^"]*)"[^>]*>View all 1 overdue deals', email["html"])
    assert link.group(1) == "https://crm.cogculture.agency/dashboard?tab=followups"
