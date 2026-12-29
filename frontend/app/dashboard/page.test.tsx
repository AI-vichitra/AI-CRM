import { act, render, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { Toaster } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { goToScreen, govtTender, govtTenderTab, lead, openDashboard, renderDashboard, sheet } from "./test-utils";

vi.mock("@/lib/api");

// The user's decision (2 Dec 2026): every new lead made in the CRM goes to this tab, except PR leads and tenders
const NEW_LEADS_TAB = "Active Leads from Sept";

const rowFor = (company: string) => screen.getByRole("button", { name: company }).closest("tr")!;

async function editLead(user: UserEvent, company: string) {
  await user.click(within(rowFor(company)).getByTitle("Edit Lead"));
  await screen.findByRole("heading", { name: company });
}

async function addLead(user: UserEvent, company: string) {
  await user.click(screen.getByRole("button", { name: "+ Add Lead" }));
  await user.type(screen.getByPlaceholderText("Enter Company or Brand Name..."), company);
  await user.type(screen.getByPlaceholderText("Enter Company POC Name..."), "Meera");
  await user.clear(screen.getByPlaceholderText("Enter Cog POC Name..."));
  await user.type(screen.getByPlaceholderText("Enter Cog POC Name..."), "Asha");
  // The PR list starts with PR already chosen
  if (screen.queryByText("Select requirements...")) {
    await user.click(screen.getByText("Select requirements..."));
    await user.click(screen.getByText("Branding"));
  }
  await user.type(screen.getByPlaceholderText(/^Enter (Retainer Cost|Revenue Estimations)/), "50000");
  await user.click(screen.getByRole("button", { name: "Add Lead" }));
}

describe("saving leads", () => {
  const acme = lead({ Company: "Acme", _row_num: 7 });
  const herald = lead({ Company: "Herald", Source: "PR", _row_num: 7, _sheet_tab: "PR Leads" });
  const sheets = { "Active Leads": [acme], "PR Leads": [herald] };

  // Broken by the merge of main (b1c2f04), which dropped the line that says whether the new lead is a tender
  it("adds a new lead on Outbound to Active Leads from Sept", async () => {
    const user = await openDashboard("active_leads", sheets);

    await addLead(user, "Newco");

    await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
    expect(api.addLead).toHaveBeenCalledWith(expect.objectContaining({ Company: "Newco" }), NEW_LEADS_TAB);
    expect(api.updateLead).not.toHaveBeenCalled();
  });

  it.each([
    { edited: "Acme", from: "active_leads", addOn: "active_leads", savedTo: NEW_LEADS_TAB },
    { edited: "Herald", from: "pr_leads", addOn: "active_leads", savedTo: NEW_LEADS_TAB },
    { edited: "Acme", from: "active_leads", addOn: "pr_leads", savedTo: "PR Leads" },
  ])("adds a new lead to $savedTo on $addOn after $edited was edited", async ({ edited, from, addOn, savedTo }) => {
    const user = await openDashboard(from, sheets);
    await editLead(user, edited);
    await user.click(screen.getByTitle("Close"));
    await goToScreen(addOn);

    await addLead(user, "Newco");

    expect(api.updateLead).not.toHaveBeenCalled();
    expect(api.addLead).toHaveBeenCalledTimes(1);
    expect(api.addLead).toHaveBeenCalledWith(expect.objectContaining({ Company: "Newco" }), savedTo);
  });

  it("adds a new tender after a lead on another tab was edited", async () => {
    const user = await openDashboard("pr_leads", { ...sheets, "Govt Tender": govtTenderTab([]) });
    await editLead(user, "Herald");
    await user.click(screen.getByTitle("Close"));
    await goToScreen("tenders");

    await user.click(await screen.findByRole("button", { name: "+ New Tender" }));
    await user.type(screen.getByPlaceholderText(/NCERT/), "City Council");
    await user.type(screen.getByPlaceholderText(/Website Revamp/), "New website");
    await user.type(document.querySelector("input[type=date]:required")!, "2026-12-01");
    await user.click(screen.getByRole("button", { name: "Save Tender" }));

    expect(api.updateLead).not.toHaveBeenCalled();
    expect(api.addLead).toHaveBeenCalledTimes(1);
    expect(api.addLead).toHaveBeenCalledWith(
      expect.objectContaining({ "Tender Name": "City Council", Requirement: "New website" }), "Govt Tender", true
    );
  });

  it("saves an edit to the lead's own row and tab", async () => {
    const september = lead({ Company: "Globex", _row_num: 10003, _sheet_tab: "Active Leads from Sept " });
    const user = await openDashboard("active_leads", { "Active Leads": [acme, september] });
    await editLead(user, "Globex");
    await user.click(screen.getByTitle("Edit Lead Details"));
    await user.type(screen.getByPlaceholderText("Client contact person"), " Kumar");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(api.addLead).not.toHaveBeenCalled();
    expect(api.updateLead).toHaveBeenCalledTimes(1);
    expect(api.updateLead).toHaveBeenCalledWith(
      10003,
      expect.objectContaining({ Company: "Globex", "POC Name": "Ravi Kumar", _row_num: 10003 }),
      "Active Leads from Sept "
    );
  });

  it("doesn't save another lead's details with a lead that has the same row number", async () => {
    const user = await openDashboard("pr_leads", {
      "Active Leads": [lead({ Company: "Acme", _row_num: 7, "Follow up date": "20-11-2026" })],
      "PR Leads": [{ ...herald, Publication: "Daily Herald" }],
    });
    await editLead(user, "Herald");
    await user.click(screen.getByTitle("Close"));
    await goToScreen("followups");

    await user.click(within(await screen.findByRole("table")).getByTitle("Reschedule to Tomorrow"));

    expect(api.updateLead).toHaveBeenCalledTimes(1);
    const [rowNum, saved, tab] = vi.mocked(api.updateLead).mock.calls[0];
    expect([rowNum, tab]).toEqual([7, "Active Leads"]);
    expect(saved).toMatchObject({ Company: "Acme", "Follow up date": "16/11/2026" });
    expect(saved).not.toHaveProperty("Publication");
  });

  it("keeps showing the lead that was opened while an earlier save was finishing", async () => {
    const user = await openDashboard("active_leads", {
      "Active Leads": [acme, lead({ Company: "Globex", _row_num: 8 })],
    });
    let finishSave = () => {};
    vi.mocked(api.updateLead).mockReturnValue(
      new Promise((resolve) => {
        finishSave = () => resolve({ ok: true });
      })
    );
    await editLead(user, "Acme");
    await user.click(screen.getByTitle("Edit Lead Details"));
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await user.click(screen.getByTitle("Close"));
    await editLead(user, "Globex");

    finishSave();

    await waitFor(() => expect(api.getSheetData).toHaveBeenCalledWith(true, "Active Leads"));
    expect(screen.queryByRole("heading", { name: "Acme" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Globex" })).toBeTruthy();
  });
});

describe("total cards", () => {
  it.each([
    { card: "Won", company: "Winco" },
    { card: "Lost", company: "Losco" },
  ])("shows only $card leads in the table after clicking the $card card", async ({ card, company }) => {
    const user = await openDashboard("active_leads", {
      "Active Leads": [
        lead({ Company: "Winco", Stage: "Won", Status: "Hot", _row_num: 2 }),
        lead({ Company: "Losco", Stage: "Lost", Status: "Hot", _row_num: 3 }),
        lead({ Company: "Openco", Stage: "Contacted", Status: "Hot", _row_num: 4 }),
      ],
    });

    await user.click(screen.getByTitle(`Click to filter table by ${card}`));

    expect(screen.getAllByTitle("Edit Lead")).toHaveLength(1);
    expect(rowFor(company)).toBeTruthy();
  });

  it("counts Lost stages on Inbound and shows them only when the Lost card is selected", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(draw =>
      window.setTimeout(() => draw(performance.now() + 1000), 0)
    );
    const user = await openDashboard("internal_leads", {
      "Active Leads": [
        lead({ Company: "Lost lead", Source: "Website", Stage: "Lost", Status: "Cold", _row_num: 2 }),
        lead({ Company: "Legacy lead", Source: "Website", Stage: "", "Lead Status": " LOST ", _row_num: 3 }),
        lead({ Company: "Open lead", Source: "Website", Stage: "Contacted", Status: "Cold", _row_num: 4 }),
      ],
    });

    expect(rowFor("Open lead")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lost lead" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Legacy lead" })).toBeNull();

    const lostCard = screen.getByTitle("Click to filter table by Lost");
    const totalCard = screen.getByTitle("Click to clear filter and show all leads");
    expect(await within(lostCard).findByRole("heading", { name: "2" })).toBeTruthy();
    expect(await within(totalCard).findByRole("heading", { name: "3" })).toBeTruthy();

    await user.click(lostCard);
    expect(rowFor("Lost lead")).toBeTruthy();
    expect(rowFor("Legacy lead")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open lead" })).toBeNull();

    await user.click(totalCard);
    expect(rowFor("Open lead")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lost lead" })).toBeNull();
  });

  it("counts and filters Inbound leads with a Cold status in the selected date range", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(draw =>
      window.setTimeout(() => draw(performance.now() + 1000), 0)
    );
    const user = await openDashboard("internal_leads", {
      "Active Leads": [
        lead({ Company: "Cold prospect", Source: "Website", Status: " Cold ", _row_num: 2 }),
        lead({ Company: "Cold sheet lead", Source: "Website", Status: "", Lead: "cold", _row_num: 3 }),
        lead({ Company: "Lost prospect", Source: "Website", Stage: "Cold", Status: "Warm", _row_num: 4 }),
        lead({ Company: "Last month", Source: "Website", Date: "10-10-2026", Status: "Cold", _row_num: 5 }),
      ],
    });

    const coldCard = screen.getByTitle("Click to filter table by Cold");
    expect(await within(coldCard).findByRole("heading", { name: "2" })).toBeTruthy();
    await user.click(coldCard);

    expect(screen.getAllByTitle("Edit Lead")).toHaveLength(2);
    expect(rowFor("Cold prospect")).toBeTruthy();
    expect(rowFor("Cold sheet lead")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lost prospect" })).toBeNull();

    await user.click(screen.getByTitle("Click to filter table by Active Leads"));
    expect(rowFor("Cold prospect")).toBeTruthy();
    expect(rowFor("Cold sheet lead")).toBeTruthy();
  });
});

describe("the Outbound Contacted card", () => {
  const sheets = {
    "Active Leads": [
      lead({ Company: "Warmco", Stage: "Proposal sent", Status: "Hot", _row_num: 2 }),
      lead({ Company: "Talkco", Stage: "Contacted", Status: "Hot", _row_num: 3 }),
    ],
  };

  it("splits Contacted-stage leads out of Active Leads into their own card", async () => {
    const user = await openDashboard("active_leads", sheets);

    await user.click(screen.getByTitle("Click to filter table by Active Leads"));
    expect(rowFor("Warmco")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Talkco" })).toBeNull();

    await user.click(screen.getByTitle("Click to clear filter and show all leads"));
    await user.click(screen.getByTitle("Click to filter table by Contacted"));
    expect(rowFor("Talkco")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Warmco" })).toBeNull();
  });

  it("doesn't add a Contacted card on Inbound, and keeps counting Contacted-stage leads as Active there", async () => {
    const user = await openDashboard("internal_leads", {
      "Active Leads": [lead({ Company: "Talkco", Stage: "Contacted", Status: "Hot", Source: "Website", _row_num: 2 })],
    });

    expect(screen.queryByTitle("Click to filter table by Contacted")).toBeNull();

    await user.click(screen.getByTitle("Click to filter table by Active Leads"));
    expect(rowFor("Talkco")).toBeTruthy();
  });
});

describe("the edit window", () => {
  const sheets = {
    "Active Leads": [lead({ Company: "Acme", Stage: "Proposal sent", "Follow up date": "20-11-2026" })],
  };

  it("opens straight away from Follow-Ups, and stays closed on other screens after closing it", async () => {
    const user = await openDashboard("followups", sheets);

    await user.click(screen.getByTitle("Edit lead details"));

    expect(screen.getByRole("heading", { name: "Acme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New Conversation" })).toBeTruthy();

    await user.click(screen.getByTitle("Close"));
    await goToScreen("active_leads");

    expect(rowFor("Acme")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New Conversation" })).toBeNull();
  });

  it("opens straight away from Proposals", async () => {
    const user = await openDashboard("proposals", sheets);

    await user.click(screen.getByRole("button", { name: "List Table" }));
    await user.click(screen.getByTitle("Edit full lead record"));

    expect(screen.getByRole("heading", { name: "Acme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New Conversation" })).toBeTruthy();
  });
});

describe("leads hidden in the sheet", () => {
  const sheets = {
    "Active Leads": [
      lead({ Company: "Acme", Stage: "Proposal sent", "Follow up date": "20-11-2026", _row_num: 2 }),
      lead({ Company: "Old Co", Stage: "Proposal sent", "Follow up date": "21-11-2026", _row_num: 3, _is_hidden: true }),
      lead({ Company: "City Bid", Stage: "Proposal sent", Source: "Tender", _row_num: 4, _is_hidden: true }),
    ],
  };

  it("can be shown on Proposals on a direct visit, without tenders", async () => {
    const user = await openDashboard("proposals", sheets);
    expect(screen.getByRole("heading", { name: "Acme" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Old Co" })).toBeNull();

    await user.click(screen.getByTitle("Include archived proposals from Google Sheet"));

    expect(screen.getByRole("heading", { name: "Old Co" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "City Bid" })).toBeNull();
  });

  it("only appear on Follow-Ups after they are turned on", async () => {
    const user = await openDashboard("followups", sheets);
    expect(rowFor("Acme")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Old Co" })).toBeNull();

    await goToScreen("active_leads");
    await user.click(screen.getByTitle("Include 2 hidden/archived rows from Google Sheets"));
    await goToScreen("followups");

    expect(rowFor("Old Co")).toBeTruthy();
  });
});

describe("changing one lead's stage", () => {
  const sameRow = (fields: Record<string, any>) => ({
    "Active Leads": [lead({ Company: "Acme", Source: "Website", _row_num: 7, ...fields })],
    "Internal Leads": [lead({ Company: "Innova", Source: "Website", _row_num: 7, _sheet_tab: "Internal Leads", ...fields })],
  });
  const stageOf = (company: string) =>
    within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[0].value;

  it("doesn't change the same row number on another tab in a lead list", async () => {
    const user = await openDashboard("internal_leads", sameRow({ Stage: "Contacted" }));
    vi.mocked(api.updateLead).mockReturnValue(new Promise(() => {}));

    await user.selectOptions(within(rowFor("Innova")).getAllByRole("combobox")[0], "Won");

    expect(stageOf("Innova")).toBe("Won");
    expect(stageOf("Acme")).toBe("Contacted");
  });

  it("doesn't change the same row number on another tab on Proposals", async () => {
    const user = await openDashboard("proposals", sameRow({ Stage: "Proposal sent" }));
    vi.mocked(api.updateLead).mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "List Table" }));

    await user.selectOptions(within(rowFor("Innova")).getByRole("combobox"), "Won");

    expect(api.updateLead).toHaveBeenCalledTimes(1);
    expect(stageOf("Acme")).toBe("Proposal sent");
  });
});

describe("counting leads as Active, Won or Lost", () => {
  it.each([
    ["Contacted", "Contacted", "Contacted", "Cold", "Cold"],
    ["Active Leads", "", "", "Cold", "Cold"],
    ["Active Leads", "", "", "", "Cold"],
    ["Won", "Won", "Won", "Cold", "Cold"],
    ["Lost", "Lost", "Lost", "Cold", "Cold"],
    ["Lost", "Gone cold", "", "Warm", "Warm"],
    ["Lost", "", "Cold", "Warm", "Warm"],
    ["Lost", "Contacted", "Contacted", "Dead", ""],
    ["Won", "Contacted", "Contacted", "Converted", ""],
    ["Lost", "Contacted", "Contacted", "", "Dead"],
    ["Won", "Contacted", "Contacted", "", "Won"],
  ])("%s: Stage=%j, Lead Status=%j, Status=%j, Lead=%j", async (card, stage, leadStatus, status, leadColumn) => {
    const user = await openDashboard("active_leads", {
      "Active Leads": [
        lead({ Company: "Acme", Stage: stage, "Lead Status": leadStatus, Status: status, Lead: leadColumn }),
      ],
    });

    await user.click(screen.getByTitle(`Click to filter table by ${card}`));

    expect(rowFor("Acme")).toBeTruthy();
  });
});

describe("choosing a stage", () => {
  const tableStage = (company: string) => within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[0];
  const windowStage = () => {
    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    return within(form).getByText("Stage").parentElement!.querySelector("select")!;
  };
  const choices = (select: HTMLSelectElement) =>
    Array.from(select.options, (option) => option.value).filter((value) => value !== "");

  it.each([
    { stage: "Contacted", shown: "Contacted" },
    { stage: "Proposal Sent", shown: "Proposal sent" },
  ])("offers the same stages in the table and the edit window for a lead at $stage", async ({ stage, shown }) => {
    const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme", Stage: stage })] });
    await editLead(user, "Acme");
    await user.click(screen.getByTitle("Edit Lead Details"));

    const stages = ["Lead", "Contacted", "Proposal to be Sent", "Proposal sent", "Negotiation", "Won", "Lost"];
    expect(choices(tableStage("Acme"))).toEqual(stages);
    expect(choices(windowStage())).toEqual(stages);
    expect([tableStage("Acme").value, windowStage().value]).toEqual([shown, shown]);
  });

  it("shows and keeps a stage that isn't in the list", async () => {
    const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme", Stage: "Pitch" })] });
    await editLead(user, "Acme");
    await user.click(screen.getByTitle("Edit Lead Details"));

    expect([tableStage("Acme").value, windowStage().value]).toEqual(["Pitch", "Pitch"]);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(api.updateLead).toHaveBeenCalledTimes(1);
    expect(api.updateLead).toHaveBeenCalledWith(2, expect.objectContaining({ Stage: "Pitch" }), "Active Leads");
  });
});

describe("a new lead's form", () => {
  it("starts with the normal defaults and the screen's source", async () => {
    const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });

    await user.click(screen.getByRole("button", { name: "+ Add Lead" }));

    // The clock in these tests is 15 November 2026.
    expect(document.querySelector<HTMLInputElement>("input[type=date]")!.value).toBe("2026-11-15");
    expect((screen.getByPlaceholderText("Enter Cog POC Name...") as HTMLInputElement).value).toBe("Asha");
    expect(screen.getByDisplayValue("Linkedin")).toBeTruthy();
    expect(screen.getByPlaceholderText(/^Enter Retainer Cost/)).toBeTruthy();
  });

  it("has PR chosen on the PR list", async () => {
    const user = await openDashboard("pr_leads", { "PR Leads": [lead({ Company: "Herald", _sheet_tab: "PR Leads" })] });

    await user.click(screen.getByRole("button", { name: "+ Add Lead" }));

    expect(screen.getByText("1 selected")).toBeTruthy();
    expect(screen.queryByText("Select requirements...")).toBeNull();
  });
});

describe("scheduling a follow-up", () => {
  async function fillIn(user: UserEvent) {
    await user.type(screen.getByPlaceholderText("Enter Company or Brand Name..."), "Newco");
    await user.type(screen.getByPlaceholderText("Enter Company POC Name..."), "Meera");
    await user.selectOptions(screen.getByDisplayValue("-- Select Source --"), "Website");
    await user.click(screen.getByText("Select requirements..."));
    await user.click(screen.getByText("Branding"));
    await user.type(screen.getByPlaceholderText(/^Enter Retainer Cost/), "50000");
  }

  it("saves the chosen date as the follow-up date and today as the lead's date", async () => {
    const user = await openDashboard("followups", { "Active Leads": [lead({ Company: "Acme" })] });
    await user.click(screen.getByRole("button", { name: "Schedule Follow-Up" }));
    await fillIn(user);
    expect(screen.getByText("Follow up date")).toBeTruthy();
    fireEvent.change(document.querySelector("input[type=date]")!, { target: { value: "2026-12-03" } });

    await user.click(screen.getByRole("button", { name: "Add Lead" }));

    expect(api.addLead).toHaveBeenCalledWith(
      expect.objectContaining({ "Follow up date": "2026-12-03", Date: "2026-11-15", Company: "Newco" }),
      NEW_LEADS_TAB
    );
  });

  // After the merge of main (b1c2f04) this "updated" the lead whose window was last opened, said it was
  // saved, and no new follow-up appeared.
  it("adds a new lead after another lead's edit window was opened", async () => {
    const acme = lead({ Company: "Acme", _row_num: 7, "Follow up date": "16-11-2026" });
    const user = await openDashboard("followups", { "Active Leads": [acme] });
    const row = within(await screen.findByRole("table")).getByText("Acme").closest("tr")!;
    await user.click(within(row).getByTitle("Edit lead details"));
    await user.click(await screen.findByTitle("Close"));

    await user.click(screen.getByRole("button", { name: "Schedule Follow-Up" }));
    await fillIn(user);
    fireEvent.change(document.querySelector("input[type=date]")!, { target: { value: "2026-12-03" } });
    await user.click(screen.getByRole("button", { name: "Add Lead" }));

    await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
    expect(api.addLead).toHaveBeenCalledWith(
      expect.objectContaining({ Company: "Newco", "Follow up date": "2026-12-03" }), NEW_LEADS_TAB
    );
    expect(api.updateLead).not.toHaveBeenCalled();
  });

  it("is not how Add Lead works on other screens", async () => {
    const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
    await user.click(screen.getByRole("button", { name: "+ Add Lead" }));
    await user.type(screen.getByPlaceholderText("Enter Company or Brand Name..."), "Newco");
    await user.type(screen.getByPlaceholderText("Enter Company POC Name..."), "Meera");
    await user.click(screen.getByText("Select requirements..."));
    await user.click(screen.getByText("Branding"));
    await user.type(screen.getByPlaceholderText(/^Enter Retainer Cost/), "50000");
    fireEvent.change(document.querySelector("input[type=date]")!, { target: { value: "2026-12-03" } });

    await user.click(screen.getByRole("button", { name: "Add Lead" }));

    const [saved] = vi.mocked(api.addLead).mock.calls[0];
    expect(saved).toMatchObject({ Date: "2026-12-03" });
    expect(saved).not.toHaveProperty("Follow up date", "2026-12-03");
  });
});

describe("a failed Quick Edit on Data Platform", () => {
  it("shows the error once and keeps the form open with what was typed", async () => {
    const user = await openDashboard("data", { "Active Leads": [lead({ Company: "Acme", Deadline: "20-11-2026" })] });
    render(<Toaster />);
    vi.mocked(api.updateLead).mockRejectedValue(new Error("Sheet is busy"));
    await user.click(screen.getByRole("button", { name: "Quick Edit" }));
    fireEvent.change(screen.getByDisplayValue("Acme"), { target: { value: "Acme Ltd" } });

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findAllByText("Sheet is busy")).toHaveLength(1);
    expect(screen.getByDisplayValue("Acme Ltd")).toBeTruthy();
  });
});

describe("a failed tender save", () => {
  const council = govtTender({ "Tender Name": "City Council", Requirement: "New website", "Due On": "01-12-2026" });

  it("keeps what was typed in a new tender", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([council]) });
    vi.mocked(api.addLead).mockRejectedValue(new Error("Sheet is busy"));
    await user.click(await screen.findByRole("button", { name: "+ New Tender" }));
    await user.type(screen.getByPlaceholderText(/NCERT/), "Metro Board");
    await user.type(screen.getByPlaceholderText(/Website Revamp/), "Signage");
    await user.type(document.querySelector("input[type=date]:required")!, "2026-12-01");

    await user.click(screen.getByRole("button", { name: "Save Tender" }));

    await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "Save Tender" }); // The save has failed, and the page has redrawn
    expect(screen.getByDisplayValue("Metro Board")).toBeTruthy();
    expect(screen.getByDisplayValue("Signage")).toBeTruthy();
  });

  it("keeps what was changed in an edited tender", async () => {
    const user = await openDashboard("tenders", { "Govt Tender": govtTenderTab([council]) });
    vi.mocked(api.updateLead).mockRejectedValue(new Error("Sheet is busy"));
    await user.click(await screen.findByTitle("Open Tender Detail Page"));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("New website"), { target: { value: "New app" } });

    await user.click(screen.getByRole("button", { name: "Save Tender" }));

    await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "Save Tender" });
    expect(screen.getByDisplayValue("New app")).toBeTruthy();
  });
});

