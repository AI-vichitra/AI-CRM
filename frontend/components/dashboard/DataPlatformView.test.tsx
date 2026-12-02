import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DataPlatformView from "./DataPlatformView";
import type { SheetData } from "@/lib/types";

vi.mock("@/lib/api");

afterEach(() => {
  vi.useRealTimers();
});

const sheetData: SheetData = {
  headers: ["Company", "Deadline"],
  rows: [
    { Company: "Today Ltd", Deadline: "15-11-2026", _row_num: 2 },
    { Company: "Tomorrow Ltd", Deadline: "16-11-2026", _row_num: 3 },
  ],
  total: 2,
  hidden_count: 0,
  unhidden_count: 2,
  configured: true,
  is_mock: false,
};

it("sorts leads by today's date, and moves on when the page stays open past midnight", () => {
  vi.useFakeTimers({ now: new Date(2026, 10, 15, 23, 59, 30) });
  render(<DataPlatformView sheetData={sheetData} onRefresh={async () => {}} />);

  expect(screen.getByRole("button", { name: "Ongoing 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Due Today 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expired 0" })).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(60_000);
  });

  expect(screen.getByRole("button", { name: "Ongoing 0" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Due Today 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Expired 1" })).toBeTruthy();
});
