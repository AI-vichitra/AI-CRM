import re
import os
import datetime
import functools
import hashlib
import threading
import logging
from itertools import zip_longest
from typing import Optional
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from google.oauth2.service_account import Credentials as ServiceAccountCredentials
from google.oauth2.credentials import Credentials as OAuthCredentials
from google.auth.transport.requests import Request
from cachetools import TTLCache
from app.config import settings
from app.dates import parse_date

_cache = TTLCache(maxsize=10, ttl=settings.cache_ttl_seconds)
_reads_lock = threading.Lock()
_running_reads = {}
_saves = 0

class _Read:
    def __init__(self):
        self.saves = _saves
        self.done = threading.Event()
        self.result = None
        self.error = None

def _shared_read(key: str, read, keep=None, use_kept: bool = False):
    """
    The result of read(), shared by every request that needs it while it runs.

    All CRM users share one Google account, which Google allows 60 reads a minute, and each page load asks
    for several tabs at once. A read that started before a save is never shared or kept after it, so the
    page always shows what was saved. The result is cached if keep(result) is true, and `use_kept` allows
    using the cached one.
    """
    with _reads_lock:
        if use_kept and key in _cache:
            return _cache[key]
        running = _running_reads.get(key)
        is_mine = not running or running.saves != _saves
        if is_mine:
            running = _running_reads[key] = _Read()
    if not is_mine:
        running.done.wait()
        if running.error:
            raise running.error
        return running.result
    try:
        running.result = read()
        return running.result
    except BaseException as err:
        running.error = err
        raise
    finally:
        with _reads_lock:
            if _running_reads.get(key) is running:
                del _running_reads[key]
            if keep and running.error is None and running.saves == _saves and keep(running.result):
                _cache[key] = running.result
        running.done.set()

def _forget_reads():
    """The sheet was saved, so earlier reads are out of date."""
    global _saves
    with _reads_lock:
        _saves += 1
        _cache.clear()

def _convert_excel_serial_date(val: str) -> str:
    """Converts Excel/Google Sheets serial date integer (e.g. 46216) to DD-MM-YY string."""
    if not val:
        return ""
    s = str(val).strip()
    if s.isdigit() and 30000 <= int(s) <= 65000:
        d = datetime.date(1899, 12, 30) + datetime.timedelta(days=int(s))
        return d.strftime("%d-%m-%y")
    return s

def _extract_sheet_id(url: str) -> str:
    """Extract Google Sheet ID from URL."""
    match = re.search(r'/spreadsheets/d/([a-zA-Z0-9-_]+)', url)
    if not match:
        raise ValueError(f"Cannot extract Sheet ID from URL: {url}")
    return match.group(1)

def _extract_gid(url: str) -> str:
    """Extract gid from URL, defaulting to '0' if not present."""
    match = re.search(r'[#&?]gid=([0-9]+)', url)
    if match:
        return match.group(1)
    return "0"

def _get_token_path():
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    data_dir = os.environ.get("DATA_DIR", base_dir)
    try:
        os.makedirs(data_dir, exist_ok=True)
    except Exception:
        pass
    target = os.path.join(data_dir, "token.json")
    if data_dir != base_dir and not os.path.exists(target):
        src = os.path.join(base_dir, "token.json")
        if os.path.exists(src):
            try:
                import shutil
                shutil.copy2(src, target)
            except Exception:
                pass
    return target

def _get_service():
    token_path = _get_token_path()
    if os.path.exists(token_path):
        try:
            creds = OAuthCredentials.from_authorized_user_file(token_path)
            if creds.expired and creds.refresh_token:
                creds.refresh(Request())
                with open(token_path, "w") as f:
                    f.write(creds.to_json())
            return build("sheets", "v4", credentials=creds, cache_discovery=False)
        except Exception as refresh_err:
            err_str = str(refresh_err).lower()
            if "invalid_grant" in err_str:
                print(f"Google token was revoked or permanently expired: {refresh_err}. Removing invalid token.json")
                if os.path.exists(token_path):
                    try:
                        os.remove(token_path)
                    except Exception:
                        pass
                raise RuntimeError(
                    "Google Sheets authentication expired or was revoked. Please log in again in the settings page."
                )
            print(f"Failed to refresh Google token (temporary or network error): {refresh_err}")
            raise RuntimeError(f"Google Sheets authorization refresh error: {refresh_err}")
        
    if settings.google_credentials_json and re.match(r'.*\.json$', settings.google_credentials_json):
        creds = ServiceAccountCredentials.from_service_account_file(
            settings.google_credentials_json,
            scopes=["https://www.googleapis.com/auth/spreadsheets"]
        )
        return build("sheets", "v4", credentials=creds, cache_discovery=False)
    elif settings.google_api_key:
        return build("sheets", "v4", developerKey=settings.google_api_key, cache_discovery=False)
    raise RuntimeError("No Google credentials configured")

def _deduplicate_headers(headers: list) -> list:
    """Deduplicate header lists by adding a suffix to duplicates (e.g. Status, Status (1), Status (2))."""
    seen = {}
    deduped = []
    for h in headers:
        h = h.strip()
        if not h:
            h = "Unnamed"
        if h in seen:
            seen[h] += 1
            deduped.append(f"{h} ({seen[h]})")
        else:
            seen[h] = 0
            deduped.append(h)
    return deduped

def _tab_columns(headings: list) -> list:
    """The CRM's names for a tab's columns, in sheet order. Loading and saving must use the same names."""
    columns = [h.strip() for h in headings]
    if len(columns) > 1 and columns[0] == "" and columns[1].lower() == "company":
        columns[0] = "Date"
    return _deduplicate_headers(columns)

def _get_column_letter(col_num: int) -> str:
    """Convert a 1-based column number to a Google Sheets column letter (e.g. 1 -> A, 27 -> AA)."""
    letter = ""
    while col_num > 0:
        col_num, remainder = divmod(col_num - 1, 26)
        letter = chr(65 + remainder) + letter
    return letter

def _public_csv_tab_error(sheet_url: str, range_name: str) -> Optional[str]:
    """A public link names one tab (by gid) and the other tabs can't be found, so only the main tab can be shown."""
    from app.services import config_service
    cfg = config_service.load_config()
    if sheet_url != cfg.get("sheet_url"):
        return None  # Test Connection with a link that isn't saved yet
    main_tab = (cfg.get("sheet_range") or "Active Leads").strip().lower()
    if (range_name or "").strip().lower() in (main_tab, "active leads"):
        return None
    return f"The public link only has the main tab, so '{range_name}' can't be shown. Connect Google to see every tab."

def _fetch_public_csv(sheet_url: str) -> dict:
    """Fetch public sheet as CSV directly and parse."""
    import httpx
    import csv
    import io
    
    sheet_id = _extract_sheet_id(sheet_url)
    gid = _extract_gid(sheet_url)
    
    csv_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
    
    try:
        response = httpx.get(csv_url, follow_redirects=True, timeout=3.0)
    except Exception as e:
        raise RuntimeError(f"Network error trying to fetch Google Sheet: {e}")
        
    if response.status_code in [401, 403]:
        raise RuntimeError(
            "This Google Sheet is private (401/403 Unauthorized). "
            "To link it, click 'Share' in the top-right of your Google Sheet, "
            "and set General Access to 'Anyone with the link' as 'Viewer'."
        )
    elif response.status_code != 200:
        raise RuntimeError(f"Google Sheet fetch returned status code {response.status_code}.")
        
    content = response.text
    # Detect if Google redirected us to a login page instead of giving CSV
    if "<html" in content.lower() and "google.com" in content.lower() and "signin" in content.lower():
        raise RuntimeError(
            "This Google Sheet is private (Redirected to Google Sign-in). "
            "To link it, click 'Share' in the top-right of your Google Sheet, "
            "and set General Access to 'Anyone with the link' as 'Viewer'."
        )
        
    reader = csv.reader(io.StringIO(content))
    rows_list = list(reader)
    if not rows_list:
        return {"headers": [], "rows": [], "total": 0, "is_mock": False}
        
    headers = _deduplicate_headers(rows_list[0])
    rows = rows_list[1:]
    
    normalized = []
    for idx, row in enumerate(rows):
        row_dict = {}
        row_has_data = False
        for i in range(len(headers)):
            val = row[i].strip() if i < len(row) else ""
            hl = headers[i].lower().strip()
            if "date" in hl or "deadline" in hl or "due" in hl or "follow up" in hl or "follow-up" in hl:
                val = _convert_excel_serial_date(val)
            row_dict[headers[i]] = val
            if val != "":
                row_has_data = True
        
        if row_has_data:
            non_empty_cols = [k for k, v in row_dict.items() if v != ""]
            # Exclude single-cell section header divider rows (e.g. 'OCTOBER LEADS (GOOGLE ADS)')
            if len(non_empty_cols) == 1:
                continue
            # Require at least 2 non-empty columns to be considered a real data row
            if len(non_empty_cols) < 2:
                continue
            
            # Store the 1-indexed Excel row number
            row_dict["_row_num"] = idx + 2
            normalized.append(row_dict)
        
    return {"headers": headers, "rows": normalized, "total": len(normalized), "is_mock": False}

