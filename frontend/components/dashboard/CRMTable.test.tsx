import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

describe("changing a lead's stage in the table", () => {
  const stage = () => screen.getAllByRole<HTMLSelectElement>("combobox")[0];

  function pendingSaves() {
    const finish: (() => void)[] = [];
    const onQuickUpdate = () => new Promise<void>((resolve) => finish.push(resolve));
    return { finish, onQuickUpdate };
  }

  it.each([
    { result: "works", onQuickUpdate: async () => {} },
    { result: "fails", onQuickUpdate: () => Promise.reject(new Error("offline")) },
  ])("shows the sheet's latest value after the save $result", async ({ onQuickUpdate }) => {
    const { rerender } = render(table({ onQuickUpdate }));
    await userEvent.selectOptions(stage(), "Won");

    rerender(table({ onQuickUpdate, rows: [{ ...acme, Stage: "Lost" }] }));

    expect(stage().value).toBe("Lost");
  });

  it("shows the new value on that lead only, not on the same row number of another tab", async () => {
    const { onQuickUpdate } = pendingSaves();
    const { rerender } = render(table({ onQuickUpdate }));

    await userEvent.selectOptions(stage(), "Won");
    expect(stage().value).toBe("Won");

    rerender(table({ onQuickUpdate, currentTab: "pr_leads", rows: [{ ...acme, Company: "Herald", _sheet_tab: "PR Leads" }] }));
    expect(stage().value).toBe("Contacted");
  });

  it("keeps showing a newer choice when an earlier save finishes first", async () => {
    const { finish, onQuickUpdate } = pendingSaves();
    render(table({ onQuickUpdate }));
    await userEvent.selectOptions(stage(), "Won");
    await userEvent.selectOptions(stage(), "Lost");

    await act(async () => finish[0]());
    expect(stage().value).toBe("Lost");

    await act(async () => finish[1]());
    expect(stage().value).toBe("Contacted");
  });
});
