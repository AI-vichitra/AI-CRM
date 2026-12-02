from fastapi import APIRouter, HTTPException, Response, Cookie
from typing import Optional
from fastapi.responses import RedirectResponse
from app.services import config_service, sheets_service, db_service
from app.config import settings
from google_auth_oauthlib.flow import Flow
import os
import re
import urllib.parse

# Relax oauthlib's strict scope check since Google adds openid/profile/email automatically
os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = "1"

router = APIRouter()

from fastapi import Depends

def require_user(user_session: Optional[str] = Cookie(None)) -> dict:
    if not user_session:
        raise HTTPException(status_code=401, detail="Authentication required.")
    try:
        import base64, json as _json
        decoded = base64.b64decode(user_session.encode("utf-8")).decode("utf-8")
        session = _json.loads(decoded)
        if not session.get("email"):
            raise ValueError("no email in session")
        return session
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired session.")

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
def get_sheet_data(bypass_cache: bool = False, sheet_range: Optional[str] = None, user: dict = Depends(require_user)):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    
    # If not configured, we fetch mock data and flag configured as False
    is_configured = bool(sheet_url)
    
    try:
        data = sheets_service.fetch_sheet_data(sheet_url or "mock", range_name, bypass_cache=bypass_cache)
        data["configured"] = is_configured
        return data
    except Exception as e:
        try:
            from app.services import leads_service
            fallback_data = leads_service.get_all_leads()
            fallback_data["configured"] = is_configured
            fallback_data["error"] = str(e)
            return fallback_data
        except Exception:
            raise HTTPException(status_code=500, detail=str(e))

@router.get("/auth")
def oauth_auth(redirect_url: str = "http://localhost:3000/dashboard", mode: Optional[str] = None):
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=400,
            detail="Google Client ID and Client Secret are not configured in your backend/.env file."
        )
    
    # Determine if this is an admin connecting Google Sheets or a regular user signing in
    is_sheets_connection = mode == "sheets" or (mode is None and ("/admin" in redirect_url or "/settings" in redirect_url))

    if is_sheets_connection:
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
        redirect_uri=os.environ.get("GOOGLE_REDIRECT_URI", f"http://localhost:{os.environ.get('PORT', '8000')}/api/sheets/callback")
    )
    
    # Preserve mode in state so the callback knows whether to expect spreadsheet scope or user login
    state_payload = redirect_url
    if is_sheets_connection and "_mode=sheets" not in redirect_url:
        sep = "&" if "?" in redirect_url else "?"
        state_payload = f"{redirect_url}{sep}_mode=sheets"
    elif not is_sheets_connection and "_mode=login" not in redirect_url:
        sep = "&" if "?" in redirect_url else "?"
        state_payload = f"{redirect_url}{sep}_mode=login"

    authorization_url, state = flow.authorization_url(
        access_type=access_type,
        include_granted_scopes="true",
        state=state_payload,
        prompt=prompt
    )
    
    return RedirectResponse(authorization_url)

@router.get("/callback")
def oauth_callback(code: str, state: str):
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=400,
            detail="Google Client ID and Client Secret are not configured."
        )

    # Determine mode from state
    is_admin_setup = "_mode=sheets" in (state or "") or "/settings" in (state or "") or "/admin" in (state or "")

    if is_admin_setup:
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
        redirect_uri=os.environ.get("GOOGLE_REDIRECT_URI", f"http://localhost:{os.environ.get('PORT', '8000')}/api/sheets/callback")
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
        session_json = _json.dumps(session_data)
        session_cookie = base64.b64encode(session_json.encode("utf-8")).decode("utf-8")

        # Clean _mode from frontend redirect url
        frontend_url = state if state else "http://localhost:3000/dashboard"
        frontend_url = re.sub(r'[?&]_mode=(?:sheets|login)', '', frontend_url)
        separator = "&" if "?" in frontend_url else "?"
        
        response = RedirectResponse(f"{frontend_url}{separator}auth=success")
        response.set_cookie(
            key="user_session",
            value=session_cookie,
            max_age=30 * 24 * 60 * 60,  # 30 days
            httponly=True,
            samesite="lax",
            secure=False
        )
        return response
    except Exception as e:
        frontend_url = state if state else "http://localhost:3000/dashboard"
        frontend_url = re.sub(r'[?&]_mode=(?:sheets|login)', '', frontend_url)
        separator = "&" if "?" in frontend_url else "?"
        err_msg = urllib.parse.quote(str(e))
        return RedirectResponse(f"{frontend_url}{separator}auth=failure&error={err_msg}")

@router.post("/signout")
def signout(response: Response):
    response.delete_cookie(key="user_session")
    return {"ok": True}

@router.post("/disconnect-sheets")
def disconnect_sheets(user: dict = Depends(require_user)):
    token_path = _get_token_path()
    if os.path.exists(token_path):
        try:
            os.remove(token_path)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to disconnect sheets: {e}")
    return {"ok": True}

@router.get("/sheets-status")
def sheets_status(user: dict = Depends(require_user)):
    return {"sheets_connected": os.path.exists(_get_token_path())}

@router.get("/auth-status")
def auth_status(user_session: Optional[str] = Cookie(None)):
    if not user_session:
        return {"authenticated": False}
    try:
        import base64
        import json as _json
        decoded_cookie = base64.b64decode(user_session.encode("utf-8")).decode("utf-8")
        session_data = _json.loads(decoded_cookie)
        if not session_data.get("email"):
            return {"authenticated": False}
        return {
            "authenticated": True,
            "id": session_data.get("id", ""),
            "email": session_data.get("email", ""),
            "name": session_data.get("name", ""),
            "picture": session_data.get("picture", "")
        }
    except Exception:
        return {"authenticated": False}

def _format_sheets_error(e: Exception) -> HTTPException:
    err_str = str(e)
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
def add_lead(body: dict, sheet_range: Optional[str] = None, user: dict = Depends(require_user)):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.append_lead_row(sheet_url, range_name, body)
        return res
    except Exception as e:
        raise _format_sheets_error(e)

@router.put("/lead/{row_num}")
def update_lead(row_num: int, body: dict, sheet_range: Optional[str] = None, user: dict = Depends(require_user)):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.update_lead_row(sheet_url, range_name, row_num, body)
        return res
    except Exception as e:
        raise _format_sheets_error(e)

@router.delete("/lead/{row_num}")
def delete_lead(row_num: int, sheet_range: Optional[str] = None, user: dict = Depends(require_user)):
    cfg = config_service.load_config()
    sheet_url = cfg.get("sheet_url")
    range_name = sheet_range or cfg.get("sheet_range", "Active Leads")
    try:
        res = sheets_service.delete_lead_row(sheet_url, range_name, row_num)
        return res
    except Exception as e:
        raise _format_sheets_error(e)

from fastapi import File, UploadFile
import io
import csv
import openpyxl
from app.services import leads_service

@router.post("/import")
async def import_leads_file(file: UploadFile = File(...), user: dict = Depends(require_user)):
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