def _derive_sept_stage(remarks: str, requirement: str, status: str, fallback: str = "Discovery") -> str:
    text = f"{remarks} {requirement}".lower()
    if "proposal sent" in text or "proposal shared" in text:
        return "Proposal sent"
    if any(k in text for k in ["proposal to be", "working on proposal", "workinng on proposal", "need to share the proposal", "need to share proposal"]):
        return "Proposal to be Sent"
    if "portfolio sent" in text or "portfolio shared" in text:
        return "Portfolio Sent"
    if any(k in text for k in ["portfolio will be shared", "portfolio to be shared", "will share the portfolio"]):
        return "Portfolio to be Sent"
    if any(k in text for k in ["meeting scheduled", "intial call", "initial call", "virtual call", "meeting done", "introductory meeting", "connected over"]):
        return "Meeting Scheduled"
    if "lead closed" in text:
        return "Closed Lost"
    st = status.strip().lower()
    if st in ["won", "closed won"]:
        return "Won"
    # Cold is left out because it's how interested the lead is, not an outcome. A Cold lead is still active.
    if st in ["lost", "dead"]:
        return "Lost"
    if st in ["hot", "warm"]:
        return "In Conversation"
    if fallback:
        return fallback
    return status.strip() or "Discovery"

class LeadChangedError(Exception):
    """The sheet row isn't the lead the user was shown."""
    def __init__(self):
        super().__init__(
            "This lead changed or moved in the Google Sheet, so nothing was saved. "
            "Click Sync Now, open the lead again and retry."
        )

class TabNotFoundError(Exception):
    """A lead's tab isn't in the sheet."""
    def __init__(self, tab: str):
        super().__init__(f'The Google Sheet doesn\'t have a tab called "{tab}", so nothing was saved.')

def _without_trailing_blanks(cells: list) -> list:
    end = len(cells)
    while end and cells[end - 1] == "":
        end -= 1
    return cells[:end]

def _row_version(cells: list) -> str:
    """Identifies what a row's cells say. Sheets may or may not send blanks at the end of a row."""
    return hashlib.sha256(_json_mod.dumps(_without_trailing_blanks(cells)).encode()).hexdigest()

# Column names that mean the same thing. A sheet can use any of them, forms send different ones, and leads
# are shown under several at once. So when one changes, the others still hold its old value.
_ALIAS_GROUPS = [
    ("Date", "date"),
    ("Company", "Company/Brand Name", "Company Name"),
    ("Cog POC", "Cog POC Name"),
    ("POC email", "Cog POC Email"),
    ("Lead Source", "Source"),
    ("POC Name", "Name", "Company POC Name"),
    ("Contact No.", "Phone", "Company POC Phone Number"),
    ("Email Id", "Email", "Company POC Email ID"),
    ("Stage", "Lead Status"),
    ("Status", "Lead"),
    ("Revenue Estimation (In INR) (Oct 26 - Mar 27)", "Revenue Estimations", "Revenue Estimation"),
    ("Retainer Cost", "Retainer cost"),
    ("Remarks /Updates", "Last Update", "Notes / Remarks"),
    ("Deadline", "deadline", "Due Date", "Due"),
    ("Follow up date", "Follow Up Date (Latest )", "Follow Up Date", "follow up date", "Follow-up Date"),
]
_ALIASES = {name: names for names in _ALIAS_GROUPS for name in names}

# If a tab has no column for one of these, it gets this one so the value isn't lost.
_ADD_IF_MISSING = {"Follow up date", "Remarks /Updates", "POC email"}

def _add_if_missing_for(tab: str) -> set:
    """The fields this tab gets a new column for when it has none. The "Govt Tender" tab also gets one for
    Stage: it has no Stage column of its own, so without this a Stage edit would overwrite Status instead
    (see TenderDashboardView) or be refused outright. Other tabs keep refusing it, as before."""
    if tab.strip().lower() == "govt tender":
        return _ADD_IF_MISSING | {"Stage"}
    return _ADD_IF_MISSING

def _by_priority(fields: dict) -> list:
    """Edits in the order to apply them. If two change the same cell, text wins over a blank, then the earlier name."""
    return sorted(fields.items(), key=lambda edit: (bool(edit[1]), -_names_for(edit[0]).index(edit[0])))

def _names_for(field: str) -> tuple:
    return _ALIASES.get(field, (field,))

def _group_value(lead: dict, name: str) -> str:
    """A lead's value under this name, or under another name that means the same thing."""
    return next((lead[n] for n in (name, *_names_for(name)) if lead.get(n)), "")

def _merge_aliases(values: dict) -> dict:
    """Combine values under the first name in their group. If they're different, text wins over a blank."""
    return {
        _names_for(name)[0]: next((values[n] for n in _names_for(name) if values.get(n)), "")
        for name in values
    }

def _columns_for(field: str, columns: list) -> list:
    """The names a tab uses for a field."""
    names = [name for name in _names_for(field) if name in columns]
    if _names_for(field)[0] == "Date" and not names:
        # Some tabs keep the date in a column without a heading.
        names = [name for name in ("Date (1)", "Unnamed") if name in columns][:1]
    return names

def _row_values(columns: list, lead: dict) -> list:
    """A new row for this lead."""
    cells = {name: value for field, value in _merge_aliases(lead).items() for name in _columns_for(field, columns)}
    # If two columns have the same name, the lead shows the last one. Sheets leaves cells alone if they're None.
    numbers = {name: number for number, name in enumerate(columns)}
    return [
        None if name is None else cells.get(name, "") if numbers[name] == number else ""
        for number, name in enumerate(columns)
    ]

def _is_date_field(name: str) -> bool:
    """Whether a column only holds a date. Follow-up 1 and Last Update are for text, even if it starts with a date."""
    if name in _ALIASES:
        return _names_for(name)[0] in ("Date", "Deadline", "Follow up date")
    heading = name.lower()
    return bool(re.search(r"\b(date|deadline)\b", heading)) and not re.search(r"note|remark|comment|update|message", heading)

def _is_same(name: str, value: str, shown: str, from_form: bool = True) -> bool:
    """Whether two values are the same, or the same day in a date field."""
    if value == shown:
        return True
    day = parse_date(value) if _is_date_field(name) else None
    if not day or day != parse_date(shown):
        return False
    # Date pickers can't show a time. Their dates always look like this, so a missing time wasn't removed by the user.
    is_picked = from_form and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value)
    return ":" not in value and (":" not in shown or bool(is_picked))

def _is_changed(name: str, value: str, lead: dict) -> bool:
    """Whether a saved value is different from what the user was shown."""
    return not _is_same(name, value, lead.get(name, ""))

def _changed_fields(lead: dict, submitted: dict) -> dict:
    """
    What the user changed, as {name they changed: new value}, including names they cleared.

    Forms also copy a value to its other names. A copy of an unchanged value isn't an edit, and if several
    names change to the same value, only the first one is. Otherwise, a copy could replace a different value.

    Follow-Ups clears all of a lead's follow-up dates at once, and one that's left would keep the lead in the
    list. So every blank follow-up date counts.
    """
    changed = {name: value for name, value in submitted.items() if _is_changed(name, value, lead)}

    def is_copy(name):
        names = _names_for(name)
        if names[0] == "Follow up date" and not submitted[name]:
            return False
        same = [n for n in names if n != name and n in submitted and _is_same(n, submitted[name], submitted[n])]
        return any(n not in changed or names.index(n) < names.index(name) for n in same)

    return {name: value for name, value in changed.items() if not is_copy(name)}

def _source(name: str, values: dict, is_sept: bool = False) -> str:
    """The column a name is shown from: its own, or the first with a value that means the same thing."""
    names = _names_for(name)
    if is_sept and names[0] in ("Stage", "Status"):
        order = reversed(names)  # September keeps these in Lead Status and Lead
    else:
        order = (name, *names, *(("Date (1)", "Unnamed") if names[0] == "Date" else ()))
    return next((n for n in order if values.get(n)), "")

