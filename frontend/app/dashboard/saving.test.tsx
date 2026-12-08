import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { Toaster } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { goToScreen, govtTender, GOVT_TENDER_HEADERS, lead } from "./test-utils";
import DashboardPage from "./page";
import { api } from "@/lib/api";

// The real API module and its save queue run. Only the server's replies are replaced.
vi.mock("@/lib/api", { spy: true });

// Tenders has charts, and jsdom can't give them a size, so they'd fill the output with warnings.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

type Row = Record<string, any>;

const HEADERS = [
  "Date", "Company", "Requirement", "Source", "Stage", "Status", "Cog POC", "Name", "Phone", "Email", "Last Update",
  "Type of Project", "Revenue Estimations", "Retainer cost", "Deadline", "Follow up date",
];

// Saving one of these also changes the others, like on the server.
const SAME_FIELD = [
  ["Contact No.", "Phone"],
  ["Email Id", "Email"],
  ["POC Name", "Name"],
  ["Retainer Cost", "Retainer cost"],
  ["Lead Source", "Source"],
  ["Deadline", "deadline"],
  ["Remarks /Updates", "Last Update"],
];

// The page remembers versions between tests, so no two tests can use the same one.
let versions = 0;

/** A server that checks versions like the real one: a save or delete only works for the row's current version. */
function startServer(tabs: Record<string, Row[]>, headers: string[]) {
  const changed = (row: Row) => ({ ...row, _row_version: `version ${++versions}` });
  for (const tab of Object.keys(tabs)) tabs[tab] = tabs[tab].map(changed);
  // Like the server, a tab's name matches without spaces at its ends or capitals: "Govt Tender " is "Govt Tender".
  const named = (name: string) => Object.keys(tabs).find((tab) => tab.trim().toLowerCase() === name.trim().toLowerCase()) ?? name;

  const find = (url: URL, version: unknown) => {
    const tab = named(url.searchParams.get("sheet_range")!);
    const rowNum = Number(url.pathname.split("/").pop());
    const index = (tabs[tab] ?? []).findIndex((row) => row._row_num === rowNum && row._row_version === version);
    return { rows: tabs[tab], index };
  };
  const refused = () => Response.json({ detail: "This lead changed or moved" }, { status: 409 });

  const saves: Row[] = []; // The fields in each save, without the version
  const failedSaves: Row[] = [];
  const allowed = { loads: Promise.resolve(), saves: Promise.resolve() };
  const hold = (requests: "loads" | "saves") => {
    let release = () => {};
    allowed[requests] = new Promise((resolve) => (release = resolve));
    return release;
  };
  const notStored = "Intro Call"; // The sheet has no room for this column
  let someoneElseEdits: Row | null = null;
  const editRightAfterNextSave = (fields: Row) => (someoneElseEdits = fields);
  let online = true;
  const setOnline = (value: boolean) => (online = value);

  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://crm.test");
    if (!online) {
      if (init.method === "PUT") failedSaves.push(JSON.parse(String(init.body)));
      throw new TypeError("Failed to fetch");
    }
    if (url.pathname === "/api/sheets/data") {
      await allowed.loads;
      const rows = tabs[named(url.searchParams.get("sheet_range")!)] ?? [];
      return Response.json({ headers, rows, total: rows.length, configured: true });
    }
    if (url.pathname === "/api/dashboard/summary") {
      return Response.json({ configured: true, kpis: [], headers: [], visible_columns: [], column_order: [], graphs: [] });
    }
    if (url.pathname === "/api/sheets/auth-status") return Response.json({ authenticated: true, name: "Asha", email: "asha@cog.in" });
    if (init.method === "PUT") {
      const { _row_version, ...fields } = JSON.parse(String(init.body));
      saves.push(fields);
      await allowed.saves;
      const { rows, index } = find(url, _row_version);
      if (index === -1) return refused();
      const others: Row = {};
      for (const names of SAME_FIELD) {
        const sent = names.find((name) => name in fields);
        if (sent) names.forEach((name) => (others[name] = fields[sent]));
      }
      const old = rows[index];
      rows[index] = changed({ ...old, ...others, ...fields });
      if (notStored in fields) delete rows[index][notStored];
      const saved = Object.fromEntries(Object.entries(rows[index]).filter(([name]) => !name.startsWith("_")));
      const confirmed = !someoneElseEdits;
      if (someoneElseEdits) rows[index] = changed({ ...rows[index], ...someoneElseEdits });
      someoneElseEdits = null;
      return Response.json({ ok: true, row_version: confirmed ? rows[index]._row_version : null, lead: saved });
    }
    if (init.method === "DELETE") {
      const { rows, index } = find(url, url.searchParams.get("row_version"));
      if (index === -1) return refused();
      rows.splice(index, 1);
      return Response.json({ ok: true });
    }
    return Response.json([]);
  });
  return { tabs, saves, failedSaves, hold, setOnline, editRightAfterNextSave };
}

async function open(tab: string, tabs: Record<string, Row[]>, headers = HEADERS) {
  const { tabs: server, ...controls } = startServer(tabs, headers);
  await goToScreen(tab);
  render(
    <>
      <DashboardPage />
      <Toaster />
    </>
  );
  await screen.findAllByRole("heading", { level: 1 });
  return { server, ...controls, user: userEvent.setup() };
}

const rowFor = (company: string) => screen.getByRole("button", { name: company }).closest("tr")!;
// The table's batched save, not the edit window's "Save Changes"
const saveTable = (user: UserEvent, count = 1) => user.click(screen.getByRole("button", { name: `Save Changes (${count})` }));

