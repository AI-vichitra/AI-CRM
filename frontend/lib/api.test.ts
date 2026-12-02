import { beforeEach, describe, expect, it, vi } from "vitest";
import { api as Api } from "./api";

type Reply = { status?: number; body?: Record<string, unknown> };

// Each test starts with no remembered versions, like opening the CRM in a new browser tab.
let api: typeof Api;
let requests: { method: string; path: string; params: Record<string, string>; version: unknown; reply: (reply?: Reply) => void }[];

beforeEach(async () => {
  vi.resetModules();
  ({ api } = await import("./api"));
  requests = [];
  vi.stubGlobal("fetch", (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://crm.test");
    const params = Object.fromEntries(url.searchParams);
    const version = init.method === "PUT" ? JSON.parse(String(init.body))._row_version : params.row_version;
    return new Promise((resolve) => {
      const reply = ({ status = 200, body = {} }: Reply = {}) => resolve(Response.json(body, { status }));
      requests.push({ method: init.method ?? "GET", path: url.pathname, params, version, reply });
    });
  });
});

const nextRequest = (number: number) =>
  vi.waitFor(() => {
    expect(requests.length).toBeGreaterThanOrEqual(number);
    return requests[number - 1];
  });

/** Time for a request to be sent if it isn't waiting for anything. */
const letRequestsStart = () => new Promise((resolve) => setTimeout(resolve, 20));

const acme = (fields = {}) => ({ Company: "Acme", _row_num: 5, _sheet_tab: "Active Leads", _row_version: "v1", ...fields });
const save = (lead = acme()) => api.updateLead(lead._row_num, lead, lead._sheet_tab);
const remove = (lead = acme()) => api.deleteLead(lead._row_num, lead._sheet_tab, lead._row_version);

async function finishSave(number: number, row_version: string | null) {
  const request = await nextRequest(number);
  request.reply({ body: { ok: true, row_version } });
  return request.version;
}

async function load(rows: Record<string, unknown>[], bypassCache = true) {
  const number = requests.length + 1;
  const loaded = api.getSheetData(bypassCache, "Active Leads");
  (await nextRequest(number)).reply({ body: { headers: [], rows, total: rows.length, configured: true } });
  return loaded;
}

