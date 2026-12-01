from fastapi import APIRouter, HTTPException, Response, Cookie
from typing import Optional
from fastapi.responses import RedirectResponse
from app.services import config_service, sheets_service, db_service
from app.config import settings
from app.session import OAUTH_STATE, OAUTH_STATE_SECONDS, SESSION, SESSION_SECONDS, read, read_session, sign
from google_auth_oauthlib.flow import Flow
import os
import urllib.parse

# Relax oauthlib's strict scope check since Google adds openid/profile/email automatically
os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = "1"

router = APIRouter()
public_router = APIRouter()  # Routes that work without signing in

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

@router.get("/data")
def get_sheet_data(bypass_cache: bool = False, sheet_range: Optional[str] = None):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    
    # If not configured, we fetch mock data and flag configured as False
    is_configured = bool(sheet_url)
    
    try:
        data = sheets_service.fetch_leads_to_show(sheet_url or "", range_name, bypass_cache=bypass_cache)
        data["configured"] = is_configured
        return data
    except Exception as e:
        try:
            fallback_data = sheets_service.local_leads(range_name)
            fallback_data["configured"] = is_configured  # A saved link is still saved when it fails to load
            fallback_data["error"] = str(e)
            return fallback_data
        except Exception:
            raise HTTPException(status_code=500, detail=str(e))

def _google_redirect_uri() -> str:
    return os.environ.get("GOOGLE_REDIRECT_URI", f"http://localhost:{os.environ.get('PORT', '8000')}/api/sheets/callback")

def _origin(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"

def _host(url: str) -> tuple:
    parts = urllib.parse.urlsplit(url)
    return parts.scheme, parts.hostname

def _site_origins() -> list:
    """The site's own origins. The first one has the app's pages."""
    own = _origin(_google_redirect_uri())
    listed = [_origin(url) for url in settings.cors_origins if url.startswith(("http://", "https://"))]

    def is_other_host(origin):
        return _host(origin) != _host(own)

    # Locally, Google returns to the API's port and the pages are on another port of the same host.
    # In production, CORS_ORIGINS may only have the localhost default, which isn't where the pages are.
    return sorted([*listed, own], key=is_other_host)

def _site_url(redirect_url: str) -> str:
    origins = _site_origins()
    # The "/" ends the host name, so addresses like site.evil.example or site@evil.example don't match.
    if any(redirect_url.startswith(f"{origin}/") for origin in origins):
        return redirect_url
    return f"{origins[0]}/dashboard"

def _sign_in_failed(page_url: str, message: str) -> RedirectResponse:
    separator = "&" if "?" in page_url else "?"
    return RedirectResponse(f"{page_url}{separator}auth=failure&error={urllib.parse.quote(message)}")

@public_router.get("/auth")
def oauth_auth(redirect_url: str = "", mode: Optional[str] = None, user_session: Optional[str] = Cookie(None)):
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=400,
            detail="Google Client ID and Client Secret are not configured in your backend/.env file."
        )
    
    # Determine if this is an admin connecting Google Sheets or a regular user signing in
    is_sheets_connection = mode == "sheets"
    state_data = {"redirect_url": _site_url(redirect_url), "mode": "sheets" if is_sheets_connection else "login"}

    if is_sheets_connection:
        session = read_session(user_session)
        if not session:
            return _sign_in_failed(f"{_site_origins()[0]}/login", "Please sign in before connecting Google Sheets.")
        state_data["email"] = session["email"]
        scopes = [
            "https://www.googleapis.com/auth/spreadsheets",
            "openid",
            "email",
            "profile"
        ]
        access_type = "offline"
        prompt = "consent"
    else:
        # Standard user login: only request basic identity scopes (NO spreadsheet access requested)
        scopes = [
            "openid",
            "email",
            "profile"
        ]
        access_type = "online"
        prompt = "select_account"
    
    flow = Flow.from_client_config(
        client_config={
            "web": {
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
            }
        },
        scopes=scopes,
        redirect_uri=_google_redirect_uri()
    )
    
    authorization_url, state = flow.authorization_url(
        access_type=access_type,
        include_granted_scopes="true",
        state=sign(OAUTH_STATE, state_data, OAUTH_STATE_SECONDS),
        prompt=prompt
    )
    
    return RedirectResponse(authorization_url)