def _for_screens(lead: dict) -> dict:
    """
    A copy of a loaded lead that shows its values under every name that means the same thing.

    Screens choose a name from both tabs' headings. If a value weren't shown under that name, the user
    could replace it without seeing it, and clearing it wouldn't be noticed. Only use this for screens and
    saves. Emails decide which leads to include from their own columns, so they must not see the extra names.
    """
    shown = {name: value for name, value in lead.items() if name != "_values"}
    values = lead.get("_values")
    if values is None:  # Leads from the local database or a public link
        return shown
    for name, names in _ALIASES.items():
        # Stages and statuses can be calculated, so they're copied from the lead.
        value = _group_value(shown, name) if names[0] in ("Stage", "Status") else values.get(_source(name, values))
        if value:
            shown[name] = value
    return shown

def _without_copies(changes: dict, columns: list) -> dict:
    """
    Local changes without the copies older versions saved under other names. Reminder emails must not read
    those. A real column is never a copy, and neither is a different value.
    """
    def is_copy(name):
        names = _names_for(name)
        return name not in columns and any(
            n in changes and changes[n] == changes[name] and (n in columns or names.index(n) < names.index(name))
            for n in names if n != name
        )
    return {name: value for name, value in changes.items() if not name.startswith("_") and not is_copy(name)}

def _lead_from_row(columns: list, cells: list, tab: str, changes: Optional[dict] = None) -> Optional[dict]:
    """The lead shown for a row of any tab but September's, or None if the row isn't a lead."""
    row_dict = {}
    row_has_data = False

    for col_idx, col_header in enumerate(columns):
        val = str(cells[col_idx]).strip() if col_idx < len(cells) else ""
        hl = col_header.lower().strip()
        if "date" in hl or "deadline" in hl or "due" in hl or "follow up" in hl or "follow-up" in hl:
            val = _convert_excel_serial_date(val)
        row_dict[col_header] = val
        if val != "":
            row_has_data = True

    if not row_has_data:
        return None
    non_empty_cols = [k for k, v in row_dict.items() if v != ""]
    # Exclude single-cell section header divider rows (e.g. 'OCTOBER LEADS (GOOGLE ADS)')
    if len(non_empty_cols) <= 1:
        return None
    # Require at least 2 non-empty columns to be a real data row
    if len(non_empty_cols) < 2:
        return None

    row_dict.update(_without_copies(changes or {}, columns))
    values = dict(row_dict)
    _show_names(row_dict, tab)
    row_dict["_values"] = values
    return row_dict

def _show_names(row_dict: dict, tab: str):
    """Show a lead's values under all the names the CRM uses."""
    # Normalize Status <-> Lead and Stage <-> Lead Status across all tabs
    norm_st = (row_dict.get("Status") or row_dict.get("Lead") or "").strip()
    norm_stg = (row_dict.get("Stage") or row_dict.get("Lead Status") or "").strip()
    if norm_st:
        row_dict["Status"] = norm_st
        if not row_dict.get("Lead"):
            row_dict["Lead"] = norm_st
    if norm_stg:
        row_dict["Stage"] = norm_stg
        if not row_dict.get("Lead Status"):
            row_dict["Lead Status"] = norm_stg

    # Cross-populate core aliases so details and tables always find values
    deadline_val = _group_value(row_dict, "Deadline")
    row_dict["Deadline"] = deadline_val
    row_dict["deadline"] = deadline_val

    follow_val = row_dict.get("Follow up date") or row_dict.get("Follow Up Date") or row_dict.get("follow up date") or ""
    row_dict["Follow up date"] = follow_val

    ret_cost = _group_value(row_dict, "Retainer cost")
    row_dict["Retainer cost"] = ret_cost
    row_dict["Retainer Cost"] = ret_cost

    rev_est = _group_value(row_dict, "Revenue Estimations")
    row_dict["Revenue Estimations"] = rev_est
    row_dict["Revenue Estimation (In INR) (Oct 26 - Mar 27)"] = rev_est

    poc_name = _group_value(row_dict, "Name")
    row_dict["Name"] = poc_name
    row_dict["POC Name"] = poc_name

    phone_val = _group_value(row_dict, "Phone")
    row_dict["Phone"] = phone_val
    row_dict["Contact No."] = phone_val

    email_val = _group_value(row_dict, "Email")
    row_dict["Email"] = email_val
    row_dict["Email Id"] = email_val

    source_val = _group_value(row_dict, "Source")
    row_dict["Source"] = source_val
    row_dict["Lead Source"] = source_val

    # If Date column is at index 0 or unnamed
    date_val = _group_value(row_dict, "Date") or row_dict.get("Date (1)") or row_dict.get("Unnamed") or ""
    row_dict["Date"] = date_val

def _sept_names(row: dict) -> dict:
    """The CRM's names for a September row's values."""
    def same(preferred, *names):
        value = _group_value(row, preferred)
        return {name: value for name in (preferred, *names)}

    return {
        **same("Date"),
        **same("Company"),
        **same("Cog POC"),
        # In 'Active Leads from Sept ':
        # - 'Lead' column specifies the qualification / status (e.g. Won, Warm, Cold, Discovery, Hot)
        # - 'Lead Status' column specifies the pipeline stage (e.g. Won, Proposal Sent, Lost, In Conversation, Contacted)
        **same("Lead", "Status"),
        **same("Lead Status", "Stage"),
        **same("Lead Source", "Source"),
        **same("POC Name", "Name"),
        **same("Contact No.", "Phone"),
        **same("Email Id", "Email"),
        **same("Remarks /Updates", "Last Update"),
        **same("Revenue Estimation (In INR) (Oct 26 - Mar 27)", "Revenue Estimations"),
        **same("Retainer Cost", "Retainer cost"),
    }

def _sept_lead_from_row(columns: list, cells: list, row_num: int, changes: Optional[dict] = None) -> Optional[dict]:
    """The lead shown for a row of 'Active Leads from Sept ', or None if the row isn't a lead."""
    s_dict = {}
    for c_idx, sh in enumerate(columns):
        val = str(cells[c_idx]).strip() if c_idx < len(cells) else ""
        hl = sh.lower().strip()
        if "date" in hl or "deadline" in hl or "due" in hl or "follow up" in hl or "follow-up" in hl:
            val = _convert_excel_serial_date(val)
        s_dict[sh] = val
    non_empty = [k for k, v in s_dict.items() if v != "" and k != "S. No."]
    if len(non_empty) < 1:
        return None

    s_dict.update(_without_copies(changes or {}, columns))
    values = dict(s_dict)
    s_dict.update(_sept_names(s_dict))
    req = s_dict.get("Requirement") or ""
    st = s_dict["Status"]
    raw_lead_status = s_dict["Stage"]

    if raw_lead_status:
        rls_lower = raw_lead_status.lower()
        if rls_lower in ["won", "closed won"]:
            stage = "Won"
        elif rls_lower in ["lost", "closed lost", "dead", "dropped"]:
            stage = "Lost"
        elif "proposal sent" in rls_lower or "proposal shared" in rls_lower:
            stage = "Proposal sent"
        elif "proposal to be" in rls_lower:
            stage = "Proposal to be Sent"
        elif "portfolio sent" in rls_lower:
            stage = "Portfolio Sent"
        elif rls_lower in ["in conversation", "conversation"]:
            stage = "In Conversation"
        elif rls_lower in ["contacted"]:
            stage = "Contacted"
        else:
            stage = raw_lead_status
    else:
        stage = "Won" if st == "Won" else "Discovery"

    # If either Lead or Lead Status is Won, unify both Status and Stage to Won
    if st.lower() in ["won", "closed won"] or raw_lead_status.lower() in ["won", "closed won"]:
        st = "Won"
        stage = "Won"
    elif st.lower() in ["lost", "closed lost", "dead"] or raw_lead_status.lower() in ["lost", "closed lost", "dead"]:
        if not st or st == "Discovery":
            st = "Cold"
        stage = "Lost"

    s_dict.update({
        "Requirement": req,
        "Status": st,
        "Stage": stage,
        "Lead": st,
        "Lead Status": stage,
        "S. No.": s_dict.get("S. No.") or str(row_num - 1),
        "_values": values,
    })
    return s_dict

def _copy_rows(data: dict) -> dict:
    """Callers change the rows they get, and those changes must not reach the cached ones."""
    return {**data, "rows": [dict(row) for row in data.get("rows", [])]}

def local_leads(range_name: str) -> dict:
    """The saved local leads for a tab."""
    from app.services import leads_service
    data = leads_service.get_all_leads()
    tab = (range_name or "").strip().lower()
    rows = data["rows"]
    # Local leads have no tab of their own: Active Leads already has every lead, so Internal Leads
    # must be empty and PR Leads only the PR ones, or the digest would count them again.
    if tab == "internal leads":
        rows = []
    elif tab == "pr leads":
        rows = [r for r in rows if _is_pr(str(r.get("Requirement") or "")) or str(r.get("Source") or "").strip().upper() == "PR"]
    return {**data, "rows": rows, "total": len(rows)}

