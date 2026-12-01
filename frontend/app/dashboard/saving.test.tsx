import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { expect, it, vi } from "vitest";
import { goToScreen, lead } from "./test-utils";
import DashboardPage from "./page";

// The real API module and its save queue run. Only the server's replies are replaced.
vi.mock("@/lib/api", { spy: true });

type Row = Record<string, any>;

// The page remembers versions between tests, so no two tests can use the same one.
let versions = 0;

/** A server that checks versions like the real one: a save or delete only works for the row's current version. */
function startServer(tabs: Record<string, Row[]>) {
  const changed = (row: Row) => ({ ...row, _row_version: `version ${++versions}` });
  for (const tab of Object.keys(tabs)) tabs[tab] = tabs[tab].map(changed);

  const find = (url: URL, version: unknown) => {
    const tab = url.searchParams.get("sheet_range")!;
    const rowNum = Number(url.pathname.split("/").pop());
    const index = (tabs[tab] ?? []).findIndex((row) => row._row_num === rowNum && row._row_version === version);
    return { rows: tabs[tab], index };
  };
  const refused = () => Response.json({ detail: "This lead changed or moved" }, { status: 409 });

  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://crm.test");
    if (url.pathname === "/api/sheets/data") {
      const rows = tabs[url.searchParams.get("sheet_range")!] ?? [];
      const headers = Object.keys(rows[0] ?? {}).filter((name) => !name.startsWith("_"));
      return Response.json({ headers, rows, total: rows.length, configured: true });
    }
    if (url.pathname === "/api/dashboard/summary") {
      return Response.json({ configured: true, kpis: [], headers: [], visible_columns: [], column_order: [], graphs: [] });
    }
    if (url.pathname === "/api/sheets/auth-status") return Response.json({ authenticated: true, name: "Asha" });
    if (init.method === "PUT") {
      const { _row_version, ...fields } = JSON.parse(String(init.body));
      const { rows, index } = find(url, _row_version);
      if (index === -1) return refused();
      rows[index] = changed({ ...rows[index], ...fields });
      return Response.json({ ok: true, row_version: rows[index]._row_version });
    }
    if (init.method === "DELETE") {
      const { rows, index } = find(url, url.searchParams.get("row_version"));
      if (index === -1) return refused();
      rows.splice(index, 1);
      return Response.json({ ok: true });
    }
    return Response.json([]);
  });
  return tabs;
}

async function open(tab: string, tabs: Record<string, Row[]>) {
  const server = startServer(tabs);
  await goToScreen(tab);
  render(
    <>
      <DashboardPage />
      <Toaster />
    </>
  );
  await screen.findAllByRole("heading", { level: 1 });
  return { server, user: userEvent.setup() };
}

const rowFor = (company: string) => screen.getByRole("button", { name: company }).closest("tr")!;

it("saves two quick changes to the same lead", async () => {
  const { server, user } = await open("active_leads", {
    "Active Leads": [lead({ Company: "Acme", Stage: "Contacted", Status: "Warm" })],
  });
  const [stage, status] = within(rowFor("Acme")).getAllByRole("combobox");

  // The second change is made before the first one is saved.
  await Promise.all([user.selectOptions(stage, "Won"), user.selectOptions(status, "Hot")]);

  expect(await screen.findByText('Status updated to "Hot"')).toBeTruthy();
  expect(screen.getByText('Stage updated to "Won"')).toBeTruthy();
  expect(screen.queryByText(/API error/)).toBeNull();
  expect(server["Active Leads"]).toMatchObject([{ Stage: "Won", Status: "Hot" }]);
});

it("lets the edit window save again after it has saved", async () => {
  const { server, user } = await open("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
  await user.click(within(rowFor("Acme")).getByTitle("Edit Lead"));

  for (const name of [" Kumar", " Junior"]) {
    await user.click(screen.getByTitle("Edit Lead Details"));
    await user.type(screen.getByPlaceholderText("Client contact person"), name);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull());
  }

  expect(screen.queryByText(/API error/)).toBeNull();
  expect(server["Active Leads"]).toMatchObject([{ "POC Name": "Ravi Kumar Junior" }]);
});

it("deletes the lead that was shown", async () => {
  const { server, user } = await open("active_leads", {
    "Active Leads": [lead({ Company: "Acme" }), lead({ Company: "Globex", _row_num: 3 })],
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);

  await user.click(within(rowFor("Acme")).getByTitle("Delete Lead"));

  expect(await screen.findByText("Lead deleted successfully")).toBeTruthy();
  expect(server["Active Leads"]).toMatchObject([{ Company: "Globex" }]);
});

it("doesn't delete a lead that changed after it was shown", async () => {
  const { server, user } = await open("active_leads", { "Active Leads": [lead({ Company: "Acme" })] });
  server["Active Leads"][0]._row_version = "someone else's version";
  vi.spyOn(window, "confirm").mockReturnValue(true);

  await user.click(within(rowFor("Acme")).getByTitle("Delete Lead"));

  expect(await screen.findByText(/API error 409/)).toBeTruthy();
  expect(server["Active Leads"]).toMatchObject([{ Company: "Acme" }]);
});

it("saves an edit on Data Platform to the lead's own tab", async () => {
  const { server, user } = await open("data", {
    "Active Leads": [lead({ Company: "Globex", _row_num: 10003, _sheet_tab: "Active Leads from Sept " })],
    "Active Leads from Sept ": [lead({ Company: "Globex", _row_num: 10003 })],
  });
  // Both lists hold the same sheet row.
  server["Active Leads from Sept "] = server["Active Leads"];

  await user.click(screen.getByRole("button", { name: "Quick Edit" }));
  await user.type(screen.getByPlaceholderText("Enter Company POC Name..."), " Kumar");
  await user.click(screen.getByRole("button", { name: "Save Changes" }));

  expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
  expect(server["Active Leads from Sept "]).toMatchObject([{ Company: "Globex", Name: "Ravi Kumar" }]);
});