@public_router.get("/callback")
def oauth_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    user_session: Optional[str] = Cookie(None)
):
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=400,
            detail="Google Client ID and Client Secret are not configured."
        )

    # Anyone can open this address with their own Google code, so only a signed state can be trusted.
    state_data = read(OAUTH_STATE, state)
    if not state_data:
        return _sign_in_failed(f"{_site_origins()[0]}/login", "This sign-in link is invalid or has expired. Please try again.")

    frontend_url = state_data["redirect_url"]
    is_admin_setup = state_data["mode"] == "sheets"

    # When someone cancels, Google sends error=access_denied and no code.
    if not code:
        outcome = "was cancelled" if error == "access_denied" else "failed"
        return _sign_in_failed(frontend_url, f"Google sign-in {outcome}. Please try again.")

    if is_admin_setup:
        session = read_session(user_session)
        if not session or session["email"] != state_data["email"]:
            return _sign_in_failed(frontend_url, "Google Sheets must be connected by the person who started it. Please try again.")
        scopes = [
            "https://www.googleapis.com/auth/spreadsheets",
            "openid",
            "email",
            "profile"
        ]
    else:
        scopes = [
            "openid",
            "email",
            "profile"
        ]

    flow = Flow.from_client_config(
        client_config={
            "web": {
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
            }
        },
        scopes=scopes,
        redirect_uri=_google_redirect_uri()
    )
    
    try:
        flow.fetch_token(code=code)
        credentials = flow.credentials
        
        import json as _json
        import base64
        creds_data = {
            "token": credentials.token,
            "refresh_token": credentials.refresh_token,
            "token_uri": credentials.token_uri,
            "client_id": credentials.client_id,
            "client_secret": credentials.client_secret,
            "scopes": credentials.scopes,
            "id_token": credentials.id_token
        }

        # Save spreadsheet credentials only if admin sheets setup
        if is_admin_setup and credentials.refresh_token:
            with open(_get_token_path(), "w") as f:
                _json.dump(creds_data, f)
            
        # Parse user info from id_token
        user_info = {}
        id_token = creds_data.get("id_token", "")
        if id_token:
            try:
                payload_b64 = id_token.split(".")[1]
                payload_b64 += "=" * (4 - len(payload_b64) % 4)
                user_info = _json.loads(base64.urlsafe_b64decode(payload_b64).decode("utf-8"))
            except Exception:
                pass

        email = user_info.get("email", "")
        name = user_info.get("name", "")
        picture = user_info.get("picture", "")

        # Save user to DB and get UUID
        user_uuid = db_service.upsert_user(email, name, picture) if email else ""

        session_data = {
            "id": user_uuid,
            "email": email,
            "name": name,
            "picture": picture
        }
        session_cookie = sign(SESSION, session_data, SESSION_SECONDS)

        separator = "&" if "?" in frontend_url else "?"
        
        response = RedirectResponse(f"{frontend_url}{separator}auth=success")
        response.set_cookie(
            key="user_session",
            value=session_cookie,
            max_age=SESSION_SECONDS,
            httponly=True,
            samesite="lax",
            secure=_google_redirect_uri().startswith("https")
        )
        return response
    except Exception as e:
        return _sign_in_failed(frontend_url, str(e))

@public_router.post("/signout")
def signout(response: Response):
    response.delete_cookie(key="user_session")
    return {"ok": True}

@router.post("/disconnect-sheets")
def disconnect_sheets():
    token_path = _get_token_path()
    if os.path.exists(token_path):
        try:
            os.remove(token_path)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to disconnect sheets: {e}")
    return {"ok": True}

@public_router.get("/auth-status")
def auth_status(user_session: Optional[str] = Cookie(None)):
    session_data = read_session(user_session)
    if not session_data:
        return {"authenticated": False}
    return {
        "authenticated": True,
        "id": session_data.get("id", ""),
        "email": session_data.get("email", ""),
        "name": session_data.get("name", ""),
        "picture": session_data.get("picture", "")
    }