def fetch_sheet_data(sheet_url: str, range_name: str = "Sheet1", bypass_cache: bool = False) -> dict:
    """Returns { headers: [...], rows: [[...], ...], total: int }"""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        return local_leads(range_name)

    complete = []

    def read():
        data, has_tab_list = _read_sheet_data(sheet_url, range_name)
        complete.append(has_tab_list)
        return data

    data = _shared_read(f"{sheet_url}:{range_name}", read, keep=lambda data: complete == [True], use_kept=not bypass_cache)
    return _copy_rows(data)

def _read_sheet_data(sheet_url: str, range_name: str) -> tuple:
    """The tab's data, and whether it can be cached."""
    try:
        sheet_id = _extract_sheet_id(sheet_url)
        gid = _extract_gid(sheet_url)
        service = _get_service()

        sheet_title_map = {}
        first_sheet_title = range_name
        sept_tab_title = None
        row_metadata_list = []
        has_tab_list = False
        try:
            # One read for every tab's name and hidden rows, as the page loads several tabs at once
            metadata = _shared_read(f"{sheet_id}:tabs", lambda: service.spreadsheets().get(
                spreadsheetId=sheet_id,
                fields="sheets(properties(title,sheetId),data.rowMetadata(hiddenByFilter,hiddenByUser))"
            ).execute())
            has_tab_list = True
            
            sheets = metadata.get("sheets", [])
            target_sheet = None
            
            if sheets:
                first_sheet_title = sheets[0].get("properties", {}).get("title") or "Sheet1"
                sheet_title_map = {
                    s.get("properties", {}).get("title", "").strip().lower(): s.get("properties", {}).get("title")
                    for s in sheets if s.get("properties", {}).get("title")
                }
                for s_key, s_title in sheet_title_map.items():
                    if "active leads from sept" in s_key:
                        sept_tab_title = s_title
                        break
            
            if range_name and range_name.strip().lower() in sheet_title_map:
                actual_title = sheet_title_map[range_name.strip().lower()]
                for s in sheets:
                    if s.get("properties", {}).get("title") == actual_title:
                        target_sheet = s
                        break
            elif gid:
                for s in sheets:
                    props = s.get("properties", {})
                    if str(props.get("sheetId")) == str(gid):
                        target_sheet = s
                        break
            
            if not target_sheet and sheets:
                target_sheet = sheets[0]
                
            final_range = target_sheet.get("properties", {}).get("title") if target_sheet else range_name
            if target_sheet and target_sheet.get("data"):
                row_metadata_list = target_sheet["data"][0].get("rowMetadata", [])
        except Exception as meta_err:
            if "does not have permission" in str(meta_err).lower() or "403" in str(meta_err):
                raise meta_err
            print(f"Failed to fetch sheet metadata (falling back to range '{range_name}'): {meta_err}")
            final_range = range_name

        # 3. Fetch values with fallback if specified range does not exist
        try:
            result = (
                service.spreadsheets()
                .values()
                .get(spreadsheetId=sheet_id, range=final_range, valueRenderOption="FORMATTED_VALUE")
                .execute()
            )
        except Exception as range_err:
            if "does not have permission" in str(range_err).lower() or "403" in str(range_err):
                raise range_err
            print(f"Failed to fetch range '{final_range}': {range_err}. Retrying with default sheet '{first_sheet_title}'...")
            result = (
                service.spreadsheets()
                .values()
                .get(spreadsheetId=sheet_id, range=first_sheet_title, valueRenderOption="FORMATTED_VALUE")
                .execute()
            )
            # These rows are the first tab's, so they're labelled with it. Otherwise they'd show, and be saved,
            # as leads of the tab that failed. September's leads are only added to a real Active Leads read.
            if first_sheet_title != final_range:
                final_range = first_sheet_title
                sept_tab_title = None

        values = result.get("values", [])
        if not values:
            data = {"headers": [], "rows": [], "total": 0, "is_mock": False}
        else:
            deduped_raw_headers = _tab_columns(values[0])
            headers = [h for h in deduped_raw_headers if h != "Lead ID"]
            
            rows = values[1:]
            local_updates = _load_overrides()["updated"]
            normalized = []
            for idx, row in enumerate(rows):
                # Data row is at index idx + 1 in the spreadsheet grid (row 1 is headers)
                grid_row_idx = idx + 1
                changes = local_updates.get(_override_key(final_range, grid_row_idx + 1))
                row_dict = _lead_from_row(deduped_raw_headers, row, final_range, changes)
                if row_dict is None:
                    continue
                row_dict["_row_num"] = grid_row_idx + 1
                row_dict["_sheet_tab"] = final_range
                row_dict["_row_version"] = _row_version(row)

                meta_info = row_metadata_list[grid_row_idx] if grid_row_idx < len(row_metadata_list) else {}
                is_hidden = bool(meta_info.get("hiddenByUser", False) or meta_info.get("hiddenByFilter", False))
                row_dict["_is_hidden"] = is_hidden

                normalized.append(row_dict)

            # 4. If fetching Active Leads, also seamlessly integrate 'Active Leads from Sept '
            if final_range.strip().lower() == "active leads" and sept_tab_title:
                try:
                    sept_res = (
                        service.spreadsheets()
                        .values()
                        .get(spreadsheetId=sheet_id, range=sept_tab_title, valueRenderOption="FORMATTED_VALUE")
                        .execute()
                    )
                    sept_vals = sept_res.get("values", [])
                    if sept_vals and len(sept_vals) > 1:
                        sept_columns = _tab_columns(sept_vals[0])
                        sept_rows = []
                        for s_idx, s_row in enumerate(sept_vals[1:]):
                            changes = local_updates.get(_override_key(sept_tab_title, s_idx + 2))
                            lead = _sept_lead_from_row(sept_columns, s_row, s_idx + 2, changes)
                            if lead is None:
                                continue
                            unified_row = {h: "" for h in headers}
                            unified_row.update(lead)
                            unified_row.update({
                                "_row_num": 10000 + s_idx + 2,
                                "_sheet_tab": sept_tab_title,
                                "_row_version": _row_version(s_row),
                                "_is_hidden": False
                            })
                            sept_rows.append(unified_row)

                        for heading, extra_h in zip(sept_vals[0], sept_columns):
                            if heading.strip() and extra_h not in headers:
                                headers.append(extra_h)

                        # Prepend September leads so newest maintained leads appear first
                        normalized = sept_rows + normalized
                except Exception as sept_err:
                    print(f"Warning: Failed to merge '{sept_tab_title}': {sept_err}")

            shown_tabs = [final_range]
            if final_range.strip().lower() == "active leads" and sept_tab_title:
                shown_tabs.append(sept_tab_title)
            data = _apply_local_overrides({
                "headers": headers, 
                "rows": normalized, 
                "total": len(normalized), 
                "hidden_count": sum(1 for r in normalized if r.get("_is_hidden")),
                "unhidden_count": sum(1 for r in normalized if not r.get("_is_hidden")),
                "is_mock": False
            }, shown_tabs)

        # Without the tab list, hidden rows show as shown and September's leads are missing. A failed
        # read, such as Google's limit of 60 a minute, must not keep that for every load until the cache expires.
        return data, has_tab_list
        
    except Exception as api_err:
        print(f"Sheets API fetch failed: {api_err}. Trying public CSV export fallback...")
        tab_error = _public_csv_tab_error(sheet_url, range_name)
        if tab_error:
            raise RuntimeError(tab_error)
        try:
            data = _apply_local_overrides(_fetch_public_csv(sheet_url))
            # Set after local changes are applied: the row numbers are the link's own, which local changes can't be matched to.
            for row in data["rows"]:
                row["_sheet_tab"] = range_name
            return data, True
        except Exception as csv_err:
            print(f"Public CSV fallback failed: {csv_err}")
            raise RuntimeError(
                "This Google Sheet is private or requires authorization. "
                "To link it: Click 'Sign in with Google' in the Admin Panel to authorize, or set Share to 'Anyone with the link' as 'Viewer' in Google Sheets."
            )

def fetch_leads_to_show(sheet_url: str, range_name: str, bypass_cache: bool = False) -> dict:
    """The data for screens."""
    data = fetch_sheet_data(sheet_url, range_name, bypass_cache=bypass_cache)
    return {**data, "rows": [_for_screens(row) for row in data["rows"]]}

import json as _json_mod

