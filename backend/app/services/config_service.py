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
    # requirement_options, pr_requirement_options, category_options, cog_poc_options and
    # govt_tender_stage_options are deliberately NOT defaulted here: for these five, whether the key is
    # present in the stored file is itself the signal. Present (even []) means the admin's picker list
    # is authoritative; absent means "use the hardcoded presets", which is what callers fall back to
    # when load_config() omits the key. Defaulting them here would make every install "present", so a
    # deliberately emptied list could never stay empty.
}

# Kept in sync with the preset constants in frontend/lib/lead-options.ts (and CRMTable.tsx's
# CATEGORY_BASE_OPTIONS) -- used only by the startup migration below, to seed a fresh or
# pre-existing settings file so its option lists start out matching what the UI already showed
# before this file could hold them.
_OPTION_LIST_PRESETS = {
    "requirement_options": [
        "Social Media", "Website Design & Development", "Performance Marketing", "Branding",
        "Strategy", "AEO/GEO/SEO", "Influencer Marketing", "B2B", "Packaging", "ORM", "Creative Agency",
    ],
    "pr_requirement_options": ["PR", "Video Production", "ATL", "BTL", "Recruitment and Training"],
    "category_options": ["Project", "Retainer"],
    "cog_poc_options": ["Prachi", "Anoop", "Kanika", "Daksh", "Shaurya", "Deepakshi"],
    # Scoped to the "Govt Tender" tab only (see TenderDashboardView's stageOptions/onAddStageOption) -
    # unrelated to any other tab's Stage field.
    "govt_tender_stage_options": [
        "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
        "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
        "Financial Evaluation", "Won", "Lost",
    ],
}

_SEED_OPTION_LISTS_MIGRATION = "seed_option_lists_v1"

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
    # A config persisted before a key existed must still resolve to its default instead of being
    # absent from the response. This does NOT apply to the four option-list keys (see DEFAULT_CONFIG) --
    # their absence here is meaningful and must reach callers as absence, not as [].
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

def run_startup_migrations():
    """
    One-time fixups for a settings file that predates a feature. Each migration runs at most once per
    install -- tracked by id in the file's own "_migrations" list -- so it never undoes a deliberate
    later change (e.g. an admin emptying an option list via the picker must see it stay empty on restart).

    seed_option_lists_v1: the four option-list keys used to always be defaulted to [] by DEFAULT_CONFIG,
    so a list could only ever gain values, never lose them (deletion was impossible). Now that a present
    key is authoritative and an absent one falls back to the presets, this seeds any preset not already
    in each key (covering the key being absent, [], or holding only custom values) so existing installs
    keep showing what they already showed, while leaving any custom values already stored (e.g.
    requirement_options' "test") in place alongside the presets rather than replacing them.
    """
    with _lock:
        stored = _load_stored()
        applied = stored.setdefault("_migrations", [])
        if _SEED_OPTION_LISTS_MIGRATION in applied:
            return

        changed = False
        for key, presets in _OPTION_LIST_PRESETS.items():
            existing = stored.get(key) or []
            missing = [p for p in presets if not any(p.lower() == e.lower() for e in existing)]
            if missing:
                stored[key] = existing + missing
                changed = True
                print(f"[Migration:{_SEED_OPTION_LISTS_MIGRATION}] Seeded '{key}' with: {missing}")

        applied.append(_SEED_OPTION_LISTS_MIGRATION)
        save_config(stored)
        if not changed:
            print(f"[Migration:{_SEED_OPTION_LISTS_MIGRATION}] Nothing to seed; marker recorded.")