it("saves two changes to the same lead in the table as one save", async () => {
  const { server, saves, user } = await open("active_leads", {
    "Active Leads": [lead({ Company: "Acme", Stage: "Contacted", Status: "Warm" })],
  });
  const [stage, status] = within(rowFor("Acme")).getAllByRole("combobox");
  await user.selectOptions(stage, "Won");
  await user.selectOptions(status, "Hot");
  expect(saves).toEqual([]);

  await saveTable(user);

  expect(await screen.findByText("Saved 1 lead")).toBeTruthy();
  expect(saves).toEqual([{ Stage: "Won", "Lead Status": "Won", Status: "Hot", Lead: "Hot" }]);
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

it("never shows or saves the Cog owner's email, but shows the client's email", async () => {
  const acme = lead({ Company: "Acme", Email: "ravi@client.in", "Email Id": "ravi@client.in", "POC email": "owner@cog.in" });
  const { saves, user } = await open("active_leads", { "Active Leads": [acme] }, [...HEADERS, "POC email"]);
  const ownerEmailShown = () =>
    screen.queryAllByText(/owner@cog\.in|^POC email$|Cog POC Email/).length + screen.queryAllByDisplayValue("owner@cog.in").length;

  expect(ownerEmailShown()).toBe(0);

  await user.click(screen.getByRole("button", { name: "Acme" }));
  expect(screen.getByText("ravi@client.in")).toBeTruthy();
  expect(ownerEmailShown()).toBe(0);

  await user.click(screen.getByRole("button", { name: /Action \/ Edit Lead/ }));
  await user.click(screen.getByTitle("Edit Lead Details"));
  expect(screen.getByDisplayValue("ravi@client.in")).toBeTruthy();
  expect(ownerEmailShown()).toBe(0);
  await user.type(screen.getByPlaceholderText("Client contact person"), " Kumar");
  await user.click(screen.getByRole("button", { name: "Save Changes" }));

  expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
  expect(saves).toEqual([{ "POC Name": "Ravi Kumar" }]);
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

// Reported after the merge of main (b1c2f04): deleting on Follow-Ups didn't delete the row in the sheet
it("deletes a lead from Follow-Ups in the sheet too", async () => {
  const { server, user } = await open("followups", {
    "Active Leads": [lead({ Company: "Acme", "Follow up date": "16-11-2026" }), lead({ Company: "Globex", _row_num: 3 })],
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const row = within(await screen.findByRole("table")).getByText("Acme").closest("tr")!;

  await user.click(within(row).getByTitle("Permanently delete lead row from Google Sheet & CRM"));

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

describe("only sends what the user changed", () => {
  // The forms show some of these differently, or fill them in when they're blank.
  const unusual = {
    Company: "Acme",
    Date: "",
    Stage: "",
    Status: "",
    "Cog POC": "",
    Requirement: "SEO/GEO/AEO + PR",
    "Revenue Estimations": "₹1,00,000",
    "Revenue Estimation (In INR) (Oct 26 - Mar 27)": "₹1,00,000",
    "Retainer Cost": "₹5,000",
    "Retainer cost": "₹5,000",
    Deadline: "TBD",
    "Follow up date": "1/12/26",
  };

  async function openEditWindow(user: UserEvent, company: string) {
    await user.click(within(rowFor(company)).getByTitle("Edit Lead"));
    await user.click(screen.getByTitle("Edit Lead Details"));
  }

  async function saveWindow(user: UserEvent) {
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull());
  }

  async function replace(user: UserEvent, shown: string, value: string) {
    const input = screen.getByDisplayValue(shown);
    await user.clear(input);
    if (value) await user.type(input, value);
  }

  it("when nothing is changed in the edit window", async () => {
    const { saves, user } = await open("followups", { "Active Leads": [lead(unusual)] });
    await user.click(screen.getByTitle("Edit lead details"));
    await user.click(screen.getByTitle("Edit Lead Details"));

    await saveWindow(user);

    expect(saves).toEqual([{}]);
  });

  it("when one field is cleared in the edit window", async () => {
    const { saves, user } = await open("active_leads", {
      "Active Leads": [lead({ ...unusual, Date: "10-11-2026", Phone: "111", "Contact No.": "111" })],
    });
    await openEditWindow(user, "Acme");
    await replace(user, "111", "");

    await saveWindow(user);

    expect(saves).toEqual([{ "Contact No.": "" }]);
  });

  it("when the edit window saves again, so the first save stays and can be undone", async () => {
    const { saves, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Phone: "111", "Contact No.": "111", "Email Id": "old@acme.in" })],
    });
    await openEditWindow(user, "Acme");
    await replace(user, "111", "222");
    await saveWindow(user);

    await user.click(screen.getByTitle("Edit Lead Details"));
    await replace(user, "old@acme.in", "new@acme.in");
    await saveWindow(user);

    await user.click(screen.getByTitle("Edit Lead Details"));
    await replace(user, "222", "111");
    await saveWindow(user);

    expect(saves).toEqual([{ "Contact No.": "222" }, { "Email Id": "new@acme.in" }, { "Contact No.": "111" }]);
  });

  it("when a lead is changed in the table, even back to its old value", async () => {
    const { server, saves, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Stage: "Contacted", Status: "Warm" })],
    });
    const [stage, status] = within(rowFor("Acme")).getAllByRole("combobox");
    await user.selectOptions(stage, "Won");
    await user.selectOptions(status, "Hot");
    await user.selectOptions(stage, "Contacted");

    await saveTable(user);

    // The stage went back to what's saved, so only the status is sent.
    await waitFor(() => expect(saves).toEqual([{ Status: "Hot", Lead: "Hot" }]));
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([{ Stage: "Contacted", Status: "Hot" }]));
  });

  it("when a proposal is moved and moved back before the first change is saved", async () => {
    const { server, saves, hold, user } = await open("proposals", {
      "Active Leads": [lead({ Company: "Acme", Stage: "Proposal sent" })],
    });
    await user.click(screen.getByRole("button", { name: "List Table" }));
    const releaseLoads = hold("loads");
    const stage = () => within(rowFor("Acme")).getByRole("combobox");

    await user.selectOptions(stage(), "Won");
    await waitFor(() => expect(saves).toHaveLength(1));
    await user.selectOptions(stage(), "Proposal sent");
    await waitFor(() => expect(saves).toHaveLength(2));
    releaseLoads();

    expect(saves[1]).toEqual({ Stage: "Proposal sent", "Lead Status": "Proposal sent" });
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([{ Stage: "Proposal sent" }]));
  });

  it("when the table is changed while the edit window's reload hasn't finished", async () => {
    const { server, saves, hold, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme" })],
    });
    await openEditWindow(user, "Acme");
    await replace(user, "Acme", "Acme India");
    const releaseLoads = hold("loads");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
    await user.click(screen.getByTitle("Close"));

    // The table shows the window's save at once, without waiting for the reload.
    await user.selectOptions(within(rowFor("Acme India")).getAllByRole("combobox")[0], "Won");
    await saveTable(user);
    await waitFor(() => expect(saves).toHaveLength(2));
    releaseLoads();

    expect(saves[1]).toEqual({ Stage: "Won", "Lead Status": "Won" });
    expect(await screen.findByRole("button", { name: "Acme India" })).toBeTruthy();
    expect(server["Active Leads"]).toMatchObject([{ Company: "Acme India", Stage: "Won" }]);
  });

  it("when a follow-up is postponed", async () => {
    const { saves, user } = await open("followups", {
      "Active Leads": [lead({ Company: "Acme", "Follow up date": "20-11-2026" })],
    });

    await user.click(within(await screen.findByRole("table")).getByTitle("Reschedule to Tomorrow"));

    await waitFor(() => expect(saves).toEqual([{ "Follow up date": "16/11/2026" }]));
  });

  it("when Data Platform's form is saved without changes", async () => {
    const { saves, user } = await open("data", { "Active Leads": [lead({ ...unusual, "Cog POC": "Asha" })] });
    await user.click(screen.getByRole("button", { name: "Quick Edit" }));

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
    expect(saves).toEqual([{}]);
  });

  it("when Data Platform's date, requirements and cost are changed", async () => {
    const { saves, user } = await open("data", {
      "Active Leads": [lead({ ...unusual, "Cog POC": "Asha", Requirement: "Branding" })],
    });
    await user.click(screen.getByRole("button", { name: "Quick Edit" }));
    fireEvent.change(screen.getByDisplayValue("2026-11-15"), { target: { value: "2026-11-12" } });
    await user.click(screen.getByText("Branding"));
    await user.click(screen.getByText("Website Design & Development"));
    await replace(user, "₹5,000", "6000");

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
    expect(saves).toEqual([
      { Date: "2026-11-12", Requirement: "Branding, Website Design & Development", "Retainer Cost": "6000" },
    ]);
  });

  describe("on Tenders", () => {
    const GOVT = "Govt Tender ";
    // "TBD" can't be shown in a date input, so the form shows a blank there.
    const tender = () => govtTender({ "Tender Name": "City Council", Requirement: "New website", Date: "TBD", Status: "Active" });

    it("when the tender form is saved without changes", async () => {
      const { saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      await user.click(await screen.findByTitle("Open Tender Detail Page"));
      await user.click(screen.getByRole("button", { name: "Edit" }));

      await user.click(screen.getByRole("button", { name: "Save Tender" }));

      expect(await screen.findByText("Tender saved successfully")).toBeTruthy();
      expect(saves).toEqual([{}]);
    });

    it("when the tender form is saved with a new requirement", async () => {
      const { server, saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      await user.click(await screen.findByTitle("Open Tender Detail Page"));
      await user.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.change(screen.getByDisplayValue("New website"), { target: { value: "New app" } });

      await user.click(screen.getByRole("button", { name: "Save Tender" }));

      expect(await screen.findByText("Tender saved successfully")).toBeTruthy();
      expect(saves).toEqual([{ Requirement: "New app" }]);
      expect(server[GOVT]).toMatchObject([{ Requirement: "New app", "Tender Name": "City Council" }]);
    });

    it("when the stage is changed in its details, and then changed back, it's saved to its own Stage column", async () => {
      const { saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      await user.click(await screen.findByTitle("Open Tender Detail Page"));

      for (const stage of ["Under Review", "Tender Identified"]) {
        await user.click(screen.getByRole("button", { name: stage }));
        expect(await screen.findByText(`Tender stage updated to "${stage}"`)).toBeTruthy();
      }

      // Stage has its own column now, even though this tab started without one - it never touches Status.
      expect(saves).toEqual([{ Stage: "Under Review" }, { Stage: "Tender Identified" }]);
    });

    it("when the tender form is saved without changes after its stage was changed", async () => {
      const { saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      await user.click(await screen.findByTitle("Open Tender Detail Page"));
      await user.click(screen.getByRole("button", { name: "Under Review" }));
      expect(await screen.findByText(/^Tender stage updated/)).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.click(screen.getByRole("button", { name: "Save Tender" }));

      expect(await screen.findByText("Tender saved successfully")).toBeTruthy();
      expect(saves).toEqual([{ Stage: "Under Review" }, {}]);
    });

    it("when the status is changed in the table, the stage is left alone", async () => {
      const { saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      const row = (await screen.findByTitle("Open Tender Detail Page")).closest("tr")!;

      await user.selectOptions(within(row).getAllByRole("combobox")[1], "Internal Discussion");

      await waitFor(() => expect(saves).toEqual([{ Status: "Internal Discussion" }]));
    });

    it("stage and status update independently, each to its own column, in either order", async () => {
      const { saves, user } = await open("tenders", { [GOVT]: [tender()] }, GOVT_TENDER_HEADERS);
      const row = (await screen.findByTitle("Open Tender Detail Page")).closest("tr")!;
      const [stage, status] = within(row).getAllByRole("combobox");

      await user.selectOptions(stage, "Won");
      await waitFor(() => expect(saves).toEqual([{ Stage: "Won" }]));
      expect((status as HTMLSelectElement).value).toBe("Active");

      await user.selectOptions(status, "Internal Discussion");
      await waitFor(() => expect(saves).toEqual([{ Stage: "Won" }, { Status: "Internal Discussion" }]));
      expect((stage as HTMLSelectElement).value).toBe("Won");
    });

    it("when a tender is deleted, only its row in its own tab", async () => {
      const acme = lead({ Company: "Acme", _row_num: 2 });
      const { server, user } = await open("tenders", {
        "Active Leads": [acme],
        [GOVT]: [tender(), govtTender({ "Tender Name": "Metro Rail Corp", Requirement: "Signage", _row_num: 3 })],
      }, GOVT_TENDER_HEADERS);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      await user.click(await screen.findByRole("button", { name: "New website" }));

      await user.click(screen.getByRole("button", { name: "Delete Tender" }));

      expect(await screen.findByText("Lead deleted successfully")).toBeTruthy();
      expect(server[GOVT]).toMatchObject([{ "Tender Name": "Metro Rail Corp" }]);
      expect(server["Active Leads"]).toMatchObject([{ Company: "Acme" }]);
    });
  });
});

describe("a change that wasn't saved", () => {
  const stageOf = (company: string) => within(rowFor(company)).getAllByRole("combobox")[0];
  const saveFailed = () => screen.findAllByText("Failed to fetch");

  it("stays unsaved in a lead list, with its error, and is sent again by Save Changes", async () => {
    const { server, saves, failedSaves, setOnline, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Stage: "Contacted" })],
    });
    setOnline(false);
    await user.selectOptions(stageOf("Acme"), "Won");
    await saveTable(user);
    expect(await within(rowFor("Acme")).findByText("Failed to fetch")).toBeTruthy();
    expect(failedSaves).toMatchObject([{ Stage: "Won" }]);
    expect((stageOf("Acme") as HTMLSelectElement).value).toBe("Won");
    setOnline(true);

    await saveTable(user);

    await waitFor(() => expect(saves).toEqual([{ Stage: "Won", "Lead Status": "Won" }]));
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([{ Stage: "Won" }]));
  });

  it.each([
    { screenName: "Proposals", tab: "proposals", shown: "Proposal sent" },
  ])("is sent again when it's chosen again on $screenName, even if the reload also failed", async ({ tab, shown }) => {
    const { server, saves, failedSaves, setOnline, user } = await open(tab, {
      "Active Leads": [lead({ Company: "Acme", Stage: shown })],
    });
    if (tab === "proposals") await user.click(screen.getByRole("button", { name: "List Table" }));
    setOnline(false);
    await user.selectOptions(stageOf("Acme"), "Won");
    await saveFailed();
    expect(failedSaves).toMatchObject([{ Stage: "Won" }]);
    setOnline(true);

    fireEvent.change(stageOf("Acme"), { target: { value: "Won" } });

    await waitFor(() => expect(saves).toEqual([{ Stage: "Won", "Lead Status": "Won" }]));
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([{ Stage: "Won" }]));
  });

  // If the failed value reached the lead under any of its names, the edit window would save it.
  it.each([
    { field: "Stage", dropdown: 0, old: "Contacted", failed: "Won" },
    { field: "Status", dropdown: 1, old: "Warm", failed: "Hot" },
  ])("in the table isn't in the edit window once discarded, so saving that window doesn't send the failed $field", async (test) => {
    const { saves, setOnline, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", [test.field]: test.old })],
    });
    setOnline(false);
    await user.selectOptions(within(rowFor("Acme")).getAllByRole("combobox")[test.dropdown], test.failed);
    await saveTable(user);
    await saveFailed();
    setOnline(true);
    await user.click(within(rowFor("Acme")).getByTitle("Edit Lead"));
    await user.click(screen.getByRole("button", { name: "Discard and open" }));
    await user.click(screen.getByTitle("Edit Lead Details"));

    const saveButton = screen.getByRole("button", { name: "Save Changes" });
    expect(within(saveButton.closest("form")!).queryByDisplayValue(test.failed)).toBeNull();
    await user.click(saveButton);

    await waitFor(() => expect(saves).toEqual([{}]));
  });

  it("is sent again from the same edit window", async () => {
    const { saves, failedSaves, setOnline, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme" })],
    });
    await user.click(within(rowFor("Acme")).getByTitle("Edit Lead"));
    await user.click(screen.getByTitle("Edit Lead Details"));
    await user.type(screen.getByPlaceholderText("Client contact person"), " Kumar");
    vi.spyOn(console, "error").mockImplementation(() => {}); // The window also logs the error.
    setOnline(false);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await saveFailed();
    expect(failedSaves).toMatchObject([{ "POC Name": "Ravi Kumar" }]);
    setOnline(true);

    await user.click(await screen.findByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saves).toEqual([{ "POC Name": "Ravi Kumar" }]));
  });

  it("is sent again from a tender's details", async () => {
    const { saves, failedSaves, setOnline, user } = await open("tenders", {
      "Govt Tender ": [lead({ Company: "City Council", Stage: "Tender Identified", _sheet_tab: "Govt Tender " })],
    });
    await user.click(await screen.findByTitle("Open Tender Detail Page"));
    setOnline(false);
    await user.click(screen.getByRole("button", { name: "Under Review" }));
    await saveFailed();
    expect(failedSaves).toMatchObject([{ Stage: "Under Review" }]);
    setOnline(true);

    await user.click(screen.getByRole("button", { name: "Under Review" }));

    await waitFor(() => expect(saves).toEqual([{ Stage: "Under Review" }]));
  });
});

