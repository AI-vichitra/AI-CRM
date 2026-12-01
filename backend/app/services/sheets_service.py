import re
import os
import datetime
import functools
import hashlib
import threading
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

def _convert_excel_serial_date(val: str) -> str:
    """Converts Excel/Google Sheets serial date integer (e.g. 46216) to DD-MM-YY string."""
    if not val:
        return ""
    s = str(val).strip()
    if s.isdigit() and 30000 <= int(s) <= 65000:
        d = datetime.date(1899, 12, 30) + datetime.timedelta(days=int(s))
        return d.strftime("%d-%m-%y")
    return s

MOCK_HEADERS = ["No.", "Campaign", "Visitors", "Contacts", "Companies", "Leads", "Value"]
MOCK_ROWS = [
    {"No.": "1", "Campaign": "ROQ\nSearch/brand", "Visitors": "1,181", "Contacts": "217", "Companies": "150", "Leads": "28.9", "Value": "$78.29"},
    {"No.": "2", "Campaign": "Website Ads\nRetargeting", "Visitors": "998", "Contacts": "182", "Companies": "121", "Leads": "20.1", "Value": "$63.21"},
    {"No.": "3", "Campaign": "Demo\nRequest", "Visitors": "891", "Contacts": "145", "Companies": "81", "Leads": "14.2", "Value": "$48.39"},
    {"No.": "4", "Campaign": "Global\nTool", "Visitors": "541", "Contacts": "98", "Companies": "67", "Leads": "10.7", "Value": "$35.71"}
]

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
    
    # Normalize rows to match header length and filter out empty rows/headers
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

def _is_changed(name: str, value: str, lead: dict) -> bool:
    """Whether a saved value is different from what the user was shown."""
    shown = lead.get(name, "")
    if value == shown:
        return False
    heading = name.lower()
    # "Updates" contains "date", but those columns are for notes.
    is_date = any(word in heading for word in ("date", "deadline", "due", "follow up", "follow-up")) and "update" not in heading
    # Forms send dates as YYYY-MM-DD and leave out the time.
    same_day = is_date and parse_date(value) is not None and parse_date(value) == parse_date(shown)
    return not same_day or (":" in value and ":" in shown)

def _lead_from_row(columns: list, cells: list, tab: str) -> Optional[dict]:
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
    deadline_val = row_dict.get("Deadline") or row_dict.get("deadline") or row_dict.get("Due Date") or row_dict.get("Due") or ""
    row_dict["Deadline"] = deadline_val
    row_dict["deadline"] = deadline_val

    follow_val = row_dict.get("Follow up date") or row_dict.get("Follow Up Date") or row_dict.get("follow up date") or ""
    row_dict["Follow up date"] = follow_val

    ret_cost = row_dict.get("Retainer cost") or row_dict.get("Retainer Cost") or ""
    row_dict["Retainer cost"] = ret_cost
    row_dict["Retainer Cost"] = ret_cost

    rev_est = row_dict.get("Revenue Estimations") or row_dict.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)") or row_dict.get("Revenue Estimation") or ""
    row_dict["Revenue Estimations"] = rev_est
    row_dict["Revenue Estimation (In INR) (Oct 26 - Mar 27)"] = rev_est

    poc_name = row_dict.get("Name") or row_dict.get("POC Name") or ""
    row_dict["Name"] = poc_name
    row_dict["POC Name"] = poc_name

    phone_val = row_dict.get("Phone") or row_dict.get("Contact No.") or ""
    row_dict["Phone"] = phone_val
    row_dict["Contact No."] = phone_val

    email_val = row_dict.get("Email") or row_dict.get("Email Id") or ""
    row_dict["Email"] = email_val
    row_dict["Email Id"] = email_val

    source_val = row_dict.get("Source") or row_dict.get("Lead Source") or ""
    row_dict["Source"] = source_val
    row_dict["Lead Source"] = source_val

    # If Date column is at index 0 or unnamed
    date_val = row_dict.get("Date") or row_dict.get("Date (1)") or row_dict.get("Unnamed") or ""
    row_dict["Date"] = date_val

    # If fetching PR Leads, strictly mask Requirement to 'PR'
    if tab.strip().lower() == "pr leads":
        row_dict["Requirement"] = "PR"

    return row_dict

