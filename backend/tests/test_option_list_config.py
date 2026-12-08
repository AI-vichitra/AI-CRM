"""
The five option-list config keys (requirement_options, pr_requirement_options, category_options,
cog_poc_options, govt_tender_stage_options) follow a different rule than the rest of the settings
file: a present key -- even an empty list -- is authoritative, and only a genuinely absent key falls
back to the frontend's hardcoded presets. That's what makes deleting every option possible.
run_startup_migrations() seeds each key from its presets once per install, so existing settings files
keep showing what they already showed before this rule existed, without undoing a deliberate later
deletion.
"""
import json
from pathlib import Path

from app.config import settings
from app.services import config_service

settings_file = Path(settings.config_store_path)


def test_a_key_the_file_never_had_is_absent_from_load_config_not_defaulted_to_empty():
    config_service.save_config({"sheet_url": "https://x"})

    loaded = config_service.load_config()

    for key in (
        "requirement_options", "pr_requirement_options", "category_options", "cog_poc_options",
        "govt_tender_stage_options",
    ):
        assert key not in loaded


def test_an_explicitly_emptied_key_stays_empty_and_is_not_defaulted():
    config_service.save_config({"sheet_url": "https://x", "requirement_options": []})

    assert config_service.load_config()["requirement_options"] == []


def test_the_migration_seeds_every_preset_into_a_fresh_install():
    config_service.save_config({"sheet_url": "https://x"})

    config_service.run_startup_migrations()

    loaded = config_service.load_config()
    assert loaded["pr_requirement_options"] == ["PR", "Video Production", "ATL", "BTL", "Recruitment and Training"]
    assert loaded["category_options"] == ["Project", "Retainer"]
    assert "Social Media" in loaded["requirement_options"]
    assert "Prachi" in loaded["cog_poc_options"]
    assert "Tender Identified" in loaded["govt_tender_stage_options"]


def test_the_migration_keeps_an_existing_custom_value_alongside_the_presets():
    config_service.save_config({"sheet_url": "https://x", "requirement_options": ["test"]})

    config_service.run_startup_migrations()

    options = config_service.load_config()["requirement_options"]
    assert "test" in options
    assert "Social Media" in options


def test_the_migration_fills_an_empty_list_with_the_presets():
    config_service.save_config({"sheet_url": "https://x", "category_options": [], "cog_poc_options": []})

    config_service.run_startup_migrations()

    loaded = config_service.load_config()
    assert loaded["category_options"] == ["Project", "Retainer"]
    assert loaded["cog_poc_options"] == ["Prachi", "Anoop", "Kanika", "Daksh", "Shaurya", "Deepakshi"]


def test_the_migration_runs_only_once_so_a_later_deletion_is_not_undone():
    config_service.save_config({"sheet_url": "https://x"})
    config_service.run_startup_migrations()

    # An admin deletes every option from the picker after the migration has already run once.
    config_service.update_config({"category_options": [], "cog_poc_options": []})
    config_service.run_startup_migrations()  # e.g. the server restarts

    loaded = config_service.load_config()
    assert loaded["category_options"] == []
    assert loaded["cog_poc_options"] == []


def test_the_migration_does_not_duplicate_a_preset_already_present_case_insensitively():
    config_service.save_config({"sheet_url": "https://x", "category_options": ["project"]})

    config_service.run_startup_migrations()

    options = config_service.load_config()["category_options"]
    assert options.count("project") + options.count("Project") == 1
    assert "Retainer" in options


def test_the_migration_records_a_marker_so_it_does_not_reseed_on_a_second_run():
    config_service.save_config({"sheet_url": "https://x"})
    config_service.run_startup_migrations()

    stored_after_first_run = json.loads(settings_file.read_text())
    assert "seed_option_lists_v1" in stored_after_first_run["_migrations"]

    config_service.run_startup_migrations()
    stored_after_second_run = json.loads(settings_file.read_text())
    assert stored_after_second_run["_migrations"].count("seed_option_lists_v1") == 1