describe("choosing the old value again while the first change is still being saved", () => {
  it("is kept as unsaved in a lead list, and saved by the next Save Changes", async () => {
    const { server, saves, hold, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Status: "Warm" })],
    });
    const status = () => within(rowFor("Acme")).getAllByRole<HTMLSelectElement>("combobox")[1];
    const releaseSaves = hold("saves");
    await user.selectOptions(status(), "Hot");
    await saveTable(user);
    await waitFor(() => expect(saves).toHaveLength(1));

    await user.selectOptions(status(), "Warm");
    releaseSaves();
    await user.click(await screen.findByRole("button", { name: "Save Changes (1)" }));

    await waitFor(() => expect(saves).toEqual([{ Status: "Hot", Lead: "Hot" }, { Status: "Warm", Lead: "Warm" }]));
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([{ Status: "Warm" }]));
  });

  it("is saved in a tender's details", async () => {
    const { server, saves, hold, user } = await open("tenders", {
      "Govt Tender ": [lead({ Company: "City Council", Stage: "Tender Identified", _sheet_tab: "Govt Tender " })],
    });
    await user.click(await screen.findByTitle("Open Tender Detail Page"));
    const releaseSaves = hold("saves");

    await user.click(screen.getByRole("button", { name: "Under Review" }));
    await user.click(screen.getByRole("button", { name: "Tender Identified" }));
    releaseSaves();

    await waitFor(() => expect(saves).toEqual([{ Stage: "Under Review" }, { Stage: "Tender Identified" }]));
    await waitFor(() => expect(server["Govt Tender "]).toMatchObject([{ Stage: "Tender Identified" }]));
  });

  it("is saved on Follow-Ups, after another lead was postponed", async () => {
    const { server, saves, hold, user } = await open("followups", {
      "Active Leads": [
        lead({ Company: "Acme", "Follow up date": "16-11-2026" }),
        lead({ Company: "Beta", "Follow up date": "16-11-2026", _row_num: 3 }),
      ],
    });
    const table = await screen.findByRole("table");
    const postpone = (company: string, title: string) =>
      user.click(within(within(table).getByText(company).closest("tr")!).getByTitle(title));
    const releaseSaves = hold("saves");

    await postpone("Acme", "Reschedule +3 days");
    await postpone("Beta", "Reschedule +3 days");
    await postpone("Acme", "Reschedule to Tomorrow");
    releaseSaves();

    await waitFor(() => expect(saves).toEqual([
      { "Follow up date": "18/11/2026" }, { "Follow up date": "18/11/2026" }, { "Follow up date": "16/11/2026" },
    ]));
    await waitFor(() => expect(server["Active Leads"]).toMatchObject([
      { Company: "Acme", "Follow up date": "16/11/2026" }, { Company: "Beta", "Follow up date": "18/11/2026" },
    ]));
  });

});