describe("saving and deleting leads", () => {
  it("sends one at a time, in order", async () => {
    const all = Promise.all([save(), save(acme({ _row_num: 6 })), remove(acme({ _row_num: 7 }))]);
    await letRequestsStart();
    expect(requests.map((r) => r.path)).toEqual(["/api/sheets/lead/5"]);

    await finishSave(1, "v2");
    await nextRequest(2);
    await letRequestsStart();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual(["PUT /api/sheets/lead/5", "PUT /api/sheets/lead/6"]);

    await finishSave(2, "v2");
    (await nextRequest(3)).reply({ body: { ok: true } });
    await all;
    expect(requests[2]).toMatchObject({ method: "DELETE", path: "/api/sheets/lead/7" });
  });

  it("sends the tab and version when deleting", async () => {
    const deleted = remove(acme({ _sheet_tab: "Active Leads from Sept " }));
    (await nextRequest(1)).reply({ body: { ok: true } });
    await deleted;

    expect(requests[0].params).toEqual({ sheet_range: "Active Leads from Sept ", row_version: "v1" });
  });

  it("uses the version from your own earlier saves of the same lead", async () => {
    const all = Promise.all([save(), save(), remove()]);

    expect(await finishSave(1, "v2")).toBe("v1");
    expect(await finishSave(2, "v3")).toBe("v2");
    const deleted = await nextRequest(3);
    expect(deleted.version).toBe("v3");
    deleted.reply({ body: { ok: true } });
    await all;
  });

  it("keeps using the lead's own version for another row or tab", async () => {
    const all = Promise.all([save(), save(acme({ _row_num: 6 })), save(acme({ _sheet_tab: "PR Leads" }))]);

    await finishSave(1, "v2");
    expect(await finishSave(2, "v2")).toBe("v1");
    expect(await finishSave(3, "v2")).toBe("v1");
    await all;
  });

  it.each([
    { save: "fails", reply: { status: 500, body: { detail: "Google is down" } } },
    { save: "is refused", reply: { status: 409, body: { detail: "This lead changed", row_version: "v9" } } },
  ])("still sends the next save with the same version when one $save", async ({ reply }) => {
    const failed = save().catch((error) => error.status);
    const second = save();

    (await nextRequest(1)).reply(reply);
    expect(await finishSave(2, "v2")).toBe("v1");

    expect(await failed).toBe(reply.status);
    await expect(second).resolves.toEqual({ ok: true, row_version: "v2" });
  });

  it("still sends the next save when the connection drops", async () => {
    vi.stubGlobal("fetch", vi.fn(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch")));
    const failed = save().catch((error) => error.message);
    const second = save();

    expect(await failed).toBe("Failed to fetch");
    expect(await finishSave(1, "v2")).toBe("v1");
    await second;
  });

  it("doesn't guess a version when the save couldn't confirm one", async () => {
    const all = Promise.all([save(), save()]);

    await finishSave(1, null);
    expect(await finishSave(2, "v2")).toBe("v1");
    await all;
  });

  it("works when saves change a lead and then change it back", async () => {
    const all = Promise.all([save(), save(), save()]);

    await finishSave(1, "v2");
    expect(await finishSave(2, "v1")).toBe("v2");
    expect(await finishSave(3, "v3")).toBe("v1");
    await all;
  });

  it("works when a local change leaves the sheet's version the same", async () => {
    const all = Promise.all([save(), save()]);

    await finishSave(1, "v1");
    expect(await finishSave(2, "v1")).toBe("v1");
    await all;
  });

  it("doesn't use a version that came after someone else's change", async () => {
    const first = save();
    await finishSave(1, "v2");
    await first;

    // Someone else changed the lead to v3, and it was edited again after a reload.
    const second = save(acme({ _row_version: "v3" }));
    expect(await finishSave(2, "v4")).toBe("v3");
    await second;

    const oldWindow = save();
    expect(await finishSave(3, null)).toBe("v1");
    await oldWindow;
  });

  describe("after someone else changes the lead back to how it was before your save", () => {
    async function saveThen(reload: () => Promise<unknown>) {
      const first = save();
      await finishSave(1, "v2");
      await first;
      await reload();
      const number = requests.length + 1;
      const second = save();
      const version = await finishSave(number, "v3");
      await second;
      return version;
    }

    it("uses the version from Sync Now, so it can be edited again", async () => {
      expect(await saveThen(() => load([acme()]))).toBe("v1");
    });

    it("keeps using your own save's version when the leads are from the server's cache", async () => {
      expect(await saveThen(() => load([acme()], false))).toBe("v2");
    });

    it("keeps using your own save's version when a load confirms it", async () => {
      expect(await saveThen(() => load([acme({ _row_version: "v2" })]))).toBe("v2");
    });
  });

  it.each(["before the save finished", "before the save started"])("ignores an older load that began %s", async (began) => {
    const startLoad = () => api.getSheetData(true, "Active Leads");
    let first: Promise<unknown>;
    let loaded: Promise<unknown>;
    if (began === "before the save started") {
      loaded = startLoad();
      first = save();
    } else {
      first = save();
      loaded = startLoad();
    }
    await nextRequest(2);
    const [loadRequest, saveRequest] = ["GET", "PUT"].map((method) => requests.find((r) => r.method === method)!);
    saveRequest.reply({ body: { ok: true, row_version: "v2" } });
    await first;
    loadRequest.reply({ body: { headers: [], rows: [acme()], total: 1, configured: true } });
    await loaded;

    const second = save();
    expect(await finishSave(3, "v3")).toBe("v2");
    await second;
  });

  it("sends every field of a lead that doesn't say what was shown", async () => {
    const bodies: string[] = [];
    const answer = fetch;
    vi.stubGlobal("fetch", (address: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return answer(address, init);
    });
    const saved = save(acme({ Status: "Hot" }));
    await finishSave(1, "v2");
    await saved;

    expect(JSON.parse(bodies[0])).toEqual({ Company: "Acme", Status: "Hot", _row_version: "v1" });
  });

  it("only sends the changes to a lead that was added locally, without a version", async () => {
    const bodies: string[] = [];
    const answer = fetch;
    vi.stubGlobal("fetch", (address: string, init: RequestInit) => {
      if (init.body) bodies.push(String(init.body));
      return answer(address, init);
    });
    const { rows } = await load([{ Company: "Newco", Phone: "111", _row_num: -1, _sheet_tab: "Active Leads" }]);
    const saved = api.updateLead(-1, { ...rows[0], Phone: "222" }, "Active Leads");
    const deleted = api.deleteLead(-1, "Active Leads");
    await finishSave(2, null);
    (await nextRequest(3)).reply({ body: { ok: true } });
    await Promise.all([saved, deleted]);

    expect(JSON.parse(bodies[0])).toEqual({ Phone: "222" });
    expect(requests[2]).toMatchObject({ path: "/api/sheets/lead/-1", params: { sheet_range: "Active Leads" } });
  });

  it("sends local database leads without a version", async () => {
    const all = Promise.all([
      api.updateLead(5, { Company: "Acme", _row_num: 5 }, "Active Leads"),
      api.updateLead(5, { Company: "Acme", _row_num: 5 }, "Active Leads"),
      api.deleteLead(5, "Active Leads"),
    ]);

    (await nextRequest(1)).reply({ body: { ok: true } });
    (await nextRequest(2)).reply({ body: { ok: true } });
    (await nextRequest(3)).reply({ body: { ok: true } });
    await all;
    expect(requests.map((r) => r.version)).toEqual([undefined, undefined, undefined]);
    expect(requests[2].params).toEqual({ sheet_range: "Active Leads" });
  });
});
