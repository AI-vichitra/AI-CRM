"""The emails sent to leadership every day."""
from datetime import datetime, timedelta

TODAY = (datetime.utcnow() + timedelta(hours=5, minutes=30)).date()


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
