HEADINGS = ["Date", "Company", "Status"]


def test_loaded_leads_keep_their_sheet_row_number_and_hidden_flag(use_sheet, load):
    use_sheet(
        {"Active Leads": [HEADINGS, ["01-11-2026", "Acme", "Hot"], ["OCTOBER LEADS"], ["02-11-2026", "Globex", "Warm"]]},
        hidden={"Active Leads": {4}},
    )

    rows = load("Active Leads")

    # The single-cell divider is skipped, but Globex must still point at sheet row 4.
    assert [(r["Company"], r["_row_num"], r["_is_hidden"]) for r in rows] == [("Acme", 2, False), ("Globex", 4, True)]