def _get_overrides_path() -> str:
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    data_dir = os.environ.get("DATA_DIR", base_dir)
    try:
        os.makedirs(data_dir, exist_ok=True)
    except Exception:
        pass
    target = os.path.join(data_dir, "local_overrides.json")
    if data_dir != base_dir and not os.path.exists(target):
        src = os.path.join(base_dir, "local_overrides.json")
        if os.path.exists(src):
            try:
                import shutil
                shutil.copy2(src, target)
            except Exception:
                pass
    return target

def _is_sept_tab(tab: str) -> bool:
    return "active leads from sept" in tab.lower()

def _tab_key(tab: str) -> str:
    return "active leads from sept" if _is_sept_tab(tab) else tab.strip().lower()

def _override_key(tab: str, row_num: int) -> str:
    """Where a row's local changes are saved. Every tab has its own row 2, so the row number isn't enough."""
    if _is_sept_tab(tab) and row_num >= 10000:
        row_num -= 10000
    return f"{_tab_key(tab)}!{row_num}"

def _upgrade_overrides(overrides: dict) -> dict:
    """
    Read files from before tabs were saved. Their entries only have a row number, which means Active Leads,
    or September's tab for 10000 and up. The old version ignores the new keys.
    """
    def is_old(key):
        return str(key).isdigit()

    def tab_for(row_num):
        return "Active Leads from Sept " if row_num >= 10000 else "Active Leads"

    def new_key(key):
        return _override_key(tab_for(int(key)), int(key)) if is_old(key) else key

    updated = dict(overrides.get("updated") or {})
    deleted = list(overrides.get("deleted") or [])
    added = [dict(lead) for lead in overrides.get("added") or []]

    # Leads added by older versions had row numbers after the last sheet row, where a real lead can be now.
    # Their edits and deletes used those numbers, so move them too.
    old_numbers = {int(lead["_row_num"]) for lead in added if is_old(lead.get("_row_num"))}
    deleted_numbers = {int(key) for key in deleted if is_old(key)}
    last_added = min([overrides.get("last_added") or 0] + [
        lead["_row_num"] for lead in added if isinstance(lead.get("_row_num"), int) and lead["_row_num"] < 0
    ])
    kept = []
    for lead in added:
        number = lead.get("_row_num")
        if is_old(number) and int(number) in deleted_numbers:
            continue
        lead.setdefault("_sheet_tab", tab_for(int(number)) if is_old(number) else "Active Leads")
        if not isinstance(number, int) or number >= 0:
            lead.update({k: v for k, v in updated.get(str(number), {}).items() if not k.startswith("_")})
            last_added -= 1
            lead["_row_num"] = last_added
        kept.append(lead)

    result = {**overrides, "updated": {}, "added": kept, "last_added": last_added}
    # Old entries first, so if a row has both kinds, the newer one wins.
    for key, changes in sorted(updated.items(), key=lambda entry: not is_old(entry[0])):
        if not (is_old(key) and int(key) in old_numbers):
            result["updated"][new_key(key)] = {**result["updated"].get(new_key(key), {}), **changes}
    result["deleted"] = list(dict.fromkeys(
        new_key(key) for key in deleted if not (is_old(key) and int(key) in old_numbers)
    ))
    return result

def _load_overrides(for_saving: bool = False) -> dict:
    p = _get_overrides_path()
    if os.path.exists(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                return _upgrade_overrides(_json_mod.load(f))
        except Exception as err:
            # Saving over a file that can't be read would lose every change in it.
            if for_saving:
                raise RuntimeError(f"The saved local changes couldn't be read, so nothing was saved: {err}") from err
            print(f"Failed to read local overrides: {err}")
    return {"updated": {}, "added": [], "deleted": []}

def _save_overrides(overrides: dict):
    """Save to a new file first, so a failed save can't leave half a file."""
    p = _get_overrides_path()
    with open(f"{p}.tmp", "w", encoding="utf-8") as f:
        _json_mod.dump(overrides, f, indent=2)
    os.replace(f"{p}.tmp", p)

def _update_overrides_after_save(update):
    """Update local changes after the sheet was saved. The sheet is already right, so a failure here isn't an error."""
    try:
        overrides = _load_overrides(for_saving=True)
        before = _json_mod.dumps(overrides)
        update(overrides)
        if _json_mod.dumps(overrides) != before:
            _save_overrides(overrides)
    except Exception as err:
        print(f"Warning: Failed to update local overrides after a save: {err}")

def _clean_lead_payload(lead_data: dict) -> dict:
    return {k: str(v).strip() if v is not None else "" for k, v in lead_data.items() if not k.startswith("_")}

def _added_lead(added: dict) -> dict:
    """A lead that was added locally, as loading returns it."""
    values = _without_copies(added, [])
    lead = dict(values)
    _show_names(lead, added.get("_sheet_tab", ""))
    details = {name: value for name, value in added.items() if name.startswith("_")}
    return {**lead, **details, "_values": values}

def _find_added_lead(overrides: dict, row_num: int) -> dict:
    added = next((lead for lead in overrides.get("added", []) if lead.get("_row_num") == row_num), None)
    if not added:
        raise LeadChangedError()
    return added

def _apply_local_overrides(data: dict, tabs: tuple = ()) -> dict:
    """
    Hide leads deleted locally, and add these tabs' locally added leads and any new headings. Edits are
    already in the rows. Rows without a tab can't be matched, so they're left alone.
    """
    overrides = _load_overrides()
    deleted = set(overrides["deleted"])
    titles = {_tab_key(tab): tab for tab in tabs}

    headers = list(data.get("headers", []))
    final_rows = []
    changed_names = []
    for r in data.get("rows", []):
        row_copy = dict(r)
        if r.get("_sheet_tab"):
            key = _override_key(r["_sheet_tab"], r["_row_num"])
            if key in deleted:
                continue
            changed_names.extend(_without_copies(overrides["updated"].get(key, {}), headers))
        final_rows.append(row_copy)

    for added in overrides["added"]:
        title = titles.get(_tab_key(added["_sheet_tab"]))
        if title:
            lead = {**_added_lead(added), "_sheet_tab": title}
            final_rows.append(lead)
            changed_names.extend(lead["_values"])

    for name in changed_names:
        if not name.startswith("_") and not any(n in headers for n in _names_for(name)):
            headers.append(name)
    for row_copy in final_rows:
        for h in headers:
            row_copy.setdefault(h, "")

    hidden_count = sum(1 for r in final_rows if r.get("_is_hidden"))
    unhidden_count = sum(1 for r in final_rows if not r.get("_is_hidden"))
    return {
        "headers": headers,
        "rows": final_rows,
        "total": len(final_rows),
        "hidden_count": hidden_count,
        "unhidden_count": unhidden_count,
        "is_mock": data.get("is_mock", False)
    }

def _sync_lead_append(service, sheet_id: str, target_tab: str, clean_data: dict):
    """Appends a lead row to target_tab for dual-entry sync (Active Leads <-> PR Leads)."""
    try:
        result = service.spreadsheets().values().get(spreadsheetId=sheet_id, range=f"'{target_tab}'!A1:ZZ1").execute()
        vals = result.get("values", [])
        if not vals:
            return
        headers = [h.strip() for h in vals[0]]
        if len(headers) > 1 and headers[0] == "" and headers[1].lower() == "company":
            headers[0] = "Date"
        deduped = _deduplicate_headers(headers)

        row_vals = _row_values(deduped, clean_data)

        existing_res = service.spreadsheets().values().get(
            spreadsheetId=sheet_id,
            range=f"'{target_tab}'!A:B"
        ).execute()
        existing_rows = existing_res.get("values", [])
        next_row = max(len(existing_rows) + 1, 2)
        last_col = _get_column_letter(len(row_vals))

        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range=f"'{target_tab}'!A{next_row}:{last_col}{next_row}",
            valueInputOption="USER_ENTERED",
            body={"values": [row_vals]}
        ).execute()
    except Exception as err:
        print(f"Warning: Failed to sync append to '{target_tab}': {err}")

