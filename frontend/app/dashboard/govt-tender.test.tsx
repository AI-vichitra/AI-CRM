import { render, screen, waitFor, within } from "@testing-library/react";
import { Toaster } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { goToScreen, govtTender, govtTenderTab, lead, openDashboard, sheet } from "./test-utils";

vi.mock("@/lib/api");

const metro = govtTender({ "Tender Name": "Metro Rail Corp", Requirement: "Signage design", Status: "Submitted", _row_num: 2 });
const council = govtTender({ "Tender Name": "City Council", Requirement: "Website revamp", _row_num: 3 });
const oldBid = lead({ Company: "Old Bid", Requirement: "Old tender", Source: "Tender", _row_num: 3 });
const tenderRow = (name: string) => screen.getByRole("button", { name }).closest("tr")!;
const loadedTabs = () => vi.mocked(api.getSheetData).mock.calls.map(([, tab]) => tab);

describe("the Government screen", () => {
  it("shows the tenders of the Govt Tender tab, by authority and requirement, and not Active Leads' tenders", async () => {
    await openDashboard("tenders", {
      "Active Leads": [lead({ Company: "Acme" }), oldBid],
      "Govt Tender": govtTenderTab([metro, council]),
    });

    expect(within(tenderRow("Signage design")).getByText("Metro Rail Corp")).toBeTruthy();
    expect(within(tenderRow("Website revamp")).getByText("City Council")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Old tender" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("2 Tenders");
  });

  it("shows a dash for a tender with no requirement, blank or whitespace-only, like the other empty cells", async () => {
    // "Tender Name" doubles as the tender's Client/Organization in this sheet (see nameCol), and is
    // itself a fallback for the description cell, so it's blanked out too to isolate the dash case.
    const blank = govtTender({ "Tender Name": "", Requirement: "", _row_num: 2 });
    const whitespace = govtTender({ "Tender Name": "", Requirement: "   ", _row_num: 3 });
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([blank, whitespace]) });

    const buttons = screen.getAllByTitle("Open Tender Detail Page");
    expect(buttons).toHaveLength(2);
    expect(buttons.map((b) => b.textContent)).toEqual(["—", "—"]);
  });

  // From main (2a48629). After the merge (b1c2f04) its icon wasn't imported, so a tender with a link broke the screen.
  it("links a tender's Brief Link from its row", async () => {
    const linked = govtTender({ ...metro, "Brief Link": "https://tenders.example/123" });
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([linked]) });

    const link = within(tenderRow("Signage design")).getByTitle("Open tender source link");
    expect(link.getAttribute("href")).toBe("https://tenders.example/123");
  });

  it("doesn't make a Brief Link that isn't a web address into a link", async () => {
    const script = govtTender({ ...metro, "Brief Link": "javascript:alert(document.cookie)" });
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([script]) });

    expect(within(tenderRow("Signage design")).queryByTitle("Open tender source link")).toBeNull();
  });

  it("adds a new tender to the Govt Tender tab, with only the tab's own columns", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.click(screen.getByRole("button", { name: "+ New Tender" }));
    await user.type(screen.getByPlaceholderText(/NCERT/), "Port Trust");
    await user.type(screen.getByPlaceholderText(/Website Revamp/), "Brand film");
    await user.type(document.querySelector("input[type=date]:required")!, "2026-12-10");
    await user.click(screen.getByRole("button", { name: "Save Tender" }));

    await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.addLead).mock.calls[0]).toEqual([
      { Date: "2026-11-15", "Tender Name": "Port Trust", Requirement: "Brand film", "Due On": "2026-12-10", Status: "Active" },
      "Govt Tender",
      true,
    ]);
  });

  it("saves a stage to its own Stage column, not Status - even though this tab started without one", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[0], "Won");

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    // Status, "Submitted" on this tender, is untouched by the stage edit.
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Stage: "Won", Status: "Submitted" }), "Govt Tender ");
  });

  it("saves a status without touching the tender's stage", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[1], "Internal Discussion");

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Status: "Internal Discussion" }), "Govt Tender ");
    expect(vi.mocked(api.updateLead).mock.calls[0][1]).not.toHaveProperty("Stage");
  });
});

