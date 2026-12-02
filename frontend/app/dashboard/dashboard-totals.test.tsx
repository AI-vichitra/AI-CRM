import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Toaster } from "sonner";
import { api } from "@/lib/api";
import { goToScreen, govtTender, govtTenderTab, lead, openDashboard, sheet } from "./test-utils";

vi.mock("@/lib/api");

// The totals count up for 800ms. Every animation frame arrives as if that time had already passed, so a total
// shows its final value straight away instead of passing through the numbers on the way.
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => setTimeout(() => draw(performance.now() + 1000), 0));
});

async function expectTotalLeads(total: number) {
  await waitFor(() =>
    expect(screen.getByText("Lead Overview").parentElement!.textContent).toMatch(new RegExp(`Total Leads${total}Active`))
  );
}

const pr = (fields: Record<string, any>) => lead({ _sheet_tab: "PR Leads", Source: "PR", Requirement: "Media", ...fields });

it("counts each local lead once, although every tab returns it", async () => {
  const local = [1, 2, 3, 4, 5].map((id) => lead({ Company: `Company ${id}`, _row_num: id, _sheet_tab: undefined }));

  await openDashboard("dashboard", { "Active Leads": local, "Internal Leads": local, "PR Leads": local });

  await expectTotalLeads(5);
});

it("counts a PR lead entered in both Active Leads and PR Leads once", async () => {
  await openDashboard("dashboard", {
    "Active Leads": [lead({ Company: "Herald Media", Requirement: "PR", _row_num: 2 }), lead({ Company: "Acme", _row_num: 3 })],
    "PR Leads": [pr({ Company: " herald  MEDIA ", _row_num: 2 })],
  });

  await expectTotalLeads(2);
});

it("still counts repeat deals, non-PR leads, and PR rows that can't be told apart from an Active lead", async () => {
  await openDashboard("dashboard", {
    "Active Leads": [
      lead({ Company: "Herald", Requirement: "PR", _row_num: 2 }),
      lead({ Company: "Globex", Requirement: "SEO", _row_num: 3 }),
      lead({ Company: "Delta", Requirement: "PR", Date: "10-11-2026", _row_num: 4 }),
      lead({ Company: "", Requirement: "PR", _row_num: 5 }),
    ],
    "PR Leads": [
      pr({ Company: "Herald", _row_num: 2 }),
      pr({ Company: "Herald", _row_num: 3 }),
      pr({ Company: "Globex", _row_num: 4 }),
      pr({ Company: "Delta", Date: "11-11-2026", _row_num: 5 }),
      pr({ Company: "", _row_num: 6 }),
    ],
  });

  // Active: Herald, Globex, Delta, no company. PR Leads: the second Herald deal, Globex, Delta on another
  // date, and the row with no company. Only the first Herald row is the same deal as its Active lead.
  await expectTotalLeads(8);
});

it("keeps the total, and warns about the right thing, when only the PR Leads request fails on a refresh", async () => {
  render(<Toaster />);
  await openDashboard("dashboard", {
    "Active Leads": [lead({ Company: "Acme", _row_num: 2 })],
    "PR Leads": [pr({ Company: "Herald", _row_num: 2 })],
  });
  await expectTotalLeads(2);

  vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab = "Active Leads") =>
    tab === "PR Leads" ? sheet([], { error: "PR tab failed" }) : sheet(tab === "Active Leads" ? [lead({ Company: "Acme", _row_num: 2 })] : [])
  );
  await goToScreen("tenders");
  await goToScreen("dashboard");

  expect(await screen.findByText(/Some leads couldn't be loaded.*PR tab failed/)).toBeTruthy();
  expect(screen.queryByText(/saved local leads/)).toBeNull();
  await expectTotalLeads(2);
});

it("counts each Govt Tender tender once, as Government, and no longer counts Active Leads' tender rows", async () => {
  await openDashboard("dashboard", {
    "Active Leads": [
      lead({ Company: "Acme", _row_num: 2 }),
      lead({ Company: "Webco", Source: "Website", _row_num: 3 }),
      lead({ Company: "Old Bid", Source: "Tender", _row_num: 4 }),
    ],
    "Govt Tender": govtTenderTab([
      govtTender({ "Tender Name": "Metro Rail Corp", _row_num: 2 }),
      govtTender({ "Tender Name": "City Council", _row_num: 3 }),
    ]),
  });

  // Acme (Outbound), Webco (Inbound) and the two tenders
  await expectTotalLeads(4);
  const breakdown = screen.getByText("Lead Source Breakdown").parentElement!;
  expect(within(breakdown).getAllByRole("link").map((card) => card.textContent)).toEqual([
    expect.stringMatching(/^Outbound1 Leads/),
    expect.stringMatching(/^Inbound1 Leads/),
    expect.stringMatching(/^PR0 Leads/),
    expect.stringMatching(/^Government2 Leads/),
  ]);
});

it("counts two undated deals of one company separately when All Time is chosen", async () => {
  const user = await openDashboard("dashboard", {
    "Active Leads": [lead({ Company: "Echo", Requirement: "PR", Date: "", _row_num: 2 })],
    "PR Leads": [pr({ Company: "Echo", Date: "", _row_num: 2 })],
  });

  await user.click(screen.getByRole("button", { name: /This Month/ }));
  await user.click(screen.getByRole("button", { name: "All Time" }));

  await expectTotalLeads(2);
});