def _add_missing_columns(service, sheet_id: str, tab: str, values: list, fields: dict) -> tuple:
    """
    Add headings for new fields, like tender details. Returns the tab's columns, and the error if that failed.
    A column is None if it has cells but no heading. If a value that must not be lost has no column, this
    raises the error. Otherwise, the rest would be saved and the user would be told it all was.
    """
    add_if_missing = _add_if_missing_for(tab)
    columns = _tab_columns(values[0])
    new = list(dict.fromkeys(
        _names_for(field)[0] for field, value in fields.items()
        if value and field != "Lead ID" and not _columns_for(field, columns)
        and (field not in _ALIASES or _names_for(field)[0] in add_if_missing)
    ))
    if not new:
        return columns, None
    # Some rows have notes to the right of the last heading. A new heading there would turn them into lead data.
    first_free = max(len(row) for row in values)
    try:
        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range=f"'{tab}'!{_get_column_letter(first_free + 1)}1",
            valueInputOption="USER_ENTERED",
            body={"values": [new]}
        ).execute()
    except Exception as err:
        if add_if_missing.intersection(new):
            if isinstance(err, HttpError) and err.resp.status == 403:
                raise  # View-only access, so the caller saves locally
            raise RuntimeError(f"A column for {', '.join(new)} couldn't be added, so nothing was saved: {err}") from err
        print(f"Failed to add columns {new} to '{tab}': {err}")
        return columns, err
    return columns + [None] * (first_free - len(columns)) + new, None

def _fields_without_a_column(fields: dict, columns: list, tab: str) -> list:
    """Known fields with a value that this tab has no column for, and that _add_missing_columns never
    creates one for (e.g. Cog POC, or Stage outside "Govt Tender"). Any other field already has its own
    handling there (best effort, an error, or a local save on view-only access), and a blank value loses
    nothing."""
    add_if_missing = _add_if_missing_for(tab)
    return [
        name for name, value in fields.items()
        if value and name != "Lead ID" and name in _ALIASES
        and _names_for(name)[0] not in add_if_missing and not _columns_for(name, columns)
    ]

_save_lock = threading.Lock()

def _one_save_at_a_time(save):
    """Requests run at the same time, so another save could move a row after its version was checked."""
    @functools.wraps(save)
    def locked(*args, **kwargs):
        with _save_lock:
            return save(*args, **kwargs)
    return locked

def _lead_in_row(columns: list, cells: list, tab: str, row_num: int, is_sept: bool) -> Optional[dict]:
    """A row's lead as loading returns it, including any local changes."""
    changes = _load_overrides()["updated"].get(_override_key(tab, row_num))
    if is_sept:
        return _sept_lead_from_row(columns, cells, row_num, changes)
    return _lead_from_row(columns, cells, tab, changes)

def _find_row(service, sheet_url: str, range_name: str, row_num: int, row_version: str, tab_required: bool) -> dict:
    """
    Read a lead's row again and check that it's still the version the user was shown.

    Row numbers change whenever someone inserts, deletes or sorts rows in the sheet, so a row number alone
    can point to a different lead. Call this just before writing.
    """
    sheet_id = _extract_sheet_id(sheet_url)
    metadata = service.spreadsheets().get(
        spreadsheetId=sheet_id,
        fields="sheets.properties(title,sheetId)"
    ).execute()
    tabs = [s.get("properties", {}) for s in metadata.get("sheets", [])]

    tab = next((t for t in tabs if range_name and t.get("title", "").strip().lower() == range_name.strip().lower()), None)
    if not tab and tab_required:
        raise TabNotFoundError(range_name)
    is_sept = row_num >= 10000
    if is_sept:
        tab = next((t for t in tabs if _is_sept_tab(t.get("title", ""))), None)
        row_num -= 10000
    elif not tab:
        gid = _extract_gid(sheet_url)
        tab = next((t for t in tabs if str(t.get("sheetId")) == gid), tabs[0] if tabs else None)
    if not tab:
        raise LeadChangedError()

    values = service.spreadsheets().values().get(
        spreadsheetId=sheet_id,
        range=f"'{tab['title']}'",
        valueRenderOption="FORMATTED_VALUE"
    ).execute().get("values", [])
    # Row 1 is the headings.
    cells = values[row_num - 1] if 2 <= row_num <= len(values) else []
    if not cells or _row_version(cells) != row_version:
        raise LeadChangedError()
    columns = _tab_columns(values[0])
    lead = _lead_in_row(columns, cells, tab["title"], row_num, is_sept)
    if not lead:
        raise LeadChangedError()
    return {
        "sheet_id": sheet_id,
        "tab": tab["title"],
        "tab_id": tab.get("sheetId", 0),
        "tabs": [t.get("title", "") for t in tabs],
        "tab_ids": {t.get("title", ""): t.get("sheetId", 0) for t in tabs},
        "row": row_num,
        "is_sept": is_sept,
        "values": values,
        "cells": cells,
        "lead": lead,
    }

def _read_row(service, found: dict, render_option: str = "FORMATTED_VALUE") -> list:
    return service.spreadsheets().values().get(
        spreadsheetId=found["sheet_id"],
        range=f"'{found['tab']}'!A{found['row']}:ZZ{found['row']}",
        valueRenderOption=render_option
    ).execute().get("values", [[]])[0]

def _check_row_again(service, found: dict):
    """Use this if another request was made after the row was checked, because that gave the row time to move."""
    try:
        cells = _read_row(service, found)
    except HttpError as err:
        # Only a refused write means view-only access. If the row can't be read, nothing can be saved, even locally.
        raise RuntimeError(str(err)) from err
    if _row_version(cells) != _row_version(found["cells"]):
        raise LeadChangedError()

def _has_one_value(name: str, columns: list, values: dict) -> bool:
    """Whether none of a group's columns hold different values."""
    held = [values[column] for column in _columns_for(name, columns) if values.get(column)]
    return all(_is_same(name, value, held[0], from_form=False) for value in held)

def _column_changes(edits: dict, old_values: dict, columns: list, values: dict, one_value: dict) -> dict:
    """
    {column: new value} for a row that holds these values.

    The user only sees one value in a group. If the group holds different values, only columns with the old
    value change. If several follow-up dates were edited, each column gets its own change.

    `one_value` is from the row the user edited. Syncing uses it too, because another tab can
    hold a value from a column they didn't edit.
    """
    changes, own = {}, {}
    for name, value in _by_priority(edits):
        group = _columns_for(name, columns)
        if not (one_value[name] and _has_one_value(name, columns, values)):
            group = [c for c in group if values.get(c) and _is_same(name, values[c], old_values[name], from_form=False)]
        changes.update(dict.fromkeys(group, value))
        if name in group and _names_for(name)[0] == "Follow up date":
            own[name] = value
    return {**changes, **own}

def _local_changes(values: dict, edits: dict, is_sept: bool = False) -> dict:
    """What to save locally, using the same rules as the sheet. A field without a column uses its group's first name."""
    columns = list(values)
    new = {_names_for(name)[0]: value for name, value in _by_priority(edits) if not _columns_for(name, columns)}
    old_values = {name: values.get(_source(name, values, is_sept), "") for name in edits}
    one_value = {name: _has_one_value(name, columns, values) for name in edits}
    return {**new, **_column_changes(edits, old_values, columns, values, one_value)}

def _cells_to_write(row: dict, columns: list, edits: dict, old_values: dict, one_value: dict) -> dict:
    """{column number: new value}, without cells that already have it."""
    # If two columns have the same name, the lead shows the last one.
    numbers = {name: number for number, name in enumerate(columns)}
    values = {name: str(cell).strip() for name, cell in zip(columns, row["cells"])}
    changes = _column_changes(edits, old_values, columns, values, one_value)
    return {numbers[name]: value for name, value in changes.items() if not _is_same(name, value, values.get(name, ""))}

def _write_cells(service, found: dict, values: dict) -> dict:
    """
    Write {column number: value} to the lead's row, and nothing else.

    A lead has values that aren't in its row, like calculated stages and text in place of formulas.
    Writing cells the user didn't change would save those over the real ones.
    """
    return service.spreadsheets().values().batchUpdate(
        spreadsheetId=found["sheet_id"],
        body={
            "valueInputOption": "USER_ENTERED",
            "includeValuesInResponse": True,
            "responseValueRenderOption": "FORMATTED_VALUE",
            "data": [
                {"range": f"'{found['tab']}'!{_get_column_letter(column + 1)}{found['row']}", "values": [[value]]}
                for column, value in values.items()
            ],
        }
    ).execute()

def _after_save(service, found: dict, written: dict, saved: dict) -> tuple:
    """
    The row's new version and its cells. The version is None if anything but the save and its formulas
    changed the row. Then the cells only include our save. `saved` is Google's reply, which has each
    written cell as Sheets now shows it.

    The user sees these cells, and a later save can use this version. If either included someone else's
    change, or another lead that had moved into this row, that save could overwrite it.
    """
    expected = list(found["cells"])
    for column, value in written.items():
        expected += [""] * (column + 1 - len(expected))
        expected[column] = value
    try:
        for column, reply in zip(written, saved["responses"]):
            expected[column] = reply["updatedData"].get("values", [[""]])[0][0]
        cells = _read_row(service, found)
        if _row_version(cells) != _row_version(expected):
            row = zip_longest(cells, expected, _read_row(service, found, "FORMULA"), fillvalue="")
            if any(cell != old and not str(formula).startswith("=") for cell, old, formula in row):
                return None, expected
        return _row_version(cells), cells
    except Exception as err:
        print(f"Saved, but failed to read the row's new version: {err}")
        return None, expected