describe("the CRM table's column mapping to the Govt Tender sheet", () => {
  it("maps Client, Date of Entry, Tender Name and Submission Date from Tender Name, Date, Requirement and Due On", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    const row = tenderRow("Signage design");
    expect(within(row).getByText("Metro Rail Corp")).toBeTruthy(); // Client <- Tender Name
    expect(within(row).getByText("05/11/2026")).toBeTruthy(); // Date of Entry <- Date
    expect(within(row).getByTitle("Open Tender Detail Page").textContent).toBe("Signage design"); // Tender Name <- Requirement
    expect(within(row).getByText("01/12/2026")).toBeTruthy(); // Submission Date <- Due On
    expect(within(row).getAllByRole("combobox")[0].closest("td")).toBeTruthy(); // Stage/Status still render as dropdowns
  });

  it("shows a dash for Tender Id, Category, Tender Value and Bid Opening Date - this sheet has no such columns", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    const cells = within(tenderRow("Signage design")).getAllByRole("cell");
    expect(cells[0].textContent).toBe("—"); // Tender Id
    expect(cells[4].textContent).toBe("—"); // Category
    expect(cells[5].textContent).toBe("—"); // Tender Value
    expect(cells[7].textContent).toBe("—"); // Bid Opening Date
  });

  it("reads Category, Tender Value and Bid Opening Date when the sheet does have them", async () => {
    const headers = ["Date", "Tender Name", "Brief Link", "Requirement", "Due On", "Status", "Category", "Tender Value", "Bid Opening Date"];
    const row = {
      Date: "05-11-2026", "Tender Name": "Metro Rail Corp", "Brief Link": "", Requirement: "Signage design",
      "Due On": "01-12-2026", Status: "Submitted", Category: "Signage", "Tender Value": "500000",
      "Bid Opening Date": "10-12-2026", _row_num: 2, _sheet_tab: "Govt Tender ", _is_hidden: false,
    };
    await openDashboard("tenders", { "Govt Tender": sheet([row], { headers }) });

    const cells = within(tenderRow("Signage design")).getAllByRole("cell");
    expect(cells[4].textContent).toBe("Signage");
    expect(cells[5].textContent).toContain("5.00 L");
    expect(cells[7].textContent).toContain("10/12/2026");
  });
});

describe("the Status dropdown's options", () => {
  it("offers exactly Won, Lost, Not Eligible, Submitted, Internal Discussion, plus Add New", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    const statusSelect = within(tenderRow("Signage design")).getAllByRole("combobox")[1] as HTMLSelectElement;
    const optionLabels = Array.from(statusSelect.options).map((o) => o.textContent);
    expect(optionLabels).toEqual([
      "-- Status --", "Won", "Lost", "Not Eligible", "Submitted", "Internal Discussion", "+ Add New...",
    ]);
  });

  it("saves a custom value typed through Add New to the Status column", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[1], "+ Add New...");
    await user.type(screen.getByPlaceholderText("New status..."), "Awaiting Clarification{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Status: "Awaiting Clarification" }), "Govt Tender ");
  });

  it("doesn't save anything if Add New is cancelled", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[1], "+ Add New...");
    await user.type(screen.getByPlaceholderText("New status..."), "Awaiting Clarification{Enter}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(api.updateLead).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText("New status...")).toBeNull();
  });

  it("adds a status typed through Add New to every row's options, without changing another row's selected value", async () => {
    const otherRow = govtTender({ "Tender Name": "City Council", Requirement: "Website revamp", Status: "", _row_num: 3 });
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro, otherRow]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[1], "+ Add New...");
    await user.type(screen.getByPlaceholderText("New status..."), "Awaiting Clarification{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));

    const otherStatus = within(tenderRow("Website revamp")).getAllByRole("combobox")[1] as HTMLSelectElement;
    const optionLabels = Array.from(otherStatus.options).map((o) => o.textContent);
    expect(optionLabels).toEqual([
      "-- Status --", "Won", "Lost", "Not Eligible", "Submitted", "Internal Discussion", "Awaiting Clarification", "+ Add New...",
    ]);
    // This row had no status set, and adding the option to row 1 must not select it for row 2.
    expect(otherStatus.value).toBe("");
  });
});