describe("saves to the column the value was shown from", () => {
  it.each([
    { dropdown: 0, name: "Stage", other: "Lead Status", chosen: "Won" },
    { dropdown: 1, name: "Status", other: "Lead", chosen: "Hot" },
  ])("only $name changes in a lead list if $other is different", async ({ dropdown, name, other, chosen }) => {
    const { saves, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Stage: "Proposal sent", Status: "Warm", [other]: "Different" })],
    });
    await user.selectOptions(within(rowFor("Acme")).getAllByRole("combobox")[dropdown], chosen);

    await saveTable(user);

    await waitFor(() => expect(saves).toEqual([{ [name]: chosen }]));
  });

  it.each([
    { tab: "proposals", dropdown: 0, name: "Stage", other: "Lead Status", chosen: "Won" },
  ])("only $name changes on $tab if $other is different", async ({ tab, dropdown, name, other, chosen }) => {
    const { saves, user } = await open(tab, {
      "Active Leads": [lead({ Company: "Acme", Stage: "Proposal sent", Status: "Warm", [other]: "Different" })],
    });
    if (tab === "proposals") await user.click(screen.getByRole("button", { name: "List Table" }));

    await user.selectOptions(within(rowFor("Acme")).getAllByRole("combobox")[dropdown], chosen);

    await waitFor(() => expect(saves).toEqual([{ [name]: chosen }]));
  });

  it.each([
    { fields: { Stage: "Contacted", "Lead Status": "Lost" }, shown: "Contacted", chosen: "Lost", saved: { Stage: "Lost" } },
    { fields: { Status: "Warm", Lead: "Hot" }, shown: "Warm", chosen: "Hot", saved: { Status: "Hot" } },
    { fields: { "Lead Source": "", Source: "", Sources: "Website" }, shown: "Website", chosen: "Referral",
      saved: { Sources: "Referral" } },
  ])("in the edit window, when $shown is changed to $chosen", async ({ fields, shown, chosen, saved }) => {
    const { saves, user } = await open("followups", {
      "Active Leads": [lead({ Company: "Acme", "Follow up date": "20-11-2026", ...fields })],
    });
    await user.click(screen.getByTitle("Edit lead details"));
    await user.click(screen.getByTitle("Edit Lead Details"));

    const saveButton = screen.getByRole("button", { name: "Save Changes" });
    await user.selectOptions(within(saveButton.closest("form")!).getByDisplayValue(shown), chosen);
    await user.click(saveButton);

    await waitFor(() => expect(saves).toEqual([saved]));
  });

  it.each([
    { label: "advert link", fields: { "Lead Source Link": "old text" }, saved: "Lead Source Link" },
    { label: "company", fields: { Company: "old text", "Company Name": "Other name" }, saved: "Company" },
    { label: "deadline", fields: { Deadline: "01-12-2026", "Due Date": "05-12-2026" }, shown: "2026-12-01", saved: "Deadline" },
  ])("in the edit window, for the $label", async ({ fields, saved, shown = "old text" }) => {
    const { saves, user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", ...fields } as Row)],
    });
    await user.click(screen.getByTitle("Edit Lead"));
    await user.click(screen.getByTitle("Edit Lead Details"));
    const value = shown === "old text" ? "new text" : "2026-12-09";

    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    fireEvent.change(within(form).getByDisplayValue(shown), { target: { value } });
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saves).toEqual([{ [saved]: value }]));
  });

  it("on Proposals, when another stage heading comes first", async () => {
    const { saves, user } = await open(
      "proposals",
      { "Active Leads": [lead({ Company: "Acme", "Deal Stage": "Proposal sent", Stage: "Contacted" })] },
      ["Deal Stage", ...HEADERS]
    );
    await user.click(screen.getByRole("button", { name: "List Table" }));

    await user.selectOptions(within(rowFor("Acme")).getByRole("combobox"), "Won");

    await waitFor(() => expect(saves).toEqual([{ "Deal Stage": "Won" }]));
  });

  it.each([
    { button: "Reschedule to Tomorrow", saved: "16/11/2026" },
    { button: "Clear follow-up schedule (keep lead in CRM)", saved: "" },
  ])("on Follow-Ups, for $button, when the date is in another column", async ({ button, saved }) => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { saves, user } = await open(
      "followups",
      { "Active Leads": [lead({ Company: "Acme", "Follow up by": "", "Next follow date": "20-11-2026" })] },
      ["Follow up by", "Next follow date", ...HEADERS]
    );

    await user.click((await screen.findAllByTitle(button))[0]);

    await waitFor(() => expect(saves).toEqual([{ "Next follow date": saved }]));
  });
});

