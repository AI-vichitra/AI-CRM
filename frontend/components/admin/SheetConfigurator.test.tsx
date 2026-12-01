import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import SheetConfigurator from "./SheetConfigurator";
import { api } from "@/lib/api";
import type { Config } from "@/lib/types";

vi.mock("@/lib/api");

const baseConfig: Config = {
  sheet_url: "local_db",
  sheet_range: "Sheet1",
  visible_columns: [],
  column_order: [],
  graphs: [],
  report_recipients: [],
  mandatory_columns: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getAuthStatus).mockResolvedValue({ authenticated: false });
  vi.mocked(api.getSheetData).mockRejectedValue(new Error("no sheet"));
  vi.mocked(api.updateConfig).mockResolvedValue({} as never);
  vi.mocked(api.triggerDailyLeadsDigest).mockResolvedValue({ success: true, recipients: [] });
});

const testBanner = () => screen.queryByText(/Test Mode Active/);
const prodBanner = () => screen.queryByText(/Production Delivery Active/);

it.each([
  ["was never saved", baseConfig, "production"],
  ["was saved as true", { ...baseConfig, email_test_mode: true }, "test"],
  ["was saved as false", { ...baseConfig, email_test_mode: false }, "production"],
])("shows the mode the backend will use when the mode %s", async (_name, config, expected) => {
  vi.mocked(api.getConfig).mockResolvedValue(config);
  render(<SheetConfigurator />);

  await waitFor(() => expect(api.getSheetData).toHaveBeenCalled());
  await waitFor(() => (expected === "test" ? expect(testBanner()).toBeTruthy() : expect(prodBanner()).toBeTruthy()));
  expect(expected === "test" ? prodBanner() : testBanner()).toBeNull();
  expect(api.updateConfig).not.toHaveBeenCalled();
});

it("shows Test, and sends to the test address, before the settings load and when loading fails", async () => {
  vi.mocked(api.getConfig).mockRejectedValue(new Error("offline"));
  render(<SheetConfigurator />);

  await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
  expect(testBanner()).toBeTruthy();
  // The box starts with the built-in test address. Use another address, so the test shows the send uses the box.
  const testAddress = screen.getAllByRole("textbox").find((box) => (box as HTMLInputElement).value.includes("@"))!;
  await userEvent.clear(testAddress);
  await userEvent.type(testAddress, "manishjuneja@cogculture.agency");
  await userEvent.click(screen.getByRole("button", { name: /Send Leads Email Now/ }));
  expect(api.triggerDailyLeadsDigest).toHaveBeenCalledWith("manishjuneja@cogculture.agency");
  expect(api.updateConfig).not.toHaveBeenCalled();
});

it("keeps the mode the user just chose when the settings finish loading afterwards", async () => {
  let finishLoad: (c: Config) => void = () => {};
  vi.mocked(api.getConfig).mockReturnValue(new Promise<Config>((r) => (finishLoad = r)));
  render(<SheetConfigurator />);

  await userEvent.click(screen.getByRole("button", { name: /Production Mode/ }));
  await waitFor(() => expect(prodBanner()).toBeTruthy());

  finishLoad({ ...baseConfig, email_test_mode: true });
  await waitFor(() => expect(api.getSheetData).toHaveBeenCalled());
  expect(prodBanner()).toBeTruthy();
});
