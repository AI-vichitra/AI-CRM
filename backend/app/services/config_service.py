import copy, json, os, threading
from app.config import settings

DEFAULT_CONFIG = {
    "sheet_url": "",
    "sheet_id": "",
    "sheet_range": "Active Leads",
    "sheet_tabs": ["Active Leads", "PR Leads", "Internal Leads"],
    "visible_columns": [],      # [] = all visible
    "column_order": [],
    "graphs": [],                # [{ id, type, x_col, y_col, title }]
    "report_recipients": [],     # List of emails to receive daily summary at 10:00 AM IST
    "mandatory_columns": [],     # List of column names that are mandatory in lead forms
    "outbound_sources": ["LinkedIn"], # List of lead sources classified as Outbound (others are Inbound)
    "requirement_options": [],   # Custom Requirement values added via "+ Add New" in the leads table
    "pr_requirement_options": [],  # Same, but for the PR Leads tab, which has its own Requirement list
    "category_options": [],      # Custom Category ("Type of Project") values added via "+ Add New"
    "cog_poc_options": [],       # Custom Cog POC values added via "+ Add New" in the leads table
}

def _path(): return settings.config_store_path

# Requests run at the same time. Without this, two updates could undo each other, and Windows can't replace
# a file that's being read. It's reentrant because an update loads and saves while holding it.
_lock = threading.RLock()

def _load_stored() -> dict:
    """Exactly what the settings file holds, without defaults."""
    with _lock:
        try:
            with open(_path(), "r") as f:
                return json.load(f)
        except FileNotFoundError:
            save_config(DEFAULT_CONFIG)
            return copy.deepcopy(DEFAULT_CONFIG)
        except (OSError, ValueError) as err:
            # Using the defaults here would remove the sheet link and send test emails to the real team.
            raise RuntimeError("The settings file couldn't be read, so it was left unchanged.") from err

def load_config() -> dict:
    # A config persisted before a key existed (e.g. requirement_options) must still resolve to
    # its default instead of being absent from the response.
    merged = copy.deepcopy(DEFAULT_CONFIG)
    merged.update(_load_stored())
    return merged

def save_config(config: dict):
    """Save to a new file first, so a failed save or a crash can't leave an empty file or half of one."""
    with _lock:
        tmp_path = f"{_path()}.tmp"
        with open(tmp_path, "w") as f:
            json.dump(config, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, _path())

def update_config(partial: dict) -> dict:
    with _lock:
        # Save only what was stored plus this change. Saving the merged defaults would freeze them
        # into the file, so a later change to DEFAULT_CONFIG would never reach this install.
        stored = _load_stored()
        stored.update(partial)
        save_config(stored)
        merged = copy.deepcopy(DEFAULT_CONFIG)
        merged.update(stored)
        return merged