describe("Data Platform's Quick Edit", () => {
  const REVENUE = "Revenue Estimation (In INR) (Oct 26 - Mar 27)";
  const different = () =>
    lead({
      Company: "Acme Ltd",
      "Company/Brand Name": "RoadRunner",
      "Company Name": "Acme Ltd",
      Name: "Ravi",
      "POC Name": "Ravi",
      "Company POC Name": "Meera",
      Phone: "111",
      "Contact No.": "111",
      "Company POC Phone Number": "222",
      Email: "a@acme.in",
      "Email Id": "a@acme.in",
      "Company POC Email ID": "b@acme.in",
      "Cog POC": "Asha",
      "Cog POC Name": "Kiran",
      Requirement: "BRANDING",
      "Revenue Estimations": "900",
      [REVENUE]: "900",
    });
  const headers = [
    ...HEADERS, "Company/Brand Name", "Company Name", "POC Name", "Company POC Name", "Contact No.",
    "Company POC Phone Number", "Email Id", "Company POC Email ID", "Cog POC Name", "Lead Source", REVENUE,
  ];

  async function openQuickEdit(fields: Row = {}, moreHeaders: string[] = [], keepHeader = (_name: string) => true) {
    const shownHeaders = [...headers, ...moreHeaders].filter(keepHeader);
    const opened = await open("data", { "Active Leads": [{ ...different(), ...fields }] }, shownHeaders);
    await opened.user.click(screen.getByRole("button", { name: "Quick Edit" }));
    return opened;
  }

  async function saveQuickEdit(user: UserEvent) {
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
  }

  it.each([
    { shown: "RoadRunner", name: "Company/Brand Name" },
    { shown: "Meera", name: "Company POC Name" },
    { shown: "222", name: "Company POC Phone Number" },
    { shown: "b@acme.in", name: "Company POC Email ID" },
    { shown: "Kiran", name: "Cog POC Name" },
  ])("only changes $name when only that field is edited", async ({ shown, name }) => {
    const { saves, user } = await openQuickEdit();
    const value = shown.includes("@") ? "new@acme.in" : "new text";
    fireEvent.change(screen.getByDisplayValue(shown), { target: { value } });

    await saveQuickEdit(user);

    expect(saves).toEqual([{ [name]: value }]);
  });

  it.each(["", "900", "different"])("never changes a separate Revenue column (%j)", async (revenue) => {
    const { saves, user } = await openQuickEdit({ Revenue: revenue }, ["Revenue"]);
    fireEvent.change(screen.getByDisplayValue("900"), { target: { value: "950" } });

    await saveQuickEdit(user);

    expect(saves).toEqual([{ "Revenue Estimations": "950" }]);
  });

  it.each([
    { shown: "RoadRunner", name: "Company/Brand Name", separate: "company" },
    { shown: "RoadRunner", name: "Company/Brand Name", separate: "COMPANY" },
    { shown: "Meera", name: "Company POC Name", separate: "poc_name" },
    { shown: "222", name: "Company POC Phone Number", separate: "phone" },
    { shown: "b@acme.in", name: "Company POC Email ID", separate: "email" },
    { shown: "Kiran", name: "Cog POC Name", separate: "cog_poc" },
  ])("never changes a separate $separate column", async ({ shown, name, separate }) => {
    for (const value of ["", shown]) {
      const { saves, user } = await openQuickEdit({ [separate]: value }, [separate]);
      const changed = shown.includes("@") ? "new@acme.in" : "new text";
      fireEvent.change(screen.getByDisplayValue(shown), { target: { value: changed } });

      await saveQuickEdit(user);

      expect(saves).toEqual([{ [name]: changed }]);
      cleanup();
    }
  });

  it("uses a heading the list has when the field is blank", async () => {
    const { saves, user } = await openQuickEdit({
      Phone: "", "Contact No.": "", "Company POC Phone Number": "",
    }, [], (name) => name !== "Company POC Phone Number");
    fireEvent.change(screen.getByPlaceholderText("+91 98765 43210"), { target: { value: "999" } });

    await saveQuickEdit(user);

    expect(saves).toEqual([{ Phone: "999" }]);
  });

  describe("costs", () => {
    const costs = { "Retainer Cost": "500", "Retainer cost": "500" };
    const none = { "Revenue Estimations": "", [REVENUE]: "" };

    it("keeps the cost that isn't shown", async () => {
      const { saves, user } = await openQuickEdit(costs);
      fireEvent.change(screen.getByDisplayValue("500"), { target: { value: "600" } });

      await saveQuickEdit(user);

      expect(saves).toEqual([{ "Retainer Cost": "600" }]);
    });

    it("shows the other type's own cost after switching, and keeps both", async () => {
      const { saves, user } = await openQuickEdit(costs);
      await user.click(screen.getByRole("button", { name: /Project/ }));
      fireEvent.change(screen.getByDisplayValue("900"), { target: { value: "950" } });

      await saveQuickEdit(user);

      expect(saves).toEqual([{ "Revenue Estimations": "950", "Type of Project": "Project" }]);
    });

    it("moves the cost that was shown if the other type has none", async () => {
      const { saves, user } = await openQuickEdit({ ...costs, ...none });
      await user.click(screen.getByRole("button", { name: /Project/ }));

      await saveQuickEdit(user);

      expect(saves).toEqual([{ "Revenue Estimations": "500", "Retainer Cost": "", "Type of Project": "Project" }]);
    });

    it.each(["", "  "])("clears a moved cost (%j)", async (cleared) => {
      const { saves, user } = await openQuickEdit({ ...costs, ...none });
      await user.click(screen.getByRole("button", { name: /Project/ }));
      const box = screen.getByDisplayValue("500");
      fireEvent.change(box, { target: { value: cleared } });
      // The box is required, so the browser would block an empty one. Spaces get past that check.
      fireEvent.submit(box.closest("form")!);

      expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
      expect(saves).toEqual([{ "Retainer Cost": "", "Type of Project": "Project" }]);
    });

    it("keeps the first cost when the new type's own cost is cleared", async () => {
      const { saves, user } = await openQuickEdit(costs);
      await user.click(screen.getByRole("button", { name: /Project/ }));
      const box = screen.getByDisplayValue("900");
      fireEvent.change(box, { target: { value: "" } });
      fireEvent.submit(box.closest("form")!);

      expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
      expect(saves).toEqual([{ "Revenue Estimations": "", "Type of Project": "Project" }]);
    });

    it("changes nothing after switching type and back", async () => {
      const { saves, user } = await openQuickEdit({ ...costs, ...none, "Type of Project": "Retainer" });
      await user.click(screen.getByRole("button", { name: /Project/ }));
      await user.click(screen.getByRole("button", { name: /Retainer/ }));

      await saveQuickEdit(user);

      expect(saves).toEqual([{}]);
    });
  });
});