def _is_pr(requirement: str) -> bool:
    return bool(re.search(r'\bPR\b', requirement, re.IGNORECASE))

def _pr_leads(values: list, tab: str) -> dict:
    """A tab's PR leads as {row number: lead}, from the sheet only. Every lead on PR Leads is a PR lead,
    whatever its Requirement says (it can hold other values, e.g. "Video Production")."""
    columns = _tab_columns(values[0]) if values else []
    leads = {number: _lead_from_row(columns, cells, tab) for number, cells in enumerate(values[1:], start=2)}
    every_lead = tab.strip().lower() == "pr leads"
    return {
        number: lead for number, lead in leads.items()
        if lead and (every_lead or _is_pr(lead.get("Requirement", "")))
    }

def _is_pr_lead(found: dict) -> bool:
    """Whether this row is a PR lead on Active Leads or PR Leads, which can have a copy on the other tab."""
    tab = found["tab"].strip().lower()
    return tab in ("active leads", "pr leads") and found["row"] in _pr_leads(found["values"], found["tab"])

def _can_sync(found: dict, fields: dict) -> bool:
    """Whether this is a PR lead, before and after the save, with changes to copy to the other tab."""
    stays_pr = found["tab"].strip().lower() == "pr leads" or _is_pr(fields.get("Requirement", "PR"))
    return stays_pr and bool(set(fields) - {"Requirement"}) and _is_pr_lead(found)

def _find_same_pr_lead(service, found: dict) -> Optional[dict]:
    """
    The row for this PR lead on the other tab, Active Leads or PR Leads, or None if that isn't certain.

    Nothing links the two rows, and a company can have several deals, some not for PR. So the company must
    match, and if either tab has more than one such PR lead, the date must also match exactly one on each tab.
    Call this before saving, because the save can change the company or date.
    """
    try:
        other_name = {"active leads": "pr leads", "pr leads": "active leads"}.get(found["tab"].strip().lower())
        tab = next((title for title in found["tabs"] if title.strip().lower() == other_name), None)
        own = _pr_leads(found["values"], found["tab"])
        if not tab:
            return None
        company = _group_value(own[found["row"]], "Company").lower()
        date = parse_date(own[found["row"]]["Date"])
        if not company:
            return None

        values = service.spreadsheets().values().get(
            spreadsheetId=found["sheet_id"],
            range=f"'{tab}'",
            valueRenderOption="FORMATTED_VALUE"
        ).execute().get("values", [])
        matches = [
            {number: lead for number, lead in leads.items() if _group_value(lead, "Company").lower() == company}
            for leads in (own, _pr_leads(values, tab))
        ]
        if any(len(leads) > 1 for leads in matches):
            matches = [
                [number for number, lead in leads.items() if date and parse_date(lead["Date"]) == date]
                for leads in matches
            ]
        if any(len(rows) != 1 for rows in matches):
            return None
        [row] = matches[1]
        return {
            "sheet_id": found["sheet_id"], "tab": tab, "tab_id": found["tab_ids"][tab], "row": row,
            "values": values, "cells": values[row - 1],
        }
    except Exception as err:
        print(f"Warning: Failed to find the same PR lead on the other tab: {err}")
        return None

def _sync_pr_lead(service, other: dict, fields: dict, old_values: dict, one_value: dict):
    """Copy the user's changes to the same PR lead on the other tab. The main save is already done."""
    try:
        # Each tab describes the work in its own way.
        fields = {field: value for field, value in fields.items() if field != "Requirement"}
        cells = _cells_to_write(other, _tab_columns(other["values"][0]), fields, old_values, one_value)
        if cells and _row_version(_read_row(service, other)) == _row_version(other["cells"]):
            _write_cells(service, other, cells)
    except Exception as err:
        print(f"Warning: Failed to sync update to '{other['tab']}': {err}")

def _delete_row(service, found: dict):
    # Excel rows are 1-indexed, start/end indices in deleteDimension are 0-indexed.
    body = {
        "requests": [
            {
                "deleteDimension": {
                    "range": {
                        "sheetId": found["tab_id"],
                        "dimension": "ROWS",
                        "startIndex": found["row"] - 1,
                        "endIndex": found["row"]
                    }
                }
            }
        ]
    }
    service.spreadsheets().batchUpdate(
        spreadsheetId=found["sheet_id"],
        body=body
    ).execute()

    def move_up(overrides):
        """The rows below the deleted one moved up, so their local changes must too."""
        def moved(key):
            tab, _, number = key.rpartition("!")
            if tab != _tab_key(found["tab"]) or int(number) < found["row"]:
                return key
            return f"{tab}!{int(number) - 1}" if int(number) > found["row"] else None

        overrides["updated"] = {moved(key): v for key, v in overrides["updated"].items() if moved(key)}
        overrides["deleted"] = [moved(key) for key in overrides["deleted"] if moved(key)]

    _update_overrides_after_save(move_up)

def _dates_agree(found: dict, other: dict) -> bool:
    """Whether two PR leads have the same date, or one of them has no date."""
    days = [parse_date(_pr_leads(row["values"], row["tab"])[row["row"]]["Date"]) for row in (found, other)]
    return not all(days) or days[0] == days[1]

def _delete_same_pr_lead(service, other: dict):
    """Delete the same PR lead from the other tab if its row hasn't changed. The main delete is already done."""
    try:
        if _row_version(_read_row(service, other)) == _row_version(other["cells"]):
            _delete_row(service, other)
    except Exception as err:
        print(f"Warning: Failed to delete the same lead from '{other['tab']}': {err}")

@_one_save_at_a_time
def append_lead_row(sheet_url: str, range_name: str, lead_data: dict, tab_required: bool = False) -> dict:
    """
    Appends a new lead row to the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache.
    Without `tab_required`, a missing tab means the main one. With it, nothing is added, as a tender must not
    end up in Active Leads. The local database has no tabs.
    """
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        if tab_required:
            raise TabNotFoundError(range_name)
        from app.services import leads_service
        return leads_service.add_lead(lead_data)
    
    clean_data = _clean_lead_payload(lead_data)
    clean_data.pop("Lead ID", None)

    service = _get_service()
    sheet_id = _extract_sheet_id(sheet_url)
    gid = _extract_gid(sheet_url)

    metadata = service.spreadsheets().get(spreadsheetId=sheet_id).execute()
    sheets = metadata.get("sheets", [])
    target_title = None
    if range_name:
        for s in sheets:
            props = s.get("properties", {})
            if props.get("title", "").strip().lower() == range_name.strip().lower():
                target_title = props.get("title")
                break
    if not target_title and tab_required:
        raise TabNotFoundError(range_name)
    if not target_title and gid:
        for s in sheets:
            props = s.get("properties", {})
            if str(props.get("sheetId")) == str(gid):
                target_title = props.get("title")
                break
    if not target_title and sheets:
        target_title = sheets[0].get("properties", {}).get("title")
    final_range = target_title if target_title else (range_name or "Active Leads")

    values = service.spreadsheets().values().get(spreadsheetId=sheet_id, range=f"'{final_range}'").execute().get("values", [])
    if not values:
        raise ValueError("Target sheet headers could not be found.")

    # 3. Find the EXACT next row number in the sheet using Column A & B
    # This guarantees the row is written starting at column A (no column-shifting bugs)
    existing_res = service.spreadsheets().values().get(
        spreadsheetId=sheet_id,
        range=f"'{final_range}'!A:B"
    ).execute()
    existing_rows = existing_res.get("values", [])
    next_row_num = max(len(existing_rows) + 1, 2)

    try:
        columns, _ = _add_missing_columns(service, sheet_id, final_range, values, _merge_aliases(clean_data))

        # Same check as update_lead_row: a known field with no column here, and no auto-add policy
        # of its own, would otherwise be silently dropped while the add still reports success.
        no_column = _fields_without_a_column(clean_data, columns, final_range)
        if no_column:
            raise RuntimeError(
                f"This tab has no column for {', '.join(no_column)}, so nothing was saved."
            )

        row_values = _row_values(columns, clean_data)

        last_col_letter = _get_column_letter(len(row_values))
        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range=f"'{final_range}'!A{next_row_num}:{last_col_letter}{next_row_num}",
            valueInputOption="USER_ENTERED",
            body={"values": [row_values]}
        ).execute()

        # Dual-entry sync between Active Leads and PR Leads
        is_pr_req = _is_pr(clean_data.get("Requirement", ""))
        
        if final_range.strip().lower() == "active leads" and is_pr_req:
            pr_payload = dict(clean_data)
            pr_payload["Requirement"] = "PR"
            _sync_lead_append(service, sheet_id, "PR Leads", pr_payload)
        elif final_range.strip().lower() == "pr leads":
            active_payload = dict(clean_data)
            active_payload["Requirement"] = "PR"
            _sync_lead_append(service, sheet_id, "Active Leads", active_payload)
        
        _forget_reads()
        return {"ok": True, "row_num": next_row_num}
    except HttpError as e:
        if e.resp.status == 403:
            overrides = _load_overrides(for_saving=True)
            # Sheet rows are positive. A number is never reused, so old copies and notes can't end up on a new lead.
            overrides["last_added"] = overrides.get("last_added", 0) - 1
            new_row = {**clean_data, "_row_num": overrides["last_added"], "_sheet_tab": final_range}
            overrides.setdefault("added", []).append(new_row)
            _save_overrides(overrides)
            _forget_reads()
            return {"ok": True, "local_fallback": True}
        raise e

