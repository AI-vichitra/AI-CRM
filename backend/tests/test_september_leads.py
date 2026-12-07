import pytest

SEPTEMBER = "Active Leads from Sept "


@pytest.mark.parametrize("lead, lead_status, stage", [
    ("Cold", "", "Discovery"),
    ("Cold", "Contacted", "Contacted"),
    ("Cold", "Lost", "Lost"),
    ("Cold", "Dead", "Lost"),
    ("Lost", "", "Lost"),
    ("Dead", "Contacted", "Lost"),
    ("Won", "", "Won"),
])
def test_stage_of_a_september_lead(use_sheet, load, lead, lead_status, stage):
    use_sheet({
        "Active Leads": [["Date", "Company", "Stage", "Status"]],
        SEPTEMBER: [["S. No.", "Date", "Company", "Lead", "Lead Status"], ["1", "01-11-2026", "Acme", lead, lead_status]],
    })

    [row] = load("Active Leads")

    assert (row["Company"], row["Stage"], row["Lead Status"], row["Status"]) == ("Acme", stage, stage, lead)


def test_mailora_stage_matches_the_sheets_lead_status(use_sheet, load):
    """The sheet said 'Contacted'; the old remark-sniffing derivation showed 'Meeting Scheduled' instead."""
    use_sheet({
        "Active Leads": [["Date", "Company", "Stage", "Status"]],
        SEPTEMBER: [
            ["Company", "Lead", "Lead Status", "Remarks /Updates"],
            ["Mailora LLC", "Cold", "Contacted", "Virtual Call done / budget too low for performance marketing "],
        ],
    })

    [row] = load("Active Leads")

    assert row["Stage"] == "Contacted"