def _sept_lead_from_row(columns: list, cells: list, row_num: int) -> Optional[dict]:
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

    s_no = s_dict.get("S. No.") or str(row_num - 1)
    remarks = s_dict.get("Remarks /Updates") or ""
    req = s_dict.get("Requirement") or ""
    # In 'Active Leads from Sept ':
    # - 'Lead' column specifies the qualification / status (e.g. Won, Warm, Cold, Discovery, Hot)
    # - 'Lead Status' column specifies the pipeline stage (e.g. Won, Proposal Sent, Lost, In Conversation, Contacted)
    st = (s_dict.get("Lead") or s_dict.get("Status") or "").strip()
    raw_lead_status = (s_dict.get("Lead Status") or s_dict.get("Stage") or "").strip()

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
            derived = _derive_sept_stage(remarks, req, st, fallback="Contacted")
            stage = derived
        else:
            stage = raw_lead_status
    else:
        stage = _derive_sept_stage(remarks, req, st, fallback=(st if st == "Won" else "Discovery"))

    # If either Lead or Lead Status is Won, unify both Status and Stage to Won
    if st.lower() in ["won", "closed won"] or raw_lead_status.lower() in ["won", "closed won"]:
        st = "Won"
        stage = "Won"
    elif st.lower() in ["lost", "closed lost", "dead"] or raw_lead_status.lower() in ["lost", "closed lost", "dead"]:
        if not st or st == "Discovery":
            st = "Cold"
        stage = "Lost"

    rev_est = (
        s_dict.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)")
        or s_dict.get("Revenue Estimations")
        or s_dict.get("Revenue Estimation")
        or ""
    )
    ret_cost = (
        s_dict.get("Retainer Cost")
        or s_dict.get("Retainer cost")
        or ""
    )

    # Keep the sheet's exact columns, and add the CRM's names for them
    s_dict.update({
        "Date": s_dict.get("Date") or "",
        "Company": s_dict.get("Company") or "",
        "Requirement": req,
        "Status": st,
        "Stage": stage,
        "Lead": st,
        "Lead Status": stage,
        "Cog POC": s_dict.get("Cog POC") or "",
        "Source": s_dict.get("Lead Source") or "",
        "Lead Source": s_dict.get("Lead Source") or "",
        "Name": s_dict.get("POC Name") or "",
        "POC Name": s_dict.get("POC Name") or "",
        "Phone": s_dict.get("Contact No.") or "",
        "Contact No.": s_dict.get("Contact No.") or "",
        "Email": s_dict.get("Email Id") or "",
        "Email Id": s_dict.get("Email Id") or "",
        "Last Update": remarks,
        "Remarks /Updates": remarks,
        "Revenue Estimations": rev_est,
        "Revenue Estimation (In INR) (Oct 26 - Mar 27)": rev_est,
        "Retainer cost": ret_cost,
        "Retainer Cost": ret_cost,
        "S. No.": str(s_no)
    })
    return s_dict

def fetch_sheet_data(sheet_url: str, range_name: str = "Sheet1", bypass_cache: bool = False) -> dict:
    """Returns { headers: [...], rows: [[...], ...], total: int }"""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        return leads_service.get_all_leads()

    cache_key = f"{sheet_url}:{range_name}"
    if not bypass_cache and cache_key in _cache:
        return _cache[cache_key]

    # Try Google Sheets API v4 first
    try:
        sheet_id = _extract_sheet_id(sheet_url)
        gid = _extract_gid(sheet_url)
        service = _get_service()

        # 1. Fetch spreadsheet metadata to discover sheet tabs
        sheet_title_map = {}
        first_sheet_title = range_name
        sept_tab_title = None
        try:
            metadata = service.spreadsheets().get(
                spreadsheetId=sheet_id,
                fields="sheets.properties(title,sheetId)"
            ).execute()
            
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
            
            # Match requested range_name against existing sheet titles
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
        except Exception as meta_err:
            if "does not have permission" in str(meta_err).lower() or "403" in str(meta_err):
                raise meta_err
            print(f"Failed to fetch sheet metadata (falling back to range '{range_name}'): {meta_err}")
            final_range = range_name

        # 2. Fetch row visibility metadata (hiddenByUser, hiddenByFilter)
        row_metadata_list = []
        try:
            meta_res = service.spreadsheets().get(
                spreadsheetId=sheet_id,
                ranges=[final_range],
                fields="sheets.data.rowMetadata(hiddenByFilter,hiddenByUser)"
            ).execute()
            sheets_data = meta_res.get("sheets", [])
            if sheets_data and sheets_data[0].get("data") and sheets_data[0]["data"][0].get("rowMetadata"):
                row_metadata_list = sheets_data[0]["data"][0]["rowMetadata"]
        except Exception as meta_err:
            if "does not have permission" in str(meta_err).lower() or "403" in str(meta_err):
                raise meta_err
            print(f"Failed to fetch row visibility metadata: {meta_err}")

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

        values = result.get("values", [])
        if not values:
            data = {"headers": [], "rows": [], "total": 0, "is_mock": False}
        else:
            deduped_raw_headers = _tab_columns(values[0])
            headers = [h for h in deduped_raw_headers if h != "Lead ID"]
            
            rows = values[1:]
            normalized = []
            for idx, row in enumerate(rows):
                # Data row is at index idx + 1 in the spreadsheet grid (row 1 is headers)
                grid_row_idx = idx + 1
                row_dict = _lead_from_row(deduped_raw_headers, row, final_range)
                if row_dict is None:
                    continue
                row_dict["_row_num"] = grid_row_idx + 1
                row_dict["_sheet_tab"] = final_range
                row_dict["_row_version"] = _row_version(row)

                # Detect if row is hidden or collapsed in Google Sheet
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
                            lead = _sept_lead_from_row(sept_columns, s_row, s_idx + 2)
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

            data = _apply_local_overrides({
                "headers": headers, 
                "rows": normalized, 
                "total": len(normalized), 
                "hidden_count": sum(1 for r in normalized if r.get("_is_hidden")),
                "unhidden_count": sum(1 for r in normalized if not r.get("_is_hidden")),
                "is_mock": False
            })
            
        _cache[cache_key] = data
        return data
        
    except Exception as api_err:
        print(f"Sheets API fetch failed: {api_err}. Trying public CSV export fallback...")
        try:
            data = _apply_local_overrides(_fetch_public_csv(sheet_url))
            _cache[cache_key] = data
            return data
        except Exception as csv_err:
            print(f"Public CSV fallback failed: {csv_err}")
            raise RuntimeError(
                "This Google Sheet is private or requires authorization. "
                "To link it: Click 'Sign in with Google' in the Admin Panel to authorize, or set Share to 'Anyone with the link' as 'Viewer' in Google Sheets."
            )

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