describe("a new lead's form on Inbound", () => {
  it("starts with today's date, the signed-in owner and the source", async () => {
    const user = await openDashboard("internal_leads", { "Active Leads": [lead({ Company: "Acme" })] });

    await user.click(screen.getByRole("button", { name: "+ Add Lead" }));

    expect((document.querySelector("input[type=date]") as HTMLInputElement).value).toBe("2026-11-15");
    expect((screen.getByPlaceholderText("Enter Cog POC Name...") as HTMLInputElement).value).toBe("Asha");
    expect(screen.getByDisplayValue("Website").tagName).toBe("SELECT");
  });

  // Reported: Inbound's Add Lead had no required fields and no dropdowns, unlike the other screens
  it("has the same required fields and dropdowns as Outbound's", async () => {
    const user = await openDashboard("internal_leads", { "Active Leads": [lead({ Company: "Acme" })] });

    await user.click(screen.getByRole("button", { name: "+ Add Lead" }));

    expect((document.querySelector("input[type=date]") as HTMLInputElement).required).toBe(true);
    for (const field of ["Enter Company or Brand Name...", "Enter Company POC Name...", "Enter Cog POC Name..."]) {
      expect((screen.getByPlaceholderText(field) as HTMLInputElement).required).toBe(true);
    }
    const source = screen.getByDisplayValue("Website") as HTMLSelectElement;
    expect(source.required).toBe(true);
    expect([...source.options].map((option) => option.value)).toContain("Referral");
    expect(screen.getByText("Select requirements...")).toBeTruthy();
  });

  it("adds the lead to Active Leads from Sept, like the other new leads", async () => {
    const user = await openDashboard("internal_leads", { "Active Leads": [lead({ Company: "Acme" })] });

    await addLead(user, "Newco");

    await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
    expect(api.addLead).toHaveBeenCalledWith(
      expect.objectContaining({ Company: "Newco", Name: "Meera", "Cog POC": "Asha", Source: "Website", Requirement: "Branding" }),
      NEW_LEADS_TAB
    );
  });
});

