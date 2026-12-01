import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import FollowUpDashboardView from "./FollowUpDashboardView";

it("shows a note once when the lead has it under several names", () => {
  const lead = {
    Company: "Acme",
    Stage: "Contacted",
    Status: "Warm",
    "Follow up date": "01-12-2026",
    "Last Update": "Call back",
    "Remarks /Updates": "Call back",
    "Message from Prospect": "Interested",
    _row_num: 2,
    _sheet_tab: "Active Leads",
  };
  const headers = Object.keys(lead).filter((name) => !name.startsWith("_"));

  render(<FollowUpDashboardView sheetData={{ headers, rows: [lead], total: 1, configured: true }} />);

  expect(screen.getByTitle("Call back • Message from Prospect: Interested")).toBeTruthy();
});