def _load_overrides() -> dict:
    p = _get_overrides_path()
    if os.path.exists(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                return _json_mod.load(f)
        except Exception:
            pass
    return {"updated": {}, "added": [], "deleted": []}

def _save_overrides(overrides: dict):
    p = _get_overrides_path()
    try:
        with open(p, "w", encoding="utf-8") as f:
            _json_mod.dump(overrides, f, indent=2)
    except Exception as e:
        print(f"Failed to save local overrides: {e}")

def _clean_lead_payload(lead_data: dict) -> dict:
    return {k: str(v).strip() if v is not None else "" for k, v in lead_data.items() if not k.startswith("_")}

def _apply_local_overrides(data: dict) -> dict:
    overrides = _load_overrides()
    updated_map = overrides.get("updated", {})
    added_list = overrides.get("added", [])
    deleted_set = set(int(x) for x in overrides.get("deleted", []) if str(x).isdigit())

    headers = list(data.get("headers", []))
    rows = data.get("rows", [])

    for _, u_row in updated_map.items():
        for k in u_row.keys():
            if not k.startswith("_") and k not in headers:
                headers.append(k)
    for a_row in added_list:
        for k in a_row.keys():
            if not k.startswith("_") and k not in headers:
                headers.append(k)

    final_rows = []
    for r in rows:
        r_num = r.get("_row_num")
        if r_num in deleted_set:
            continue
        row_copy = dict(r)
        if str(r_num) in updated_map:
            for k, v in updated_map[str(r_num)].items():
                if not k.startswith("_"):
                    row_copy[k] = v
        for h in headers:
            if h not in row_copy:
                row_copy[h] = ""
        final_rows.append(row_copy)

    for a_row in added_list:
        r_num = a_row.get("_row_num")
        if r_num in deleted_set:
            continue
        row_copy = dict(a_row)
        if str(r_num) in updated_map:
            for k, v in updated_map[str(r_num)].items():
                if not k.startswith("_"):
                    row_copy[k] = v
        for h in headers:
            if h not in row_copy:
                row_copy[h] = ""
        final_rows.append(row_copy)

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

        row_vals = []
        for dh in deduped:
            val = str(clean_data.get(dh, "")).strip()
            if (dh == "" or dh.startswith("Unnamed")) and clean_data.get("Date"):
                val = str(clean_data.get("Date")).strip()
            row_vals.append(val)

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

def _sync_lead_update(service, sheet_id: str, source_tab: str, target_tab: str, clean_data: dict):
    """Syncs updated lead fields between Active Leads and PR Leads based on matching Company name."""
    try:
        comp_name = (clean_data.get("Company") or clean_data.get("Company Name") or "").strip().lower()
        if not comp_name:
            return

        target_res = service.spreadsheets().values().get(
            spreadsheetId=sheet_id,
            range=f"'{target_tab}'!A:ZZ"
        ).execute()
        target_rows = target_res.get("values", [])
        if len(target_rows) < 2:
            return

        raw_headers = [h.strip() for h in target_rows[0]]
        if len(raw_headers) > 1 and raw_headers[0] == "" and raw_headers[1].lower() == "company":
            raw_headers[0] = "Date"
        deduped = _deduplicate_headers(raw_headers)

        comp_idx = -1
        req_idx = -1
        for idx, h in enumerate(raw_headers):
            hl = h.lower().strip()
            if hl in ["company", "company name", "company/brand name"]:
                comp_idx = idx
            elif hl == "requirement":
                req_idx = idx

        if comp_idx == -1:
            return

        matching_row = -1
        for r_num, row_vals in enumerate(target_rows[1:], start=2):
            if len(row_vals) > comp_idx and row_vals[comp_idx].strip().lower() == comp_name:
                matching_row = r_num
                break

        if matching_row == -1:
            return

        sync_payload = dict(clean_data)
        if target_tab.strip().lower() == "pr leads":
            sync_payload["Requirement"] = "PR"
        elif target_tab.strip().lower() == "active leads":
            # Preserve existing rich requirement in Active Leads if not explicitly changed
            existing_row_vals = target_rows[matching_row - 1]
            if req_idx != -1 and len(existing_row_vals) > req_idx:
                existing_req = existing_row_vals[req_idx].strip()
                if existing_req:
                    sync_payload["Requirement"] = existing_req

        row_vals = []
        for dh in deduped:
            val = str(sync_payload.get(dh, "")).strip()
            if (dh == "" or dh.startswith("Unnamed")) and sync_payload.get("Date"):
                val = str(sync_payload.get("Date")).strip()
            row_vals.append(val)

        last_col = _get_column_letter(len(row_vals))
        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range=f"'{target_tab}'!A{matching_row}:{last_col}{matching_row}",
            valueInputOption="USER_ENTERED",
            body={"values": [row_vals]}
        ).execute()
    except Exception as err:
        print(f"Warning: Failed to sync update to '{target_tab}': {err}")

