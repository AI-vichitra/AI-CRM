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

  it("saves a stage to the tender's Status, as the tab has no Stage column", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([metro]) });

    await user.selectOptions(within(tenderRow("Signage design")).getAllByRole("combobox")[0], "Won");

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Status: "Won" }), "Govt Tender ");
    expect(vi.mocked(api.updateLead).mock.calls[0][1]).not.toHaveProperty("Stage");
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
    expect(screen.getByText("No tenders match the selected filters.")).toBeTruthy();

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