it("keeps what was typed in a new lead's form when a load finishes late", async () => {
  const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
  const firstLoad = vi.mocked(api.getSheetData).getMockImplementation()!;
  const finishLoads: (() => Promise<void>)[] = []; // One for each sheet the page asks for
  vi.mocked(api.getSheetData).mockImplementation(
    (...args) =>
      new Promise((resolve) => {
        finishLoads.push(async () => {
          const loaded = await firstLoad(...args);
          resolve({ ...loaded, headers: [...loaded.headers] }); // Every load sends a new list of headings
        });
      })
  );
  await goToScreen("pr_leads");
  await user.click(screen.getByRole("button", { name: "+ Add Lead" }));
  await user.type(screen.getByPlaceholderText("Enter Company or Brand Name..."), "Newco");

  await act(async () => {
    await Promise.all(finishLoads.map((finish) => finish()));
  });

  expect((screen.getByPlaceholderText("Enter Company or Brand Name...") as HTMLInputElement).value).toBe("Newco");
});

it("saves Inbound's new lead under the headings that finished loading, even if it was opened before them", async () => {
  const user = await openDashboard("pr_leads", { "PR Leads": [lead({ Company: "Herald", _sheet_tab: "PR Leads" })] });
  const rows = (headers: string[]) => ({
    headers, rows: [], total: 0, hidden_count: 0, unhidden_count: 0, configured: true, is_mock: false,
  });
  const finishLoads: (() => void)[] = [];
  vi.mocked(api.getSheetData).mockImplementation(
    () =>
      new Promise((resolve) => {
        const headers = ["Date", "Company", "Cog POC Name"];
        finishLoads.push(() => resolve(rows(headers)));
      })
  );
  await goToScreen("internal_leads");
  await user.click(screen.getByRole("button", { name: "+ Add Lead" })); // Still showing the headings of the screen before
  await user.type(screen.getByPlaceholderText("Enter Company or Brand Name..."), "Newco");
  await user.type(screen.getByPlaceholderText("Enter Company POC Name..."), "Meera");
  await act(async () => finishLoads.forEach((finish) => finish()));
  await user.clear(screen.getByPlaceholderText("Enter Cog POC Name..."));
  await user.type(screen.getByPlaceholderText("Enter Cog POC Name..."), "Ravi");
  await user.click(screen.getByText("Select requirements..."));
  await user.click(screen.getByText("Branding"));
  await user.type(screen.getByPlaceholderText(/^Enter Retainer Cost/), "50000");

  await user.click(screen.getByRole("button", { name: "Add Lead" }));

  await waitFor(() => expect(api.addLead).toHaveBeenCalledTimes(1));
  const [saved, tab] = vi.mocked(api.addLead).mock.calls[0];
  expect(tab).toBe(NEW_LEADS_TAB);
  expect(saved).toMatchObject({ Date: "2026-11-15", Company: "Newco", "Cog POC Name": "Ravi" });
});