_save_lock = threading.Lock()

def _one_save_at_a_time(save):
    """Requests run at the same time, so another save could move a row after its version was checked."""
    @functools.wraps(save)
    def locked(*args, **kwargs):
        with _save_lock:
            return save(*args, **kwargs)
    return locked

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
        tab = next((t for t in tabs if "active leads from sept" in t.get("title", "").lower()), None)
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
    lead = _sept_lead_from_row(columns, cells, row_num) if is_sept else _lead_from_row(columns, cells, tab["title"])
    if not lead:
        raise LeadChangedError()
    lead.update(_load_overrides().get("updated", {}).get(str(row_num + 10000 if is_sept else row_num), {}))
    return {
        "sheet_id": sheet_id,
        "tab": tab["title"],
        "tab_id": tab.get("sheetId", 0),
        "row": row_num,
        "headings": values[0],
        "columns": columns,
        "cells": cells,
        "lead": lead,  # As the user was shown it, including any local changes
    }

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

def _version_after_save(service, found: dict, columns: list, saved: dict) -> Optional[str]:
    """
    The row's version after a save, or None if anything but the save and its formulas changed the row.
    `saved` is Google's reply, which has each written cell as Sheets now shows it.

    A later save can use this version without the user seeing the row again. If it included someone
    else's change, or another lead that had moved into this row, that save could overwrite it.
    """
    def read_row(render_option):
        return service.spreadsheets().values().get(
            spreadsheetId=found["sheet_id"],
            range=f"'{found['tab']}'!A{found['row']}:ZZ{found['row']}",
            valueRenderOption=render_option
        ).execute().get("values", [[]])[0]

    try:
        expected = list(found["cells"])
        for column, reply in zip(columns, saved["responses"]):
            expected += [""] * (column + 1 - len(expected))
            expected[column] = reply["updatedData"].get("values", [[""]])[0][0]
        cells = read_row("FORMATTED_VALUE")
        if _row_version(cells) != _row_version(expected):
            row = zip_longest(cells, expected, read_row("FORMULA"), fillvalue="")
            if any(cell != old and not str(formula).startswith("=") for cell, old, formula in row):
                return None
        return _row_version(cells)
    except Exception as err:
        print(f"Saved, but failed to read the row's new version: {err}")
        return None

