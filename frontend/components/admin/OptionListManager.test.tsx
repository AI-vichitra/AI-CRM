import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OptionListManager from "./OptionListManager";
import { api } from "@/lib/api";
import type { Config, SheetData } from "@/lib/types";

vi.mock("@/lib/api");

const baseConfig: Config = {
  sheet_url: "local_db",
  sheet_range: "Sheet1",
  visible_columns: [],
  column_order: [],
  graphs: [],
};

function sheet(rows: Record<string, any>[]): SheetData {
  return { headers: [], rows, total: rows.length, configured: true };
}

function row(tab: string, rowNum: number, fields: Record<string, any>) {
  return { Company: "Acme", _row_num: rowNum, _sheet_tab: tab, _row_version: "v1", ...fields };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getConfig).mockResolvedValue(baseConfig);
  vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => sheet([]));
  vi.mocked(api.updateConfig).mockImplementation(async (patch) => ({ ...baseConfig, ...patch } as Config));
  vi.mocked(api.updateLead).mockResolvedValue({ ok: true } as any);
});

const section = (title: string) => screen.getByText(title).closest("div.space-y-3") as HTMLElement;

describe("fresh install (no option-list config keys at all)", () => {
  it("shows the full preset list for every section", async () => {
    render(<OptionListManager />);

    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const cogPoc = within(section("Cog POC"));
    for (const preset of ["Prachi", "Anoop", "Kanika", "Daksh", "Shaurya", "Deepakshi"]) {
      expect(cogPoc.getByText(preset)).toBeTruthy();
    }
    const category = within(section("Category (Type of Project)"));
    expect(category.getByText("Project")).toBeTruthy();
    expect(category.getByText("Retainer")).toBeTruthy();

    const stage = within(section("Stage — Government/Tender"));
    for (const preset of [
      "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
      "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
      "Financial Evaluation", "Won", "Lost",
    ]) {
      expect(stage.getByText(preset)).toBeTruthy();
    }
  });
});

describe("a config key that's present but empty", () => {
  it("is authoritative - no presets are shown", async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ ...baseConfig, category_options: [] });
    render(<OptionListManager />);

    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    expect(category.queryByText("Project")).toBeNull();
    expect(category.queryByText("Retainer")).toBeNull();
    expect(category.getByText(/No options/)).toBeTruthy();
  });
});

describe("usage counts", () => {
  it("counts leads whose cell holds the option, scanning only that list's tabs", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => {
      if (tab === "Active Leads") {
        return sheet([
          row("Active Leads", 2, { "Cog POC": "Prachi + Anoop" }),
          row("Active Leads", 3, { "Cog POC": "Anoop" }),
        ]);
      }
      if (tab === "PR Leads") return sheet([row("PR Leads", 2, { "Cog POC": "Anoop" })]);
      return sheet([]);
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const cogPoc = within(section("Cog POC"));
    expect(cogPoc.getByText("used in 3 leads")).toBeTruthy(); // Anoop: 2 Active Leads + 1 PR Leads
    expect(cogPoc.getByText("used in 1 lead")).toBeTruthy(); // Prachi
  });

  it("does not scan PR Leads for the main Requirement list, or vice versa", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => {
      if (tab === "PR Leads") return sheet([row("PR Leads", 2, { Requirement: "PR" })]);
      return sheet([]);
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const mainRequirement = within(section("Requirement — Active & Internal Leads"));
    const prRequirement = within(section("Requirement — PR Leads"));
    expect(await prRequirement.findByText("used in 1 lead")).toBeTruthy();
    expect(mainRequirement.getAllByText("used in 0 leads").length).toBeGreaterThan(0);
  });

  it("counts Stage only on the Govt Tender tab, ignoring the same text in another tab's Stage column", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => {
      if (tab === "Govt Tender") return sheet([row("Govt Tender", 2, { Stage: "Won" })]);
      // Active Leads has its own unrelated "Stage" field - must not be scanned by this list.
      if (tab === "Active Leads") return sheet([row("Active Leads", 2, { Stage: "Won" }), row("Active Leads", 3, { Stage: "Won" })]);
      return sheet([]);
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const stage = within(section("Stage — Government/Tender"));
    expect(await stage.findByText("used in 1 lead")).toBeTruthy();
  });
});

