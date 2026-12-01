import { act, render, screen, waitFor } from "@testing-library/react";
import { Toaster } from "sonner";
import { expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { lead, openDashboard, sheet } from "./test-utils";

vi.mock("@/lib/api");

const acme = lead({ Company: "Acme" });

function openWithReplies(replies: () => void) {
  render(<Toaster />);
  return openDashboard("active_leads", { "Active Leads": [acme] }, replies);
}

it("warns, until closed, that saved local leads are shown when the sheet could not be read", async () => {
  const user = await openWithReplies(() =>
    vi.mocked(api.getSheetData).mockResolvedValue(sheet([acme], { error: "Sheets is down", configured: true }))
  );

  expect(await screen.findByText(/saved local leads.*Sheets is down/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Sync Now" }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 4500))); // Longer than a normal toast stays
  expect(screen.getAllByText(/saved local leads/)).toHaveLength(1);
}, 10000);

it("says no leads could be loaded when there are none to show", async () => {
  await openWithReplies(() =>
    vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { error: "Sheets is down", configured: true }))
  );

  expect(await screen.findAllByText(/No leads could be loaded.*Sheets is down/)).not.toHaveLength(0);
});

it("warns about an error on the PR Leads request too, and removes the warning after a good load", async () => {
  const user = await openWithReplies(() =>
    vi.mocked(api.getSheetData).mockImplementation(async (_bypass, tab = "Active Leads") =>
      sheet([acme], tab === "PR Leads" ? { error: "PR tab failed" } : {})
    )
  );
  expect(await screen.findByText(/PR tab failed/)).toBeTruthy();

  vi.mocked(api.getSheetData).mockImplementation(async () => sheet([acme]));
  await user.click(screen.getByRole("button", { name: "Sync Now" }));

  await waitFor(() => expect(screen.queryByText(/PR tab failed/)).toBeNull());
});