@_one_save_at_a_time
def append_lead_row(sheet_url: str, range_name: str, lead_data: dict) -> dict:
    """Appends a new lead row to the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache."""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        return leads_service.add_lead(lead_data)
    
    clean_data = _clean_lead_payload(lead_data)
    # Remove Lead ID if present
    clean_data.pop("Lead ID", None)

    try:
        service = _get_service()
        sheet_id = _extract_sheet_id(sheet_url)
        gid = _extract_gid(sheet_url)
        
        # 1. Fetch spreadsheet metadata to map gid to title or match range_name
        metadata = service.spreadsheets().get(spreadsheetId=sheet_id).execute()
        sheets = metadata.get("sheets", [])
        target_title = None
        if range_name:
            for s in sheets:
                props = s.get("properties", {})
                if props.get("title", "").strip().lower() == range_name.strip().lower():
                    target_title = props.get("title")
                    break
        if not target_title and gid:
            for s in sheets:
                props = s.get("properties", {})
                if str(props.get("sheetId")) == str(gid):
                    target_title = props.get("title")
                    break
        if not target_title and sheets:
            target_title = sheets[0].get("properties", {}).get("title")
        final_range = target_title if target_title else (range_name or "Active Leads")
        
        # 2. Fetch headers to order cell values correctly
        result = service.spreadsheets().values().get(spreadsheetId=sheet_id, range=f"'{final_range}'!A1:ZZ1").execute()
        values = result.get("values", [])
        if not values:
            raise ValueError("Target sheet headers could not be found.")
        headers = [h.strip() for h in values[0]]
        if len(headers) > 1 and headers[0] == "" and headers[1].lower() == "company":
            headers[0] = "Date"
        deduped_headers = _deduplicate_headers(headers)
        
        # Explicitly synchronize core alias pairs to prevent stale values from overwriting updates
        if "Stage" in clean_data and clean_data["Stage"]:
            clean_data["Lead Status"] = clean_data["Stage"]
        elif "Lead Status" in clean_data and clean_data["Lead Status"]:
            clean_data["Stage"] = clean_data["Lead Status"]

        if "Status" in clean_data and clean_data["Status"]:
            clean_data["Lead"] = clean_data["Status"]
        elif "Lead" in clean_data and clean_data["Lead"]:
            clean_data["Status"] = clean_data["Lead"]

        if "Lead Source" in clean_data and clean_data["Lead Source"]:
            clean_data["Source"] = clean_data["Lead Source"]
        elif "Source" in clean_data and clean_data["Source"]:
            clean_data["Lead Source"] = clean_data["Source"]

        if "POC Name" in clean_data and clean_data["POC Name"]:
            clean_data["Name"] = clean_data["POC Name"]
        elif "Name" in clean_data and clean_data["Name"]:
            clean_data["POC Name"] = clean_data["Name"]

        if "Contact No." in clean_data and clean_data["Contact No."]:
            clean_data["Phone"] = clean_data["Contact No."]
        elif "Phone" in clean_data and clean_data["Phone"]:
            clean_data["Contact No."] = clean_data["Phone"]

        if "Email Id" in clean_data and clean_data["Email Id"]:
            clean_data["Email"] = clean_data["Email Id"]
        elif "Email" in clean_data and clean_data["Email"]:
            clean_data["Email Id"] = clean_data["Email"]

        if "Remarks /Updates" in clean_data and clean_data["Remarks /Updates"]:
            clean_data["Last Update"] = clean_data["Remarks /Updates"]
        elif "Last Update" in clean_data and clean_data["Last Update"]:
            clean_data["Remarks /Updates"] = clean_data["Last Update"]

        if "Revenue Estimation (In INR) (Oct 26 - Mar 27)" in clean_data and clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"]:
            clean_data["Revenue Estimations"] = clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"]
        elif "Revenue Estimations" in clean_data and clean_data["Revenue Estimations"]:
            clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"] = clean_data["Revenue Estimations"]

        if "Retainer Cost" in clean_data and clean_data["Retainer Cost"]:
            clean_data["Retainer cost"] = clean_data["Retainer Cost"]
        elif "Retainer cost" in clean_data and clean_data["Retainer cost"]:
            clean_data["Retainer Cost"] = clean_data["Retainer cost"]

        if "Follow up date" in clean_data and clean_data["Follow up date"]:
            clean_data["Follow Up Date"] = clean_data["Follow up date"]
            clean_data["Follow Up Date (Latest )"] = clean_data["Follow up date"]
        elif "Follow Up Date (Latest )" in clean_data and clean_data["Follow Up Date (Latest )"]:
            clean_data["Follow up date"] = clean_data["Follow Up Date (Latest )"]

        # 2b. Field alias mapping
        alias_map = {
            "Date": clean_data.get("Date") or clean_data.get("date", ""),
            "Lead Source": clean_data.get("Lead Source") or clean_data.get("Source", ""),
            "Source": clean_data.get("Source") or clean_data.get("Lead Source", ""),
            "POC Name": clean_data.get("POC Name") or clean_data.get("Name", "") or clean_data.get("Company POC Name", ""),
            "Name": clean_data.get("Name") or clean_data.get("POC Name", "") or clean_data.get("Company POC Name", ""),
            "Contact No.": clean_data.get("Contact No.") or clean_data.get("Phone", "") or clean_data.get("Company POC Phone Number", ""),
            "Phone": clean_data.get("Phone") or clean_data.get("Contact No.", "") or clean_data.get("Company POC Phone Number", ""),
            "Email Id": clean_data.get("Email Id") or clean_data.get("Email", "") or clean_data.get("Company POC Email ID", ""),
            "Email": clean_data.get("Email") or clean_data.get("Email Id", "") or clean_data.get("Company POC Email ID", ""),
            "Company": clean_data.get("Company") or clean_data.get("Company/Brand Name", "") or clean_data.get("Company Name", ""),
            "Cog POC": clean_data.get("Cog POC") or clean_data.get("Cog POC Name", ""),
            "Revenue Estimation (In INR) (Oct 26 - Mar 27)": clean_data.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)") or clean_data.get("Revenue Estimations", ""),
            "Revenue Estimations": clean_data.get("Revenue Estimations") or clean_data.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)", ""),
            "Retainer Cost": clean_data.get("Retainer Cost") or clean_data.get("Retainer cost", ""),
            "Retainer cost": clean_data.get("Retainer cost") or clean_data.get("Retainer Cost", ""),
            "Lead": clean_data.get("Lead") or clean_data.get("Status", ""),
            "Status": clean_data.get("Status") or clean_data.get("Lead", ""),
            "Lead Status": clean_data.get("Lead Status") or clean_data.get("Stage", ""),
            "Stage": clean_data.get("Stage") or clean_data.get("Lead Status", ""),
            "Deadline": clean_data.get("Deadline") or clean_data.get("deadline", "") or clean_data.get("Due Date", "") or clean_data.get("Due", ""),
            "Follow up date": clean_data.get("Follow up date") or clean_data.get("follow up date", "") or clean_data.get("Follow Up Date", ""),
        }
        for ak, av in alias_map.items():
            if av and not clean_data.get(ak):
                clean_data[ak] = av

        # 2c. Ensure the spreadsheet has any new columns present in clean_data (excluding UI aliases)
        ui_aliases = {
            "Company/Brand Name", "Company Name", "Company POC Name", "Company POC Email ID",
            "Company POC Phone Number", "Cog POC Name", "Date", "POC Name", "Lead Source",
            "Retainer Cost", "Retainer cost", "Lead Status", "Lead", "Stage", "Status",
            "Revenue Estimations", "Revenue Estimation (In INR) (Oct 26 - Mar 27)",
            "Name", "Phone", "Email", "Source", "Contact No.", "Email Id",
            "Deadline", "deadline", "Due Date", "Due", "Follow up date", "Follow Up Date", "follow up date"
        }
        new_cols = [k for k, v in clean_data.items() if k not in deduped_headers and k not in ui_aliases and k != "Lead ID" and v != ""]
        if new_cols:
            try:
                updated_headers = headers + new_cols
                service.spreadsheets().values().update(
                    spreadsheetId=sheet_id,
                    range=f"'{final_range}'!A1",
                    valueInputOption="USER_ENTERED",
                    body={"values": [updated_headers]}
                ).execute()
                deduped_headers.extend(new_cols)
            except Exception as header_err:
                print(f"Failed to append new headers to sheet: {header_err}")

        # 3. Format row data to match header ordering
        row_values = []
        for dh in deduped_headers:
            val = str(clean_data.get(dh, "")).strip()
            if (dh == "" or dh.startswith("Unnamed")) and clean_data.get("Date"):
                val = str(clean_data.get("Date")).strip()
            row_values.append(val)
            
        # 4. Find the EXACT next row number in the sheet using Column A & B
        # This guarantees the row is written starting at column A (no column-shifting bugs)
        existing_res = service.spreadsheets().values().get(
            spreadsheetId=sheet_id,
            range=f"'{final_range}'!A:B"
        ).execute()
        existing_rows = existing_res.get("values", [])
        next_row_num = max(len(existing_rows) + 1, 2)

        last_col_letter = _get_column_letter(len(row_values))
        service.spreadsheets().values().update(
            spreadsheetId=sheet_id,
            range=f"'{final_range}'!A{next_row_num}:{last_col_letter}{next_row_num}",
            valueInputOption="USER_ENTERED",
            body={"values": [row_values]}
        ).execute()

        # Dual-entry sync between Active Leads and PR Leads
        req_text = str(clean_data.get("Requirement", "")).strip()
        is_pr_req = bool(re.search(r'\bPR\b', req_text, re.IGNORECASE))
        
        if final_range.strip().lower() == "active leads" and is_pr_req:
            pr_payload = dict(clean_data)
            pr_payload["Requirement"] = "PR"
            _sync_lead_append(service, sheet_id, "PR Leads", pr_payload)
        elif final_range.strip().lower() == "pr leads":
            active_payload = dict(clean_data)
            active_payload["Requirement"] = "PR"
            _sync_lead_append(service, sheet_id, "Active Leads", active_payload)
        
        _cache.clear()
        return {"ok": True, "row_num": next_row_num}
    except Exception as e:
        if "403" in str(e) or "permission" in str(e).lower():
            overrides = _load_overrides()
            new_row = dict(clean_data)
            new_row["_row_num"] = max_row_num + 1
            overrides.setdefault("added", []).append(new_row)
            _save_overrides(overrides)
            _cache.clear()
            return {"ok": True, "local_fallback": True}
        raise e