it("keeps Outbound's leads when a PR lead's save finishes after Outbound opened", async () => {
  const herald = lead({ Company: "Herald", Source: "PR", _sheet_tab: "PR Leads" });
  const acme = lead({ Company: "Acme" });
  const user = await openDashboard("pr_leads", { "PR Leads": [herald], "Active Leads": [acme] });
  let finishSave = () => {};
  vi.mocked(api.updateLead).mockImplementation(() => new Promise((resolve) => { finishSave = () => resolve({ ok: true }); }));
  await user.selectOptions(within(rowFor("Herald")).getAllByRole("combobox")[0], "Won");
  await waitFor(() => expect(api.updateLead).toHaveBeenCalled());

  await goToScreen("active_leads");
  await screen.findByRole("button", { name: "Acme" });
  await act(async () => finishSave());
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Herald" })).toBeNull();
});

it("keeps a note being typed in the edit window when a reload finishes", async () => {
  const user = await openDashboard("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
  let finishReload = () => {};
  const held = new Promise<void>((resolve) => { finishReload = resolve; });
  vi.mocked(api.getSheetData).mockImplementation(async () => { await held; return sheet([lead({ Company: "Acme" })]); });
  await user.click(screen.getByRole("button", { name: "Sync Now" }));
  await user.click(within(rowFor("Acme")).getByTitle("Edit Lead"));
  await user.type(screen.getByPlaceholderText("Type your message..."), "Client wants a call on Friday");

  await act(async () => finishReload());
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect((screen.getByPlaceholderText("Type your message...") as HTMLInputElement).value).toBe("Client wants a call on Friday");
});

it("doesn't show setup when the screen changes before the first load finishes", async () => {
  const herald = lead({ Company: "Herald", Source: "PR", _sheet_tab: "PR Leads" });
  const tabs = { "PR Leads": [herald], "Active Leads": [lead({ Company: "Acme" })] };
  const releases: (() => void)[] = [];
  const waits = [0, 1].map((i) => new Promise<void>((resolve) => { releases[i] = resolve; }));
  let load = 0;
  renderDashboard("pr_leads", tabs, () => {
    vi.mocked(api.getSheetData).mockImplementation(async (_cache, tab = "Active Leads") => {
      await waits[load];
      return sheet(tabs[tab as keyof typeof tabs]);
    });
  });
  load = 1;
  await goToScreen("active_leads");

  await act(async () => releases[0]());
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText("No Database Synced")).toBeNull();
  expect(screen.queryByRole("button", { name: "Herald" })).toBeNull();

  await act(async () => releases[1]());
  expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Herald" })).toBeNull();
});

