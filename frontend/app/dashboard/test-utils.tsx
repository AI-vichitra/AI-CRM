// Test-only: opens the real dashboard page on any screen, with the router and the clock replaced.
// Each test file must also call vi.mock("@/lib/api"), because Vitest only hoists it within its own file.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import DashboardPage from "./page";
import { api } from "@/lib/api";
import { DashboardSummary, SheetData } from "@/lib/types";

type Row = Record<string, any>;

const location = vi.hoisted(() => ({ search: "", listeners: new Set<() => void>() }));

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const router = { replace: vi.fn(), push: vi.fn() };
  const subscribe = (listener: () => void) => {
    location.listeners.add(listener);
    return () => location.listeners.delete(listener);
  };
  return {
    usePathname: () => "/dashboard",
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => location.search)),
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  // The page only shows this month's leads by default, so "today" has to match the test leads.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 15, 12) });
});

afterEach(() => {
  vi.useRealTimers();
});

const HEADERS = [
  "Date", "Company", "Requirement", "Source", "Stage", "Status", "Cog POC", "Name", "Phone", "Email",
  "Last Update", "Revenue Estimations", "Retainer cost", "Deadline", "Follow up date", "Lead", "Lead Status",
];

/** A lead as the backend sends it. */
export function lead(fields: Row): Row {
  const row: Row = {
    Date: "10-11-2026",
    Requirement: "SEO/GEO/AEO",
    Source: "LinkedIn",
    Stage: "Contacted",
    Status: "Warm",
    "Cog POC": "Asha",
    Name: "Ravi",
    Phone: "9800000000",
    Email: "ravi@example.com",
    "Last Update": "",
    "Revenue Estimations": "100000",
    "Retainer cost": "",
    Deadline: "",
    "Follow up date": "",
    _row_num: 2,
    _sheet_tab: "Active Leads",
    _is_hidden: false,
    ...fields,
  };
  return {
    Lead: row.Status,
    "Lead Status": row.Stage,
    "Lead Source": row.Source,
    "POC Name": row.Name,
    "Contact No.": row.Phone,
    "Email Id": row.Email,
    ...row,
  };
}

export function sheet(rows: Row[], extra: Partial<SheetData> = {}): SheetData {
  const hidden = rows.filter((row) => row._is_hidden).length;
  return {
    headers: HEADERS,
    rows,
    total: rows.length,
    hidden_count: hidden,
    unhidden_count: rows.length - hidden,
    configured: true,
    is_mock: false,
    ...extra,
  };
}

const SUMMARY: DashboardSummary = {
  configured: true,
  kpis: [],
  headers: HEADERS,
  visible_columns: [],
  column_order: [],
  graphs: [],
  mandatory_columns: [],
  outbound_sources: ["LinkedIn"],
  inbound_sources: ["Website"],
};

/** The real "Govt Tender " tab's headings, as the server sends them: without their trailing spaces. */
export const GOVT_TENDER_HEADERS = ["Date", "Tender Name", "Brief Link", "Requirement", "Due On", "Status", "Last Update", "Remarks"];

/** A tender from the "Govt Tender " tab as the backend sends it, with its values also under the CRM's other names. */
export function govtTender(fields: Row): Row {
  const row: Row = {
    Date: "05-11-2026",
    "Tender Name": "City Council",
    "Brief Link": "",
    Requirement: "Website revamp",
    "Due On": "01-12-2026",
    Status: "Active",
    "Last Update": "",
    Remarks: "",
    _row_num: 2,
    _sheet_tab: "Govt Tender ",
    _is_hidden: false,
    ...fields,
  };
  const blank = ["Deadline", "deadline", "Follow up date", "Source", "Lead Source", "Name", "POC Name", "Phone", "Contact No.",
    "Email", "Email Id", "Retainer cost", "Retainer Cost", "Revenue Estimations", "Revenue Estimation (In INR) (Oct 26 - Mar 27)"];
  return { ...Object.fromEntries(blank.map((name) => [name, ""])), Lead: row.Status, date: row.Date, "Remarks /Updates": row["Last Update"], ...row };
}

export const govtTenderTab = (rows: Row[], extra: Partial<SheetData> = {}) => sheet(rows, { headers: GOVT_TENDER_HEADERS, ...extra });

/** Sets what each sheet tab holds: its rows, or the server's whole reply. Calling it again changes what the next load returns. */
export function setSheets(tabs: Record<string, Row[] | SheetData>) {
  vi.mocked(api.getSheetData).mockImplementation(async (_bypassCache, tab = "Active Leads") => {
    const reply = tabs[tab] ?? [];
    return Array.isArray(reply) ? sheet(reply) : reply;
  });
}

/** Opens a screen, such as "active_leads" (Outbound), and waits for it to load. */
export function renderDashboard(tab: string, tabs: Record<string, Row[] | SheetData>, replies?: () => void) {
  setSheets(tabs);
  vi.mocked(api.getDashboardSummary).mockResolvedValue(SUMMARY);
  vi.mocked(api.getAuthStatus).mockResolvedValue({
    authenticated: true,
    id: "1",
    email: "asha@example.com",
    name: "Asha",
    picture: "/asha.png",
  });
  vi.mocked(api.getConversations).mockResolvedValue([]);
  vi.mocked(api.addLead).mockResolvedValue({ ok: true });
  vi.mocked(api.updateLead).mockResolvedValue({ ok: true });

  replies?.(); // Replaces what the server returns, before the page loads
  location.search = `tab=${tab}`;
  render(<DashboardPage />);
  return userEvent.setup();
}

/** Opens a screen and waits for it to load. */
export async function openDashboard(tab: string, tabs: Record<string, Row[] | SheetData>, replies?: () => void) {
  const user = renderDashboard(tab, tabs, replies);
  // Setup and error screens have no heading. The main region appears only after authentication.
  if (replies) await waitFor(() => expect(screen.getByRole("main").querySelector(".animate-pulse")).toBeNull());
  else await screen.findAllByRole("heading", { level: 1 });
  return user;
}

/** Moves to another screen, like clicking it in the sidebar. */
export async function goToScreen(tab: string) {
  await act(async () => {
    location.search = `tab=${tab}`;
    location.listeners.forEach((listener) => listener());
  });
}
