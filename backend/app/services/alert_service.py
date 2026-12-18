import threading
from datetime import datetime, timedelta
from app.dates import parse_date_before_text
from app.services import config_service, sheets_service, email_service, db_service

def is_date_tomorrow(date_str: str) -> bool:
    """Check if the given date is exactly tomorrow (1 day ahead of local time)."""
    parsed = parse_date_before_text(date_str)
    if not parsed:
        return False
    # Check against local date offset (+05:30)
    today_local = (datetime.utcnow() + timedelta(hours=5.5)).date()
    tomorrow_local = today_local + timedelta(days=1)
    return parsed == tomorrow_local

def _own_values(row: dict, *headings: str) -> list:
    """A lead's values in its own columns with exactly these headings, in sheet order."""
    # The client's details have similar headings, and values can be copied from them to other names.
    return [
        str(value or "").strip() for heading, value in row.get("_values", row).items()
        if " ".join(heading.lower().split()) in headings
    ]

_send_lock = threading.Lock()
_CLOSED_LEAD_MARKERS = ("won", "lost", "dead", "dropped", "not qualified", "spam", "rejected")

def check_and_send_alerts() -> int:
    """Scan all sheet rows, find approaching deadlines/follow-ups, and send email reminders."""
    # The schedule and the manual trigger can run at the same time. Without the lock, both could send the
    # same reminder before either has recorded it.
    with _send_lock:
        return _send_alerts()

def _send_alerts() -> int:
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = cfg.get("sheet_range", "Sheet1")
    
    if not sheet_url:
        print("Sheet URL not configured. Skipping alert checks.")
        return 0
        
    try:
        data = sheets_service.fetch_sheet_data(sheet_url, range_name, bypass_cache=True)
    except Exception as e:
        print(f"Failed to fetch sheet data for alert check: {e}")
        return 0
        
    headers = data.get("headers", [])
    rows = data.get("rows", [])
    
    deadline_header = next((h for h in headers if "deadline" in h.lower() or "due" in h.lower()), "")
    followup_header = next((h for h in headers if "follow" in h.lower() or "followup" in h.lower() or "follow up" in h.lower()), "")
    stage_header = next((h for h in headers if h.lower() == "stage" or "stage" in h.lower()), "")
    company_header = next((h for h in headers if h.lower() == "company" or "company" in h.lower() or "campaign" in h.lower()), "")
    
    sent_count = 0
    for row in rows:
        stage_val = str(row.get(stage_header, "") or "").strip().lower()
        lead_stage = stage_val or str(row.get("Lead Status") or "").strip().lower()
        lead_status = str(row.get("Status") or row.get("Lead") or "").strip().lower()
        if any(marker in lead_stage or marker in lead_status for marker in _CLOSED_LEAD_MARKERS):
            continue

        company = row.get(company_header, "Unnamed Lead")
        poc_name = next((name for name in _own_values(row, "cog poc", "cog poc name") if name), "Lead Owner")
        poc_email = next((value for value in _own_values(row, "poc email", "cog poc email") if "@" in value), "")
        
        is_deadline_stage = stage_val in ["proposal to be sent", "portfolio to be sent"]
        
        if is_deadline_stage:
            if not deadline_header:
                print(f"Skipping alert for {company}: Stage is '{stage_val}' but Deadline header is missing.")
                continue
            date_val = row.get(deadline_header, "")
            is_tomorrow = is_date_tomorrow(date_val)
            alert_type = "deadline"
        else:
            if not followup_header:
                print(f"Skipping alert for {company}: Stage is '{stage_val}' but Follow Up header is missing.")
                continue
            date_val = row.get(followup_header, "")
            is_tomorrow = is_date_tomorrow(date_val)
            alert_type = "followup"
            
        if is_tomorrow:
            if not poc_email:
                print(f"Reminder not sent: lead {row.get('_row_num')} in {row.get('_sheet_tab', range_name)} has no Cog POC email.")
                continue

            # Check database to see if we already sent an reminder for this date/type
            reminder_key = f"{alert_type}:{date_val}"
            try:
                already_sent = db_service.has_sent_reminder(company, reminder_key)
            except Exception as e:
                print(f"Reminder not sent because checking whether it was already sent failed ({type(e).__name__})")
                continue
            if already_sent:
                print(f"Reminder already sent for {company} {alert_type}: {date_val}")
                continue
                
            stage_raw = row.get(stage_header, "") or "Unknown"
            if alert_type == "deadline":
                success = email_service.send_deadline_reminder(
                    to_email=poc_email,
                    poc_name=poc_name,
                    company=company,
                    deadline=date_val,
                    stage=stage_raw
                )
            else:
                success = email_service.send_followup_reminder(
                    to_email=poc_email,
                    poc_name=poc_name,
                    company=company,
                    followup_date=date_val,
                    stage=stage_raw
                )
                
            if success:
                db_service.mark_reminder_sent(company, reminder_key)
                sent_count += 1
                
    return sent_count
