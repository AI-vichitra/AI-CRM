import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import CRMTable from "./CRMTable";

vi.mock("@/lib/api");

type Props = ComponentProps<typeof CRMTable>;

const HEADERS = ["Date", "Company", "Requirement", "Source", "Stage", "Status", "Cog POC"];

const acme = {
  Date: "10-11-2026",
  Company: "Acme",
  Requirement: "PR",
  Source: "LinkedIn",
  Stage: "Contacted",
  Status: "Warm",
  "Cog POC": "Asha",
  _row_num: 7,
  _sheet_tab: "Active Leads",
  _is_hidden: false,
};

function table(props: Partial<Props> = {}) {
  return (
    <CRMTable
      headers={HEADERS}
      rows={[acme]}
      visibleColumns={[]}
      columnOrder={[]}
      onSaveConfig={async () => {}}
      currentTab="active_leads"
      {...props}
    />
  );
}

describe("column settings", () => {
  it.each(["active_leads", "internal_leads", "pr_leads"])("are hidden on %s, where the columns are fixed", (currentTab) => {
    render(table({ currentTab }));

    expect(screen.queryByTitle("Configure Columns")).toBeNull();
  });

  it("are shown where they change the table", () => {
    render(table({ currentTab: "other", visibleColumns: ["Company"], columnOrder: HEADERS }));

    expect(screen.getByTitle("Configure Columns")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Company Name"]);
  });
});