def _format_sheets_error(e: Exception) -> HTTPException:
    err_str = str(e)
    if isinstance(e, sheets_service.LeadChangedError):
        return HTTPException(status_code=409, detail=err_str)
    if isinstance(e, sheets_service.HiddenValueError):
        return HTTPException(status_code=400, detail=err_str)
    if isinstance(e, sheets_service.TabNotFoundError):
        return HTTPException(status_code=404, detail=err_str)
    if "403" in err_str and ("permission" in err_str.lower() or "caller does not have permission" in err_str.lower()):
        return HTTPException(
            status_code=403,
            detail=(
                "Google Sheets Permission Error (403): Your authenticated Google account only has 'Viewer' access to this spreadsheet. "
                "To save or update leads, please open your Google Sheet, click 'Share' in the top right, and grant 'Editor' access to your account."
            )
        )
    return HTTPException(status_code=500, detail=err_str)

@router.post("/lead")
def add_lead(body: dict, sheet_range: Optional[str] = None):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.append_lead_row(sheet_url, range_name, body)
        return res
    except Exception as e:
        raise _format_sheets_error(e)

@router.put("/lead/{row_num}")
def update_lead(row_num: int, body: dict, sheet_range: Optional[str] = None):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.update_lead_row(sheet_url, range_name, row_num, body, tab_required=bool(sheet_range))
        return res
    except Exception as e:
        raise _format_sheets_error(e)

@router.delete("/lead/{row_num}")
def delete_lead(row_num: int, sheet_range: Optional[str] = None, row_version: Optional[str] = None):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.delete_lead_row(
            sheet_url, range_name, row_num, row_version, tab_required=bool(sheet_range)
        )
        return res
    except Exception as e:
        raise _format_sheets_error(e)

from fastapi import File, UploadFile
import io
import csv
import openpyxl
from app.services import leads_service

@router.post("/import")
async def import_leads_file(file: UploadFile = File(...)):
    filename = file.filename or ""
    contents = await file.read()
    
    rows_list = []
    
    try:
        if filename.endswith(".csv"):
            decoded = contents.decode("utf-8-sig", errors="ignore")
            reader = csv.reader(io.StringIO(decoded))
            rows_list = list(reader)
        elif filename.endswith((".xlsx", ".xls")):
            wb = openpyxl.load_workbook(io.BytesIO(contents), data_only=True)
            sheet = wb.active
            if sheet:
                # Iterate and filter only hidden/empty rows
                for r_idx in range(1, sheet.max_row + 1):
                    if r_idx in sheet.row_dimensions and sheet.row_dimensions[r_idx].hidden:
                        continue
                    
                    row = sheet[r_idx]
                    if not any(cell.value is not None for cell in row):
                        continue
                        
                    row_vals = [str(cell.value).strip() if cell.value is not None else "" for cell in row]
                    rows_list.append(row_vals)
        else:
            raise HTTPException(
                status_code=400,
                detail="Unsupported file format. Please upload a CSV (.csv) or Excel (.xlsx) file."
            )
    except Exception as parse_err:
        if isinstance(parse_err, HTTPException):
            raise parse_err
        raise HTTPException(status_code=400, detail=f"Failed to parse spreadsheet: {str(parse_err)}")

    if not rows_list:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")

    # Process headers
    from app.services.sheets_service import _deduplicate_headers
    raw_headers = rows_list[0]
    headers = _deduplicate_headers(raw_headers)
    
    # Process data rows
    rows_data = rows_list[1:]
    normalized_rows = []
    
    for idx, r in enumerate(rows_data):
        row_dict = {}
        row_has_data = False
        
        for i in range(len(headers)):
            val = r[i].strip() if i < len(r) else ""
            row_dict[headers[i]] = val
            if val != "":
                row_has_data = True
                
        if row_has_data:
            # Skip divider rows (e.g. "SEPTEMBER LEADS")
            non_empty_vals = [v for k, v in row_dict.items() if v != ""]
            if len(non_empty_vals) <= 1:
                # If only one column has data (or none), it's likely a divider row
                continue
            normalized_rows.append(row_dict)

    if not normalized_rows:
        raise HTTPException(status_code=400, detail="No valid data rows found in the uploaded file.")

    try:
        leads_service.import_leads(headers, normalized_rows)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save imported leads: {str(e)}")

    return {
        "ok": True,
        "row_count": len(normalized_rows),
        "headers": headers
    }