it("keeps Outbound's leads when PR's Sync Now reload finishes last", async () => {
  const herald = lead({ Company: "Herald", Source: "PR", _sheet_tab: "PR Leads" });
  const acme = lead({ Company: "Acme" });
  const tabs = { "PR Leads": [herald], "Active Leads": [acme] };
  const user = await openDashboard("pr_leads", tabs);
  let finishReload = () => {};
  const held = new Promise<void>((resolve) => { finishReload = resolve; });
  let holding = true;
  vi.mocked(api.getSheetData).mockImplementation(async (_cache, tab = "Active Leads") => {
    if (holding) await held;
    return sheet(tabs[tab as keyof typeof tabs]);
  });
  const loadsBefore = vi.mocked(api.getSheetData).mock.calls.length;
  await user.click(screen.getByRole("button", { name: "Sync Now" }));
  await waitFor(() => expect(vi.mocked(api.getSheetData).mock.calls.length).toBeGreaterThan(loadsBefore));
  holding = false;
  await goToScreen("active_leads");
  await screen.findByRole("button", { name: "Acme" });

  await act(async () => finishReload());
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Herald" })).toBeNull();
});

it("keeps a note being typed in the edit window when a Follow-Ups postpone saves", async () => {
  const acme = lead({ Company: "Acme", "Follow up date": "16-11-2026" });
  const user = await openDashboard("followups", { "Active Leads": [acme] });
  let finishSave = () => {};
  vi.mocked(api.updateLead).mockImplementation(() => new Promise((resolve) => { finishSave = () => resolve({ ok: true }); }));
  const row = within(await screen.findByRole("table")).getByText("Acme").closest("tr")!;
  await user.click(within(row).getByTitle("Reschedule +3 days"));
  await user.click(within(row).getByTitle("Edit lead details"));
  await user.type(await screen.findByPlaceholderText("Type your message..."), "Client wants a call on Friday");

  await act(async () => finishSave());
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect((screen.getByPlaceholderText("Type your message...") as HTMLInputElement).value).toBe("Client wants a call on Friday");
});