describe("the Stage dropdown's options", () => {
  it("shows a stage the admin added from the Option Lists panel, with no row-level action needed", async () => {
    // Same config key (govt_tender_stage_options) OptionListManager.tsx's "Stage — Government/Tender"
    // section edits - this is what makes an admin-added stage appear here live, no reload: both read
    // the same backend-persisted list.
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) }, () => {
      vi.mocked(api.getDashboardSummary).mockResolvedValue({
        configured: true, kpis: [], headers: [], visible_columns: [], column_order: [], graphs: [],
        mandatory_columns: [], outbound_sources: ["LinkedIn"], inbound_sources: ["Website"],
        govt_tender_stage_options: [
          "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
          "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
          "Financial Evaluation", "Won", "Lost", "Pre-Qualification",
        ],
      });
    });

    const row = await waitFor(() => tenderRow("Signage design"));
    const stageSelect = within(row).getAllByRole("combobox")[0] as HTMLSelectElement;
    const optionLabels = Array.from(stageSelect.options).map((o) => o.textContent);
    expect(optionLabels).toContain("Pre-Qualification");
  });

  it("falls back to the base pipeline when the admin hasn't saved an override, deleting none of it", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    const stageSelect = within(tenderRow("Signage design")).getAllByRole("combobox")[0] as HTMLSelectElement;
    const optionLabels = Array.from(stageSelect.options).map((o) => o.textContent);
    expect(optionLabels).toEqual([
      "Tender Identified", "Under Review", "Qualification Check", "Bid Decision Pending",
      "Approved for Bidding", "Proposal Preparation", "Submitted", "Technical Evaluation",
      "Financial Evaluation", "Won", "Lost", "+ Add New...",
    ]);
  });

  it("saves a custom value typed through Add New to its own Stage column", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[0], "+ Add New...");
    await user.type(screen.getByPlaceholderText("New stage..."), "Pre-Qualification{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    // Status, "Submitted" on this tender, is untouched by the stage edit.
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Stage: "Pre-Qualification", Status: "Submitted" }), "Govt Tender ");
  });

  it("adds a stage typed through Add New to every row's options, without changing another row's selected value", async () => {
    const otherRow = govtTender({ "Tender Name": "City Council", Requirement: "Website revamp", _row_num: 3 });
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro, otherRow]) });

    // This list is admin-managed (see OptionListManager's "Stage — Government/Tender" section) and
    // persisted via api.updateConfig; saving a stage reloads the summary, so the reload must see what
    // was just persisted, the way the real backend would - a plain static mock would silently drop it.
    let savedStages: string[] | undefined;
    vi.mocked(api.updateConfig).mockImplementation(async (patch: any) => {
      if (patch.govt_tender_stage_options) savedStages = patch.govt_tender_stage_options;
      return {} as any;
    });
    vi.mocked(api.getDashboardSummary).mockImplementation(async () => ({
      configured: true, kpis: [], headers: [], visible_columns: [], column_order: [], graphs: [],
      mandatory_columns: [], outbound_sources: ["LinkedIn"], inbound_sources: ["Website"],
      govt_tender_stage_options: savedStages,
    }));

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[0], "+ Add New...");
    await user.type(screen.getByPlaceholderText("New stage..."), "Pre-Qualification{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));

    const otherStage = () => within(tenderRow("Website revamp")).getAllByRole("combobox")[0] as HTMLSelectElement;
    await waitFor(() => {
      const optionLabels = Array.from(otherStage().options).map((o) => o.textContent);
      expect(optionLabels).toContain("Pre-Qualification");
    });
    // Neither row had a Stage column to begin with, so both default to "Tender Identified" - adding
    // the option to row 1 must not change row 2's own selected stage.
    expect(otherStage().value).toBe("Tender Identified");
  });
});

