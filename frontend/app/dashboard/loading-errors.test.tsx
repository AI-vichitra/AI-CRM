import { act, render, screen, waitFor, within } from "@testing-library/react";
import { Toaster } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { markAsShown } from "../../lib/shown-lead";
import { goToScreen, lead, openDashboard, sheet } from "./test-utils";

vi.mock("@/lib/api");

const acme = markAsShown(lead({ Company: "Acme" })); // The real API marks every lead it returns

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

const CANT_LOAD = /Couldn't load the CRM/;

it("shows an error with a retry button, not setup, when the request fails", async () => {
  const user = await openWithReplies(() => vi.mocked(api.getSheetData).mockRejectedValue(new Error("Server exploded")));

  expect(await screen.findByText(CANT_LOAD)).toBeTruthy();
  expect(screen.queryByText("Explore with Mock Data")).toBeNull();

  vi.mocked(api.getSheetData).mockImplementation(async () => sheet([acme]));
  await user.click(screen.getByRole("button", { name: "Retry" }));

  expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByText(CANT_LOAD)).toBeNull();
});

it("shows the error, not setup, when the sheet failed and there are no local leads", async () => {
  await openWithReplies(() =>
    vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { error: "Sheets is down", configured: true }))
  );

  expect(await screen.findByText(CANT_LOAD)).toBeTruthy();
  expect(screen.queryByText("Explore with Mock Data")).toBeNull();
});

it("keeps the leads on screen when a later refresh fails", async () => {
  const user = await openWithReplies(() => {});
  expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();

  vi.mocked(api.getSheetData).mockRejectedValue(new Error("Server exploded"));
  await user.click(screen.getByRole("button", { name: "Sync Now" }));

  expect(await screen.findByText(/Server exploded/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByText(CANT_LOAD)).toBeNull();
});

it("keeps the real leads when a later refresh finds the sheet down, with or without saved local leads", async () => {
  const user = await openWithReplies(() => {});
  expect(await screen.findByRole("button", { name: "Acme" })).toBeTruthy();
  const sync = await screen.findByRole<HTMLButtonElement>("button", { name: "Sync Now" });
  const localco = lead({ Company: "Localco", _row_num: 9, _sheet_tab: undefined });

  vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { error: "Sheets is down", configured: true }));
  await user.click(sync);
  expect(await screen.findByText(/couldn't be refreshed.*Sheets is down/)).toBeTruthy();

  // Hold the second response so the assertions cannot pass on the previous refresh's UI.
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  vi.mocked(api.getSheetData).mockImplementation(async () => {
    await pending;
    return sheet([localco], { error: "Sheets is down", configured: true });
  });
  await user.click(sync);
  expect(sync.disabled).toBe(true);
  await act(async () => finish());
  await waitFor(() => expect(sync.disabled).toBe(false));
  expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Localco" })).toBeNull();
  expect(screen.queryByText("CRM dashboard synchronized")).toBeNull();
  expect(screen.queryByText(/No leads could be loaded/)).toBeNull();
});

it("does not show another tab's leads when the sheet is down and there are none for this tab", async () => {
  const herald = lead({ Company: "Herald", Source: "PR", _sheet_tab: "PR Leads" });
  render(<Toaster />);
  await openDashboard("pr_leads", { "PR Leads": [herald] });
  expect(screen.getByRole("button", { name: "Herald" })).toBeTruthy();

  vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { error: "Sheets is down", configured: true }));
  await goToScreen("dashboard");

  expect(await screen.findByText(CANT_LOAD)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Herald" })).toBeNull();
});

it("still shows setup on a new install", async () => {
  await openWithReplies(() => {
    vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { configured: false }));
    vi.mocked(api.getDashboardSummary).mockResolvedValue({
      configured: false, kpis: [], headers: [], visible_columns: [], column_order: [], graphs: [], mandatory_columns: [],
    });
  });

  expect(await screen.findByText("Explore with Mock Data")).toBeTruthy();
  expect(screen.queryByText(CANT_LOAD)).toBeNull();
});

it("restores the previous table value on a failed save and retries when the option is selected again", async () => {
  const user = await openWithReplies(() => {});
  const row = () => within(screen.getByRole("button", { name: "Acme" }).closest("tr")!);
  const stage = () => row().getAllByRole<HTMLSelectElement>("combobox")[0];
  vi.mocked(api.updateLead).mockRejectedValueOnce(new Error("Save failed"));
  const initialStage = stage().value;

  await user.selectOptions(stage(), "Won");

  expect(await row().findByText("Save failed")).toBeTruthy();
  expect(stage().value).toBe(initialStage);
  vi.mocked(api.updateLead).mockResolvedValue({ ok: true });
  await user.selectOptions(stage(), "Won");
  await waitFor(() => expect(api.updateLead).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.updateLead).mock.calls[1][1]).toMatchObject({ Stage: "Won" });
  await waitFor(() => expect(stage().value).toBe("Won"));
  expect(row().queryByText("Save failed")).toBeNull();
});

describe("the Retry screen never covers leads of the screen that is open", () => {
  const herald = lead({ Company: "Herald", Source: "PR", _sheet_tab: "PR Leads" });

  it("after another screen failed to load and this one's refresh returns an error", async () => {
    await openDashboard("pr_leads", { "PR Leads": [herald] });
    vi.mocked(api.getSheetData).mockRejectedValue(new Error("Server exploded"));
    await goToScreen("dashboard");
    expect(await screen.findByText(CANT_LOAD)).toBeTruthy();

    vi.mocked(api.getSheetData).mockResolvedValue(sheet([], { error: "Sheets is down", configured: true }));
    await goToScreen("pr_leads");

    expect(await screen.findByRole("button", { name: "Herald" })).toBeTruthy();
    expect(screen.queryByText(CANT_LOAD)).toBeNull();
  });

  it("when a load for the screen that was open before fails late", async () => {
    await openDashboard("dashboard", { "Active Leads": [acme], "PR Leads": [herald] });
    const tabs = vi.mocked(api.getSheetData).getMockImplementation()!;
    let failActiveLoad = () => {};
    vi.mocked(api.getSheetData).mockImplementationOnce(
      () => new Promise((_, reject) => (failActiveLoad = () => reject(new Error("Server exploded"))))
    );
    vi.mocked(api.getSheetData).mockImplementation(tabs);
    await goToScreen("active_leads"); // Its first request is the one that fails late
    await goToScreen("pr_leads");
    expect(await screen.findByRole("button", { name: "Herald" })).toBeTruthy();

    await act(async () => failActiveLoad());

    expect(screen.getByRole("button", { name: "Herald" })).toBeTruthy();
    expect(screen.queryByText(CANT_LOAD)).toBeNull();
  });
});