describe("Add", () => {
  it("rejects an empty value and a case-insensitive duplicate, and trims whitespace", async () => {
    const user = await (async () => {
      render(<OptionListManager />);
      await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
      return userEvent.setup();
    })();

    const category = within(section("Category (Type of Project)"));
    const input = category.getByPlaceholderText(/Add a new/);

    await user.type(input, "  project  ");
    await user.click(category.getByRole("button", { name: /Add/ }));
    expect(api.updateConfig).not.toHaveBeenCalled(); // "project" already matches preset "Project" case-insensitively

    await user.clear(input);
    await user.type(input, "Licensing");
    await user.click(category.getByRole("button", { name: /Add/ }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ category_options: ["Project", "Retainer", "Licensing"] }));
  });

  it("adds a new Stage option to the Govt Tender list, rejecting a case-insensitive duplicate", async () => {
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    const user = userEvent.setup();

    const stage = within(section("Stage — Government/Tender"));
    const input = stage.getByPlaceholderText(/Add a new/);

    await user.type(input, "won");
    await user.click(stage.getByRole("button", { name: /Add/ }));
    expect(api.updateConfig).not.toHaveBeenCalled(); // "won" already matches preset "Won" case-insensitively

    await user.clear(input);
    await user.type(input, "Pre-Qualification");
    await user.click(stage.getByRole("button", { name: /Add/ }));
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        govt_tender_stage_options: [
          "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
          "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
          "Financial Evaluation", "Won", "Lost", "Pre-Qualification",
        ],
      })
    );
  });
});

describe("Delete", () => {
  it("removes the option from the picker only, after an explicit confirm naming the usage count", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) =>
      tab === "Active Leads" ? sheet([row("Active Leads", 2, { "Type of Project": "Retainer" })]) : sheet([])
    );
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Remove "Retainer" from the picker'));

    expect(confirmSpy.mock.calls[0][0]).toContain("It does not change any existing lead");
    expect(confirmSpy.mock.calls[0][0]).toContain("1 lead(s) currently hold this value");
    expect(confirmSpy.mock.calls[0][0]).toContain("will keep showing");
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ category_options: ["Project"] }));
    expect(api.updateLead).not.toHaveBeenCalled();
  });

  it("does nothing when the confirm is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Remove "Project" from the picker'));

    expect(api.updateConfig).not.toHaveBeenCalled();
  });

  it("removes a Stage option naming tenders on the Govt Tender tab, and doesn't change a lead's existing value", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) =>
      tab === "Govt Tender" ? sheet([row("Govt Tender", 2, { Stage: "Won" })]) : sheet([])
    );
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const stage = within(section("Stage — Government/Tender"));
    await userEvent.click(stage.getByTitle('Remove "Won" from the picker'));

    expect(confirmSpy.mock.calls[0][0]).toContain("1 lead(s) currently hold this value");
    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        govt_tender_stage_options: [
          "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
          "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
          "Financial Evaluation", "Lost",
        ],
      })
    );
    expect(api.updateLead).not.toHaveBeenCalled();
  });
});