@_one_save_at_a_time
def update_lead_row(sheet_url: str, range_name: str, row_num: int, lead_data: dict, tab_required: bool = False) -> dict:
    """Updates a specific row index in the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache."""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        return leads_service.update_lead(row_num, lead_data)

    row_version = lead_data.get("_row_version")
    # While the sheet is down, leads from the local database are shown. Their IDs aren't sheet rows.
    if not row_version:
        raise LeadChangedError()

    service = _get_service()
    found = _find_row(service, sheet_url, range_name, row_num, row_version, tab_required)
    lead = found["lead"]
    clean_data = {k: v for k, v in _clean_lead_payload(lead_data).items() if _is_changed(k, v, lead)}
    full_data = {**lead, **clean_data}

    try:
        sheet_id = found["sheet_id"]
        final_range = found["tab"]
        headers = [h.strip() for h in found["headings"]]
        deduped_headers = list(found["columns"])

        # Explicitly synchronize core alias pairs to prevent stale values from overwriting updates
        if "Stage" in clean_data and clean_data["Stage"]:
            clean_data["Lead Status"] = clean_data["Stage"]
        elif "Lead Status" in clean_data and clean_data["Lead Status"]:
            clean_data["Stage"] = clean_data["Lead Status"]

        if "Status" in clean_data and clean_data["Status"]:
            clean_data["Lead"] = clean_data["Status"]
        elif "Lead" in clean_data and clean_data["Lead"]:
            clean_data["Status"] = clean_data["Lead"]

        if "Lead Source" in clean_data and clean_data["Lead Source"]:
            clean_data["Source"] = clean_data["Lead Source"]
        elif "Source" in clean_data and clean_data["Source"]:
            clean_data["Lead Source"] = clean_data["Source"]

        if "POC Name" in clean_data and clean_data["POC Name"]:
            clean_data["Name"] = clean_data["POC Name"]
        elif "Name" in clean_data and clean_data["Name"]:
            clean_data["POC Name"] = clean_data["Name"]

        if "Contact No." in clean_data and clean_data["Contact No."]:
            clean_data["Phone"] = clean_data["Contact No."]
        elif "Phone" in clean_data and clean_data["Phone"]:
            clean_data["Contact No."] = clean_data["Phone"]

        if "Email Id" in clean_data and clean_data["Email Id"]:
            clean_data["Email"] = clean_data["Email Id"]
        elif "Email" in clean_data and clean_data["Email"]:
            clean_data["Email Id"] = clean_data["Email"]

        if "Remarks /Updates" in clean_data and clean_data["Remarks /Updates"]:
            clean_data["Last Update"] = clean_data["Remarks /Updates"]
        elif "Last Update" in clean_data and clean_data["Last Update"]:
            clean_data["Remarks /Updates"] = clean_data["Last Update"]

        if "Revenue Estimation (In INR) (Oct 26 - Mar 27)" in clean_data and clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"]:
            clean_data["Revenue Estimations"] = clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"]
        elif "Revenue Estimations" in clean_data and clean_data["Revenue Estimations"]:
            clean_data["Revenue Estimation (In INR) (Oct 26 - Mar 27)"] = clean_data["Revenue Estimations"]

        if "Retainer Cost" in clean_data and clean_data["Retainer Cost"]:
            clean_data["Retainer cost"] = clean_data["Retainer Cost"]
        elif "Retainer cost" in clean_data and clean_data["Retainer cost"]:
            clean_data["Retainer Cost"] = clean_data["Retainer cost"]

        if "Follow up date" in clean_data and clean_data["Follow up date"]:
            clean_data["Follow Up Date"] = clean_data["Follow up date"]
            clean_data["Follow Up Date (Latest )"] = clean_data["Follow up date"]
        elif "Follow Up Date (Latest )" in clean_data and clean_data["Follow Up Date (Latest )"]:
            clean_data["Follow up date"] = clean_data["Follow Up Date (Latest )"]

        # Field alias mapping
        alias_map = {
            "Date": clean_data.get("Date") or clean_data.get("date", ""),
            "Company": clean_data.get("Company") or clean_data.get("Company Name", "") or clean_data.get("Company/Brand Name", ""),
            "Cog POC": clean_data.get("Cog POC") or clean_data.get("Cog POC Name", ""),
            "Lead Source": clean_data.get("Lead Source") or clean_data.get("Source", ""),
            "Source": clean_data.get("Source") or clean_data.get("Lead Source", ""),
            "POC Name": clean_data.get("POC Name") or clean_data.get("Name", "") or clean_data.get("Company POC Name", ""),
            "Name": clean_data.get("Name") or clean_data.get("POC Name", "") or clean_data.get("Company POC Name", ""),
            "Contact No.": clean_data.get("Contact No.") or clean_data.get("Phone", "") or clean_data.get("Company POC Phone Number", ""),
            "Phone": clean_data.get("Phone") or clean_data.get("Contact No.", "") or clean_data.get("Company POC Phone Number", ""),
            "Email Id": clean_data.get("Email Id") or clean_data.get("Email", "") or clean_data.get("Company POC Email ID", ""),
            "Email": clean_data.get("Email") or clean_data.get("Email Id", "") or clean_data.get("Company POC Email ID", ""),
            "Remarks /Updates": clean_data.get("Remarks /Updates") or clean_data.get("Last Update", "") or clean_data.get("Notes / Remarks", ""),
            "Last Update": clean_data.get("Last Update") or clean_data.get("Remarks /Updates", "") or clean_data.get("Notes / Remarks", ""),
            "Revenue Estimation (In INR) (Oct 26 - Mar 27)": clean_data.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)") or clean_data.get("Revenue Estimations", ""),
            "Revenue Estimations": clean_data.get("Revenue Estimations") or clean_data.get("Revenue Estimation (In INR) (Oct 26 - Mar 27)", ""),
            "Retainer Cost": clean_data.get("Retainer Cost") or clean_data.get("Retainer cost", ""),
            "Retainer cost": clean_data.get("Retainer cost") or clean_data.get("Retainer Cost", ""),
            "Lead": clean_data.get("Lead") or clean_data.get("Status", ""),
            "Lead Status": clean_data.get("Lead Status") or clean_data.get("Stage", ""),
            "Status": clean_data.get("Status") or clean_data.get("Lead", ""),
            "Stage": clean_data.get("Stage") or clean_data.get("Lead Status", ""),
            "Deadline": clean_data.get("Deadline") or clean_data.get("deadline", "") or clean_data.get("Due Date", "") or clean_data.get("Due", ""),
            "Follow up date": clean_data.get("Follow up date") or clean_data.get("follow up date", "") or clean_data.get("Follow Up Date", ""),
        }
        for ak, av in alias_map.items():
            if av and not clean_data.get(ak):
                clean_data[ak] = av
        
        # Auto-add any new non-empty columns (e.g. Tender Detail fields) to sheet headers (skip synthetic aliases)
        ignore_aliases = {"Source", "Name", "Phone", "Email", "Last Update", "Revenue Estimations", "Retainer cost", "Lead ID", "Stage", "Status", "Company/Brand Name", "Company Name", "Company POC Name", "Company POC Email ID", "Company POC Phone Number", "Cog POC Name", "Date", "POC Name", "Lead Source", "Retainer Cost", "Lead Status", "Lead", "Contact No.", "Email Id", "Deadline", "deadline", "Due Date", "Due", "Follow up date", "Follow Up Date", "follow up date"}
        new_cols = [k for k, v in clean_data.items() if k not in deduped_headers and k not in ignore_aliases and v != ""]
        if new_cols:
            try:
                updated_headers = headers + new_cols
                service.spreadsheets().values().update(
                    spreadsheetId=sheet_id,
                    range=f"'{final_range}'!A1",
                    valueInputOption="USER_ENTERED",
                    body={"values": [updated_headers]}
                ).execute()
                deduped_headers.extend(new_cols)
            except Exception as header_err:
                print(f"Failed to append new headers on update: {header_err}")

        # The date can come from a column without a heading.
        if "Date" in clean_data and "Date" not in deduped_headers:
            for name in ("Date (1)", "Unnamed"):
                if name in deduped_headers:
                    clean_data[name] = clean_data["Date"]
                    break

        # If two columns have the same name, the lead shows the last one.
        column_numbers = {name: number for number, name in enumerate(deduped_headers)}
        cells = {}
        for name, number in column_numbers.items():
            in_sheet = {name: found["cells"][number] if number < len(found["cells"]) else ""}
            if name in clean_data and _is_changed(name, clean_data[name], lead) and _is_changed(name, clean_data[name], in_sheet):
                cells[number] = clean_data[name]
        new_version = row_version
        if cells:
            saved = _write_cells(service, found, cells)
            new_version = _version_after_save(service, found, list(cells), saved)
        full_data = {**lead, **clean_data}

        # Sync updates between Active Leads and PR Leads
        if final_range.strip().lower() == "active leads":
            _sync_lead_update(service, sheet_id, "Active Leads", "PR Leads", full_data)
        elif final_range.strip().lower() == "pr leads":
            _sync_lead_update(service, sheet_id, "PR Leads", "Active Leads", full_data)

        _cache.clear()
        return {"ok": True, "row_version": new_version}
    except HttpError as e:
        if e.resp.status == 403:
            overrides = _load_overrides()
            existing = overrides.setdefault("updated", {}).get(str(row_num), {})
            existing.update(full_data)
            overrides["updated"][str(row_num)] = existing
            _save_overrides(overrides)
            _cache.clear()
            return {"ok": True, "local_fallback": True, "row_version": row_version}
        raise e

@_one_save_at_a_time
def delete_lead_row(
    sheet_url: str, range_name: str, row_num: int, row_version: Optional[str] = None, tab_required: bool = False
) -> dict:
    """Deletes a specific row index in the Google Sheet (with local fallback if sheet is Viewer-only). Clears cache."""
    if not sheet_url or sheet_url.strip() in ["", "mock", "local_db"]:
        from app.services import leads_service
        return leads_service.delete_lead(row_num)
    if not row_version:
        raise LeadChangedError()

    service = _get_service()
    found = _find_row(service, sheet_url, range_name, row_num, row_version, tab_required)
    try:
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

        _cache.clear()
        return {"ok": True}
    except HttpError as e:
        if e.resp.status == 403:
            overrides = _load_overrides()
            deleted = overrides.setdefault("deleted", [])
            if row_num not in deleted:
                deleted.append(row_num)
            _save_overrides(overrides)
            _cache.clear()
            return {"ok": True, "local_fallback": True}
        raise e