describe("a pre-filled value the user chose", () => {
  const blank = {
    Company: "Acme", Date: "", Stage: "", Status: "", "Cog POC": "", "Type of Project": "", "Follow up date": "20-11-2026",
  };

  async function openBlankLead(fields: Row = {}) {
    const opened = await open("followups", { "Active Leads": [lead({ ...blank, ...fields })] });
    await opened.user.click(screen.getByTitle("Edit lead details"));
    await opened.user.click(screen.getByTitle("Edit Lead Details"));
    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    const set = (from: string, to: string) =>
      fireEvent.change(within(form).getByDisplayValue(from), { target: { value: to } });
    return { ...opened, set };
  }

  it.each([
    { shown: "Hot", other: "Warm", saved: { Status: "Hot", Lead: "Hot" } },
    { shown: "Lead", other: "Won", saved: { Stage: "Lead", "Lead Status": "Lead" } },
    { shown: "Project", other: "Retainer", saved: { "Type of Project": "Project" } },
    { shown: "Asha", other: "Kiran", saved: { "Cog POC": "Asha" } },
    { shown: "2026-11-15", other: "2026-11-10", saved: { Date: "2026-11-15" } },
  ])("is saved in the edit window after changing $shown to $other and back", async ({ shown, other, saved }) => {
    const { saves, user, set } = await openBlankLead();
    set(shown, other);
    set(other, shown);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saves).toEqual([saved]));
  });

  it.each([
    { name: "a phone number", shown: "98", other: "99", fields: { Phone: "98", "Contact No.": "98" } },
    { name: "a cost with a currency sign", shown: "5,000", other: "6000", fields: { "Retainer Cost": "₹5,000" } },
    { name: "a date", shown: "2026-12-01", other: "2026-12-05", fields: { Deadline: "1/12/26" } },
  ])("isn't saved if it's put back to the real value: $name", async ({ shown, other, fields }) => {
    const { saves, user, set } = await openBlankLead(fields as Row);
    set(shown, other);
    set(other, shown);

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saves).toEqual([{}]));
  });

  it("doesn't clear text that a date box can't show", async () => {
    const { saves, user } = await openBlankLead({ Deadline: "TBD" });
    const deadline = screen.getByText("Deadline Date", { selector: "label" }).parentElement!.querySelector("input")!;
    fireEvent.change(deadline, { target: { value: "2026-12-05" } });
    fireEvent.change(deadline, { target: { value: "" } });

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(saves).toEqual([{}]));
  });

  describe("on Quick Edit", () => {
    async function openQuickEdit(fields: Row = {}) {
      const opened = await open("data", {
        "Active Leads": [lead({ ...blank, "Cog POC": "Asha", Requirement: "BRANDING", ...fields })],
      });
      await opened.user.click(screen.getByRole("button", { name: "Quick Edit" }));
      return opened;
    }

    async function expectSaved(user: UserEvent, saves: Row[], saved: Row) {
      await user.click(screen.getByRole("button", { name: "Save Changes" }));
      expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
      expect(saves).toEqual([saved]);
    }

    it("saves the date", async () => {
      const { saves, user } = await openQuickEdit();
      fireEvent.change(screen.getByDisplayValue("2026-11-15"), { target: { value: "2026-11-10" } });
      fireEvent.change(screen.getByDisplayValue("2026-11-10"), { target: { value: "2026-11-15" } });

      await expectSaved(user, saves, { Date: "2026-11-15" });
    });

    it("saves the project type, even if it was already selected", async () => {
      const { saves, user } = await openQuickEdit();
      await user.click(screen.getByRole("button", { name: /Project/ }));

      await expectSaved(user, saves, { "Type of Project": "Project" });
    });

    it("keeps the sheet's own wording for the same project type", async () => {
      const { saves, user } = await openQuickEdit({ "Type of Project": "Monthly retainer", "Retainer Cost": "500" });
      await user.click(screen.getByRole("button", { name: /Retainer/ }));

      await expectSaved(user, saves, {});
    });
  });
});