describe("Eligible Tenders (by Status, not Stage)", () => {
  const eligible = govtTender({ "Tender Name": "Metro Rail Corp", Requirement: "Eligible one", Status: "Internal Discussion", "Tender Value": "500000", _row_num: 2 });
  const blank = govtTender({ "Tender Name": "City Council", Requirement: "Blank status", Status: "", "Tender Value": "300000", _row_num: 3 });
  const notEligible = govtTender({ "Tender Name": "Port Trust", Requirement: "Rejected one", Status: "Not Eligible", "Tender Value": "900000", _row_num: 4 });
  const notEligibleCasing = govtTender({ "Tender Name": "Harbour Board", Requirement: "Rejected two", Status: " not eligible ", "Tender Value": "1000000", _row_num: 5 });

  it("counts every tender except Not Eligible (case/space-insensitive) - blanks count as eligible", async () => {
    await openDashboard("tenders", {
      "Govt Tender": govtTenderTab([eligible, blank, notEligible, notEligibleCasing]),
    });

    const card = screen.getByText("Eligible Tenders").closest("div")!.parentElement!;
    expect(within(card).getByText("2")).toBeTruthy();
    // The sub-line sums only the eligible subset (500000 + 300000), not all four tenders.
    expect(within(card).getByText(/Val:/).textContent).toContain("8.00 L");
    expect(screen.getByRole("button", { name: "Eligible (2)" })).toBeTruthy();
  });

  it("the Eligible table tab shows exactly the KPI card's tenders - the two counts can't disagree", async () => {
    const user = await openDashboard("tenders", {
      "Govt Tender": govtTenderTab([eligible, blank, notEligible]),
    });

    await user.click(screen.getByRole("button", { name: "Eligible (2)" }));

    expect(screen.getByRole("button", { name: "Eligible one" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Blank status" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rejected one" })).toBeNull();
  });

  it("clicking the KPI card applies the same filter as the table tab", async () => {
    const user = await openDashboard("tenders", {
      "Govt Tender": govtTenderTab([eligible, notEligible]),
    });

    await user.click(screen.getByText("Eligible Tenders"));

    expect(screen.getByRole("button", { name: "Eligible one" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rejected one" })).toBeNull();
  });
});

describe("the two visual sections hidden from the Government tab", () => {
  it("doesn't render Tender Bid Values by Organization or Stage Distribution", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro, council]) });

    expect(screen.queryByText("Tender Bid Values by Organization")).toBeNull();
    expect(screen.queryByText("Stage Distribution")).toBeNull();
  });
});

describe("the 'All time' label", () => {
  it("shows a static, non-interactive label instead of a Timeline filter", async () => {
    await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    const label = screen.getByText("All time");
    expect(label.closest("button")).toBeNull();
    expect(label.closest("[title]")?.getAttribute("title")).toMatch(/aren't date-filtered/);
  });
});

describe("loading the Govt Tender tab", () => {
  it("only happens on the screens that show tenders", async () => {
    await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
    await goToScreen("internal_leads");
    await goToScreen("pr_leads");
    expect(loadedTabs()).not.toContain("Govt Tender");

    await goToScreen("dashboard");
    await waitFor(() => expect(loadedTabs()).toContain("Govt Tender"));
  });

  it("leaves the rest of the CRM working when the tab can't be loaded", async () => {
    await openDashboard("tenders", { "Active Leads": [lead({ Company: "Acme" })] }, () =>
      vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab = "Active Leads") => {
        if (tab === "Govt Tender") throw new Error("Server exploded");
        return sheet(tab === "Active Leads" ? [lead({ Company: "Acme" })] : []);
      })
    );
    expect(await screen.findByText("No tenders match the selected filters.")).toBeTruthy();

    await goToScreen("active_leads");
    expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
  });

  it("doesn't add a new tender while the tab's columns aren't known, and keeps what was typed", async () => {
    render(<Toaster />);
    const user = await openDashboard("tenders", {}, () =>
      vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab = "Active Leads") => {
        if (tab === "Govt Tender") throw new Error("Server exploded");
        return sheet([lead({ Company: "Acme" })]);
      })
    );

    await user.click(screen.getByRole("button", { name: "+ New Tender" }));
    await user.type(screen.getByPlaceholderText(/NCERT/), "Port Trust");
    await user.type(screen.getByPlaceholderText(/Website Revamp/), "Brand film");
    await user.type(document.querySelector("input[type=date]:required")!, "2026-12-10");
    await user.click(screen.getByRole("button", { name: "Save Tender" }));

    expect(await screen.findAllByText(/Govt Tender tab hasn't loaded/)).not.toHaveLength(0);
    expect(api.addLead).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Port Trust")).toBeTruthy();
  });

  it("shows no tenders when the sheet has no such tab, and the server sends the main tab instead", async () => {
    const acme = lead({ Company: "Acme" });
    await openDashboard("tenders", { "Active Leads": [acme], "Govt Tender": [acme] });

    expect(screen.getByText("No tenders match the selected filters.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "SEO/GEO/AEO" })).toBeNull();
  });
});