describe("Rename", () => {
  it("picker only: updates the config list and never touches any lead", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) =>
      tab === "Active Leads" ? sheet([row("Active Leads", 2, { "Type of Project": "Retainer" })]) : sheet([])
    );
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Rename "Retainer"'));
    const input = category.getByDisplayValue("Retainer");
    await userEvent.clear(input);
    await userEvent.type(input, "Subscription");
    await userEvent.click(category.getByRole("button", { name: "Picker only" }));

    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ category_options: ["Project", "Subscription"] }));
    expect(api.updateLead).not.toHaveBeenCalled();
  });

  it("rename & migrate: previews the count, then on confirm rewrites every affected lead and the picker", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => {
      if (tab === "Active Leads") {
        return sheet([
          row("Active Leads", 2, { "Type of Project": "Retainer" }),
          row("Active Leads", 3, { "Type of Project": "Retainer" }),
        ]);
      }
      if (tab === "PR Leads") return sheet([row("PR Leads", 5, { "Type of Project": "Retainer" })]);
      return sheet([]);
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Rename "Retainer"'));
    const input = category.getByDisplayValue("Retainer");
    await userEvent.clear(input);
    await userEvent.type(input, "Subscription");
    await userEvent.click(category.getByRole("button", { name: "Rename & update leads" }));

    expect(category.getByText(/updates 3 lead\(s\) across 2 tab\(s\)/)).toBeTruthy();
    expect(api.updateLead).not.toHaveBeenCalled(); // not yet - this was only the preview

    await userEvent.click(category.getByRole("button", { name: "Confirm rename & update leads" }));

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(3));
    expect(api.updateLead).toHaveBeenCalledWith(2, { "Type of Project": "Subscription", _row_version: "v1" }, "Active Leads");
    expect(api.updateLead).toHaveBeenCalledWith(5, { "Type of Project": "Subscription", _row_version: "v1" }, "PR Leads");
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ category_options: ["Project", "Subscription"] }));
  });

  it("reports which leads failed and leaves them unchanged, without blocking the leads that succeeded", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) =>
      tab === "Active Leads"
        ? sheet([
            row("Active Leads", 2, { Company: "Acme", "Type of Project": "Retainer" }),
            row("Active Leads", 3, { Company: "Globex", "Type of Project": "Retainer" }),
          ])
        : sheet([])
    );
    vi.mocked(api.updateLead).mockImplementation(async (rowNum) => {
      if (rowNum === 3) throw new Error("conflict");
      return { ok: true } as any;
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Rename "Retainer"'));
    const input = category.getByDisplayValue("Retainer");
    await userEvent.clear(input);
    await userEvent.type(input, "Subscription");
    await userEvent.click(category.getByRole("button", { name: "Rename & update leads" }));
    await userEvent.click(category.getByRole("button", { name: "Confirm rename & update leads" }));

    await waitFor(() => expect(screen.getByText(/Globex \(Active Leads\)/)).toBeTruthy());
    expect(screen.getByText(/updated 1 lead/)).toBeTruthy();
  });

  it("rejects renaming to a name already in the list", async () => {
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const category = within(section("Category (Type of Project)"));
    await userEvent.click(category.getByTitle('Rename "Retainer"'));
    const input = category.getByDisplayValue("Retainer");
    await userEvent.clear(input);
    await userEvent.type(input, "project");
    await userEvent.click(category.getByRole("button", { name: "Picker only" }));

    expect(api.updateConfig).not.toHaveBeenCalled();
  });

  it("edits a Stage option, picker only: updates the config list and never touches any tender", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) =>
      tab === "Govt Tender" ? sheet([row("Govt Tender", 2, { Stage: "Won" })]) : sheet([])
    );
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const stage = within(section("Stage — Government/Tender"));
    await userEvent.click(stage.getByTitle('Rename "Won"'));
    const input = stage.getByDisplayValue("Won");
    await userEvent.clear(input);
    await userEvent.type(input, "Awarded");
    await userEvent.click(stage.getByRole("button", { name: "Picker only" }));

    await waitFor(() =>
      expect(api.updateConfig).toHaveBeenCalledWith({
        govt_tender_stage_options: [
          "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
          "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
          "Financial Evaluation", "Awarded", "Lost",
        ],
      })
    );
    expect(api.updateLead).not.toHaveBeenCalled();
  });

  it("edits a Stage option and migrates tenders: rewrites only Govt Tender rows, never another tab's", async () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab) => {
      if (tab === "Govt Tender") {
        return sheet([
          row("Govt Tender", 2, { "Tender Name": "Metro Rail", Stage: "Won" }),
          row("Govt Tender", 3, { "Tender Name": "City Council", Stage: "Won" }),
        ]);
      }
      // Another tab's own Stage value happens to be "Won" too - must be left alone, as this list
      // is scoped to the Govt Tender tab only.
      if (tab === "Active Leads") return sheet([row("Active Leads", 9, { Stage: "Won" })]);
      return sheet([]);
    });
    render(<OptionListManager />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());

    const stage = within(section("Stage — Government/Tender"));
    await userEvent.click(stage.getByTitle('Rename "Won"'));
    const input = stage.getByDisplayValue("Won");
    await userEvent.clear(input);
    await userEvent.type(input, "Awarded");
    await userEvent.click(stage.getByRole("button", { name: "Rename & update leads" }));

    expect(stage.getByText(/updates 2 lead\(s\) across 1 tab\(s\)/)).toBeTruthy();

    await userEvent.click(stage.getByRole("button", { name: "Confirm rename & update leads" }));

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(2));
    expect(api.updateLead).toHaveBeenCalledWith(2, { Stage: "Awarded", _row_version: "v1" }, "Govt Tender");
    expect(api.updateLead).toHaveBeenCalledWith(3, { Stage: "Awarded", _row_version: "v1" }, "Govt Tender");
    expect(api.updateLead).not.toHaveBeenCalledWith(9, expect.anything(), "Active Leads");
  });
});