describe("the edit window after a save", () => {
  const REVENUE = "Revenue Estimation (In INR) (Oct 26 - Mar 27)";

  async function openWindow(fields: Row = {}) {
    const opened = await open("followups", {
      "Active Leads": [lead({ Company: "Acme", "Follow up date": "20-11-2026", ...fields })],
    });
    await opened.user.click(screen.getByTitle("Edit lead details"));
    return { ...opened, ...windowForm(opened.user) };
  }

  function windowForm(user: UserEvent) {
    const form = () => screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    const set = (from: string, to: string) =>
      fireEvent.change(within(form()).getAllByDisplayValue(from)[0], { target: { value: to } });
    const field = (label: string) =>
      within(form()).getByText(label, { selector: "label" }).parentElement!.querySelector<HTMLInputElement>("input, select, textarea")!;
    const save = async () => {
      await user.click(screen.getByRole("button", { name: "Save Changes" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull());
    };
    const edit = () => user.click(screen.getByTitle("Edit Lead Details"));
    return { set, field, save, edit };
  }

  it.each([
    { name: "Contact No.", other: "Phone", value: "111", shown: "111" },
    { name: "Email Id", other: "Email", value: "a@acme.in", shown: "a@acme.in" },
    { name: "POC Name", other: "Name", value: "Meera", shown: "Meera" },
    { name: "Retainer Cost", other: "Retainer cost", value: "₹5,000", shown: "5,000" },
    { name: "Remarks /Updates", other: "Last Update", value: "Call back", shown: "Call back" },
    { name: "Lead Source", other: "Source", value: "Website", shown: "Website" },
    { name: "Deadline", other: "deadline", value: "01-12-2026", shown: "2026-12-01" },
  ])("shows $name as cleared, and can put the old value back", async ({ name, other, value, shown }) => {
    const { saves, set, save, edit } = await openWindow({ [name]: value, [other]: value });
    await edit();
    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    const inputs = () => Array.from(
      screen.getByRole("button", { name: "Save Changes" }).closest("form")!
        .querySelectorAll<HTMLInputElement>("input, select, textarea")
    );
    const position = inputs().indexOf(within(form).getByDisplayValue(shown) as HTMLInputElement);
    set(shown, "");
    await save();

    await edit();
    expect(inputs()[position].value).toBe("");
    fireEvent.change(inputs()[position], { target: { value: shown } });
    await save();

    expect(saves.map((fields) => fields[name])).toEqual(["", shown]);
  });

  it("doesn't show a value that couldn't be stored", async () => {
    const { saves, field, save, edit } = await openWindow();
    await edit();
    fireEvent.change(field("Intro Call"), { target: { value: "Done" } });
    await save();

    await edit();

    expect(field("Intro Call").value).toBe("");
    expect(saves).toEqual([{ "Intro Call": "Done" }]);
  });

  it("doesn't count someone else's change as shown, or save over it", async () => {
    const { server, saves, set, save, edit, user, editRightAfterNextSave } = await openWindow({
      Phone: "111", "Contact No.": "111", Email: "a@acme.in", "Email Id": "a@acme.in",
    });
    editRightAfterNextSave({ "Email Id": "someone@else.in", Email: "someone@else.in" });
    vi.spyOn(console, "error").mockImplementation(() => {}); // The window also logs the error.
    await edit();
    set("111", "222");
    await save();

    await edit();
    expect(screen.getByDisplayValue("a@acme.in")).toBeTruthy();
    set("a@acme.in", "mine@acme.in");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect((await screen.findAllByText(/API error 409/)).length).toBeGreaterThan(0);
    expect(saves).toHaveLength(2);
    expect(server["Active Leads"]).toMatchObject([{ Phone: "222", Email: "someone@else.in" }]);
  });

  it("works for two quick saves", async () => {
    const { server, set, save, edit } = await openWindow({
      Phone: "111", "Contact No.": "111", [REVENUE]: "900", "Revenue Estimations": "900",
    });
    for (const [from, to] of [["111", ""], ["900", "950"]]) {
      await edit();
      set(from, to);
      await save();
    }

    expect(screen.queryByText(/API error/)).toBeNull();
    expect(server["Active Leads"]).toMatchObject([{ Phone: "", "Contact No.": "", [REVENUE]: "950" }]);
  });

  it("tender details also show what the server has", async () => {
    const { user } = await open("tenders", {
      "Govt Tender ": [lead({ Company: "City Council", Stage: "Tender Identified", Deadline: "01-12-2026", _sheet_tab: "Govt Tender " })],
    });
    await user.click(await screen.findByTitle("Open Tender Detail Page"));
    vi.spyOn(api, "updateLead").mockResolvedValueOnce({
      ok: true,
      row_version: "v2",
      lead: { Company: "City Council", Stage: "Under Review", Requirement: "Calculated by the server" },
    });

    await user.click(screen.getByRole("button", { name: "Under Review" }));

    expect((await screen.findAllByText("Calculated by the server")).length).toBeGreaterThan(0);
  });
});

describe("dropdowns show the lead's own value, even if it isn't one of the choices", () => {
  const fields = { Status: "Trial", "Type of Project": "Monthly retainer", "Follow up date": "20-11-2026" };

  it.each(["Trial", "Monthly retainer"])("in the edit window, for %s", async (value) => {
    const { user } = await open("followups", { "Active Leads": [lead({ Company: "Acme", ...fields })] });
    await user.click(screen.getByTitle("Edit lead details"));
    await user.click(screen.getByTitle("Edit Lead Details"));

    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    expect(within(form).getByDisplayValue(value)).toBeTruthy();
  });

  it.each(["Contacted", "Trial", "Limited"])("in the tender form, for %s", async (value) => {
    const { user } = await open(
      "tenders",
      { "Govt Tender ": [lead({ Company: "City Council", Stage: "Contacted", "Tender Type": "Limited", ...fields, _sheet_tab: "Govt Tender " })] },
      ["Tender Type", ...HEADERS]
    );
    await user.click(await screen.findByTitle("Open Tender Detail Page"));
    await user.click(screen.getByRole("button", { name: "Edit" }));

    const form = screen.getByRole("button", { name: "Save Tender" }).closest("form")!;
    expect(within(form).getByDisplayValue(value)).toBeTruthy();
  });
});

describe("a lead with several follow-up dates on Follow-Ups", () => {
  const LATEST = "Follow Up Date (Latest )";
  const dates = {
    Company: "Acme",
    "Follow up date": "05-12-2026",
    [LATEST]: "20-11-2026",
    "Follow Up Date": "05-12-2026",
    "Next follow date": "25-12-2026",
    "Follow up reminder date": "TBD",
    "Follow-up updates": "Called on 5 December",
    "Follow update notes": "1/12/2026",
  };

  async function click(title: string, fields: Row = {}) {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const opened = await open(
      "followups",
      { "Active Leads": [lead({ ...dates, ...fields })] },
      ["Follow-up updates", ...HEADERS, LATEST, "Next follow date"]
    );
    await opened.user.click((await screen.findAllByTitle(title))[0]);
    return opened;
  }
  const everyDate = (value: string) => ({
    "Follow up date": value, [LATEST]: value, "Follow Up Date": value, "Next follow date": value,
  });

  it("is removed from the list by Clear, and its notes are kept", async () => {
    const { server, saves } = await click("Clear follow-up schedule (keep lead in CRM)");

    await waitFor(() => expect(saves).toEqual([everyDate("")]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acme" })).toBeNull());
    expect(server["Active Leads"]).toMatchObject([
      { ...everyDate(""), "Follow-up updates": "Called on 5 December", "Follow update notes": "1/12/2026" },
    ]);
  });

  it.each(["05-12-2026", "16/11/2026"])("shows the new date after Postpone (from %s)", async (shown) => {
    const { saves } = await click("Reschedule to Tomorrow", { "Follow up date": shown });

    await waitFor(() => expect(saves).toEqual([{ "Follow up date": "16/11/2026" }]));
    // Dates are always shown as DD/MM/YYYY, whatever the sheet holds (main's formatDate, the user's decision)
    expect(await within(await screen.findByRole("table")).findByText("16/11/2026")).toBeTruthy();
    expect(within(screen.getByRole("table")).queryByText("05/12/2026")).toBeNull();
  });
});

it("does not bring back a failed table edit that was changed back", async () => {
  const { saves, setOnline, user } = await open("active_leads", {
    "Active Leads": [lead({ Company: "Acme", Stage: "Contacted", Status: "Warm" })],
  });
  const dropdown = (index: number) => within(rowFor("Acme")).getAllByRole<HTMLSelectElement>("combobox")[index];
  setOnline(false);
  await user.selectOptions(dropdown(0), "Won");
  await saveTable(user);
  expect(await within(rowFor("Acme")).findByText("Failed to fetch")).toBeTruthy();
  setOnline(true);

  await user.selectOptions(dropdown(0), "Contacted");
  expect(within(rowFor("Acme")).queryByText("Failed to fetch")).toBeNull();
  await user.selectOptions(dropdown(1), "Hot");
  await saveTable(user);

  await waitFor(() => expect(saves).toEqual([{ Status: "Hot", Lead: "Hot" }]));
});

describe("unsaved changes in the table", () => {
  const stageOf = (company: string) => within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[0];

  it("hold back reloads until they're saved, while another lead's edit window save still shows at once", async () => {
    const { user } = await open("active_leads", {
      "Active Leads": [lead({ Company: "Acme", Stage: "Contacted" }), lead({ Company: "Globex", _row_num: 3 })],
    });
    const getSheetData = vi.spyOn(api, "getSheetData");
    const loads = () => getSheetData.mock.calls.length;
    await user.selectOptions(stageOf("Acme"), "Won");
    await user.click(within(rowFor("Globex")).getByTitle("Edit Lead"));
    await user.click(screen.getByTitle("Edit Lead Details"));
    const company = screen.getByDisplayValue("Globex");
    await user.clear(company);
    await user.type(company, "Globex India");
    const loadsBefore = loads();
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText("Lead updated successfully")).toBeTruthy();
    await user.click(screen.getByTitle("Close"));

    expect(screen.getByRole("button", { name: "Globex India" })).toBeTruthy();
    expect(stageOf("Acme").value).toBe("Won");
    expect(loads()).toBe(loadsBefore);

    await saveTable(user);

    await waitFor(() => expect(loads()).toBeGreaterThan(loadsBefore));
    expect(stageOf("Acme").value).toBe("Won");
  });

  it("must be saved or discarded before that lead's edit window opens, so the window shows them as saved", async () => {
    const { saves, user } = await open("active_leads", { "Active Leads": [lead({ Company: "Acme", Stage: "Contacted" })] });
    await user.selectOptions(stageOf("Acme"), "Won");

    await user.click(within(rowFor("Acme")).getByTitle("Edit Lead"));
    expect(screen.getByRole("dialog", { name: "Acme has 1 pending change" })).toBeTruthy();
    expect(screen.queryByTitle("Edit Lead Details")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save and open" }));

    await waitFor(() => expect(saves).toEqual([{ Stage: "Won", "Lead Status": "Won" }]));
    await user.click(await screen.findByTitle("Edit Lead Details"));
    const form = screen.getByRole("button", { name: "Save Changes" }).closest("form")!;
    expect(within(form).getByText("Stage").parentElement!.querySelector("select")!.value).toBe("Won");
    expect(screen.queryByRole("button", { name: /^Save Changes \(/ })).toBeNull();
  });

  it.each([
    { action: "Sync Now", asked: "Syncing now", act: (user: UserEvent) => user.click(screen.getByRole("button", { name: "Sync Now" })) },
    { action: "the Inbound link", asked: "Leaving this page", act: (user: UserEvent) => user.click(screen.getByRole("link", { name: "Inbound" })) },
  ])("ask before $action, and are kept if the user says no", async ({ asked, act }) => {
    const { saves, user } = await open("active_leads", { "Active Leads": [lead({ Company: "Acme", Stage: "Contacted" })] });
    await user.selectOptions(stageOf("Acme"), "Won");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    await act(user);

    expect(confirm).toHaveBeenCalledWith(`${asked} will discard your unsaved changes to 1 lead. Continue?`);
    expect(stageOf("Acme").value).toBe("Won");
    expect(screen.getByRole("button", { name: "Save Changes (1)" })).toBeTruthy();
    expect(saves).toEqual([]);
  });

  it("are discarded by Sync Now once the user says yes", async () => {
    const { saves, user } = await open("active_leads", { "Active Leads": [lead({ Company: "Acme", Stage: "Contacted" })] });
    await user.selectOptions(stageOf("Acme"), "Won");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await user.click(screen.getByRole("button", { name: "Sync Now" }));

    expect(confirm).toHaveBeenCalledWith("Syncing now will discard your unsaved changes to 1 lead. Continue?");
    expect(await screen.findByText("CRM dashboard synchronized")).toBeTruthy();
    expect(stageOf("Acme").value).toBe("Contacted");
    expect(screen.queryByRole("button", { name: /^Save Changes \(/ })).toBeNull();
    expect(saves).toEqual([]);
  });
});