def _company(lead: dict) -> str:
    return _group_value(_for_screens(lead), "Company").strip()

def _notes_key(lead: Optional[dict], tab: str, row_num: int) -> str:
    """What a lead's notes are filed under: its company, or its tab and row number if it has none."""
    return _company(lead or {}) or f"{tab}:{row_num}"

def _carry_notes(old_lead: Optional[dict], new_lead: Optional[dict], tab: str, row_num: int):
    """
    Notes are filed under the company name, so a lead whose company changed gets copies of them under the
    new name. The old name keeps its own, as another lead may use it. The lead is already saved, so a
    failure here must not look like a failed save: a retry would be refused as a changed row.
    """
    old, new = _notes_key(old_lead, tab, row_num), _notes_key(new_lead, tab, row_num)
    if old == new:
        return
    try:
        from app.services import conversation_service
        conversation_service.carry_notes(old, new, move=not _company(old_lead or {}))
    except Exception:
        logging.getLogger(__name__).error("Conversation notes could not be carried over after a save")

@_one_save_at_a_time
def update_lead_row(sheet_url: str, range_name: str, row_num: int, lead_data: dict, tab_required: bool = False) -> dict:
    """Updates a specific row index in the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache."""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        before = next((r for r in leads_service.get_all_leads()["rows"] if r.get("_row_num") == row_num), None)
        res = leads_service.update_lead(row_num, lead_data)
        _carry_notes(before, {**(before or {}), **lead_data}, "", row_num)
        return res

    submitted = _clean_lead_payload(lead_data)
    if row_num < 0:
        overrides = _load_overrides(for_saving=True)
        added = _find_added_lead(overrides, row_num)
        lead = _added_lead(added)
        added.update(_local_changes(lead["_values"], _changed_fields(_for_screens(lead), submitted)))
        _save_overrides(overrides)
        _forget_reads()
        shown = {name: value for name, value in _for_screens(_added_lead(added)).items() if not name.startswith("_")}
        _carry_notes(lead, _added_lead(added), added.get("_sheet_tab", ""), row_num)
        return {"ok": True, "local_fallback": True, "lead": shown}

    row_version = lead_data.get("_row_version")
    # While the sheet is down, leads from the local database are shown. Their IDs aren't sheet rows.
    if not row_version:
        raise LeadChangedError()

    service = _get_service()
    found = _find_row(service, sheet_url, range_name, row_num, row_version, tab_required)
    lead = found["lead"]
    fields = _changed_fields(_for_screens(lead), submitted)
    own_columns = _tab_columns(found["values"][0])
    own_values = {name: str(cell).strip() for name, cell in zip(own_columns, found["cells"])}
    old_values = {name: own_values.get(_source(name, own_values, found["is_sept"]), "") for name in fields}
    one_value = {name: _has_one_value(name, own_columns, own_values) for name in fields}
    same_lead = None
    if _can_sync(found, fields):
        same_lead = _find_same_pr_lead(service, found)
        _check_row_again(service, found)

    try:
        sheet_id = found["sheet_id"]
        final_range = found["tab"]
        columns, columns_error = _add_missing_columns(service, sheet_id, final_range, found["values"], fields)

        # A field already in _ALIASES but not in _ADD_IF_MISSING (e.g. Cog POC) is never auto-created
        # by _add_missing_columns above, so if this tab has none of its names as a column, every other
        # helper (_column_changes, _cells_to_write) just resolves it to no cells and says nothing - the
        # edit would silently vanish while the caller's optimistic update still shows it as saved.
        no_column = _fields_without_a_column(fields, columns, final_range)
        if no_column:
            raise RuntimeError(
                f"This tab has no column for {', '.join(no_column)}, so nothing was saved."
            )

        cells = _cells_to_write(found, columns, fields, old_values, one_value)
        if columns_error and not cells:
            raise columns_error
        new_version, new_cells = row_version, found["cells"]
        if cells:
            if len(columns) > len(found["values"][0]):
                _check_row_again(service, found)
            saved = _write_cells(service, found, cells)
            new_version, new_cells = _after_save(service, found, cells, saved)
            if same_lead:
                _sync_pr_lead(service, same_lead, fields, old_values, one_value)

        def forget_old_values(overrides):
            """The sheet now has the newer value, which an old local one would hide."""
            key = _override_key(final_range, found["row"])
            if key in overrides["updated"]:
                changed = {
                    **_local_changes(lead["_values"], fields, found["is_sept"]),
                    **_column_changes(fields, old_values, columns, own_values, one_value),
                }
                stored = {name for name, value in changed.items() if _columns_for(name, columns) or not value}
                local = _without_copies(overrides["updated"][key], own_columns)
                overrides["updated"][key] = {name: value for name, value in local.items() if name not in stored}

        _update_overrides_after_save(forget_old_values)
        _forget_reads()
        headings = found["values"][0] + [name or "" for name in columns[len(found["values"][0]):]]
        saved_lead = _lead_in_row(_tab_columns(headings), new_cells, final_range, found["row"], found["is_sept"])
        _carry_notes(lead, saved_lead, final_range, row_num)
        return {"ok": True, "row_version": new_version, "lead": saved_lead and _for_screens(saved_lead)}
    except HttpError as e:
        if e.resp.status == 403:
            overrides = _load_overrides(for_saving=True)
            key = _override_key(final_range, found["row"])
            overrides["updated"][key] = {
                **_without_copies(overrides["updated"].get(key, {}), own_columns),
                **_local_changes(lead["_values"], fields, found["is_sept"]),
            }
            _save_overrides(overrides)
            _forget_reads()
            saved_lead = _lead_in_row(own_columns, found["cells"], final_range, found["row"], found["is_sept"])
            _carry_notes(lead, saved_lead, final_range, row_num)
            return {"ok": True, "local_fallback": True, "row_version": row_version, "lead": _for_screens(saved_lead)}
        raise e

@_one_save_at_a_time
def delete_lead_row(
    sheet_url: str, range_name: str, row_num: int, row_version: Optional[str] = None, tab_required: bool = False
) -> dict:
    """Deletes a specific row index in the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache."""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        return leads_service.delete_lead(row_num)
    if row_num < 0:
        overrides = _load_overrides(for_saving=True)
        overrides["added"].remove(_find_added_lead(overrides, row_num))
        _save_overrides(overrides)
        _forget_reads()
        return {"ok": True, "local_fallback": True}

    if not row_version:
        raise LeadChangedError()

    service = _get_service()
    found = _find_row(service, sheet_url, range_name, row_num, row_version, tab_required)
    # Adding a PR lead puts it on both PR Leads and Active Leads, so deleting only one row would leave the lead
    # in the CRM. Reading the other tab gives this row time to move, so it's checked again.
    same_lead = None
    if _is_pr_lead(found):
        same_lead = _find_same_pr_lead(service, found)
        # A wrong match is only edited by a sync, but a deleted lead is gone, so dates that differ mean two deals.
        if same_lead and not _dates_agree(found, same_lead):
            same_lead = None
        _check_row_again(service, found)
    try:
        _delete_row(service, found)
        if same_lead:
            _delete_same_pr_lead(service, same_lead)
        _forget_reads()
        return {"ok": True}
    except HttpError as e:
        if e.resp.status == 403:
            overrides = _load_overrides(for_saving=True)
            key = _override_key(found["tab"], found["row"])
            if key not in overrides["deleted"]:
                overrides["deleted"].append(key)
            _save_overrides(overrides)
            _forget_reads()
            return {"ok": True, "local_fallback": True}
        raise e

