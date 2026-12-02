import { SheetData, Config, DashboardSummary, Conversation } from "./types";
import { changedFields, markAsShown } from "./shown-lead";
import { isOwnerEmail } from "./owner-email";

const BASE = "";

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    ...init,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "Unknown error");
    throw Object.assign(new Error(`API error ${res.status}: ${errText}`), { status: res.status });
  }
  return res.json();
}

export type SaveResult = { ok: boolean; row_version?: string | null; lead?: Record<string, any> | null };

// The server refuses a save or delete if the lead isn't the version the user was shown. Each of the user's own
// saves changes the version, so without this, their second quick edit would be refused as someone else's change.
// Each row only lists versions made by this page's saves, oldest first. A version someone else made is never
// added, because using it would overwrite a change the user hasn't seen.
const ownVersions = new Map<string, string[]>();
const rowKey = (tab: unknown, rowNum: unknown) => `${tab}!${rowNum}`;

let lastSave: Promise<unknown> = Promise.resolve();
let savesStarted = 0;
let savesWaiting = 0;

/** Runs a save once the ones before it have finished, even if they failed. */
function saveInTurn<T>(send: () => Promise<T>): Promise<T> {
  savesStarted++;
  savesWaiting++;
  const save = lastSave.then(send).finally(() => savesWaiting--);
  lastSave = save.catch(() => {});
  return save;
}

function currentVersion(row: string, version: string | undefined) {
  const own = ownVersions.get(row);
  return version && own?.includes(version) ? own[own.length - 1] : version;
}

function rememberSave(row: string, sent: string | undefined, saved: string | null | undefined) {
  if (!sent || !saved) return;
  const own = ownVersions.get(row) ?? [];
  ownVersions.set(row, own[own.length - 1] === sent ? [...own, saved] : [sent, saved]);
}

export const api = {
  getSheetData: async (bypassCache = false, sheetRange?: string) => {
    const startedWith = savesWaiting === 0 ? savesStarted : null;
    const params = new URLSearchParams();
    if (bypassCache) params.set("bypass_cache", "true");
    if (sheetRange) params.set("sheet_range", sheetRange);
    const query = params.toString() ? `?${params.toString()}` : "";
    const data = await apiFetch<SheetData>(`/api/sheets/data${query}`);
    // If no save was running, the sheet's version is the right one, even if it's one of the older ones.
    // For example, someone else may have undone a change.
    if (bypassCache && startedWith === savesStarted) {
      data.rows.forEach((row) => {
        const key = rowKey(row._sheet_tab, row._row_num);
        if (ownVersions.get(key)?.slice(-1)[0] !== row._row_version) ownVersions.delete(key);
      });
    }
    return { ...data, headers: data.headers.filter((name) => !isOwnerEmail(name)), rows: data.rows.map(markAsShown) };
  },
  getDashboardSummary: (bypassCache = false) => apiFetch<DashboardSummary>(`/api/dashboard/summary${bypassCache ? "?bypass_cache=true" : ""}`),
  getConfig: () => apiFetch<Config>("/api/config/"),
  updateConfig: (b: Partial<Config>) =>
    apiFetch<Config>("/api/config/", { method: "PATCH", body: JSON.stringify(b) }),
  testConnection: (url: string, range: string = "Sheet1") =>
    apiFetch<{ ok: boolean; headers: string[]; row_count: number; is_mock?: boolean }>("/api/config/test-connection", {
      method: "POST",
      body: JSON.stringify({ sheet_url: url, sheet_range: range }),
    }),
  getAuthStatus: () => apiFetch<{
    authenticated: boolean;
    id?: string;
    expired?: boolean;
    email?: string;
    name?: string;
    picture?: string;
  }>("/api/sheets/auth-status"),
  signOut: () => apiFetch<{ ok: boolean }>("/api/sheets/signout", { method: "POST" }),
  disconnectSheets: () => apiFetch<{ ok: boolean }>("/api/sheets/disconnect-sheets", { method: "POST" }),
  /** With `tabRequired`, the server refuses to add the lead if the sheet has no such tab, instead of using the main one. */
  addLead: (leadData: Record<string, any>, sheetRange?: string, tabRequired = false) => {
    const params = new URLSearchParams();
    if (sheetRange) params.set("sheet_range", sheetRange);
    if (tabRequired) params.set("tab_required", "true");
    const query = params.toString() ? `?${params.toString()}` : "";
    return apiFetch<{ ok: boolean }>(`/api/sheets/lead${query}`, { method: "POST", body: JSON.stringify(leadData) });
  },
  updateLead: (rowNum: number, leadData: Record<string, any>, sheetRange?: string) =>
    saveInTurn(async () => {
      const row = rowKey(sheetRange, rowNum);
      const version = currentVersion(row, leadData._row_version);
      // The local database replaces the whole lead, so it needs every field. Its leads have no version. Leads
      // added locally while the sheet was view-only don't either, but their row numbers are negative.
      const body =
        version || rowNum < 0 ? { ...changedFields(leadData), _row_version: version } : leadData;
      const result = await apiFetch<SaveResult>(
        `/api/sheets/lead/${rowNum}${sheetRange ? `?sheet_range=${encodeURIComponent(sheetRange)}` : ""}`,
        { method: "PUT", body: JSON.stringify(body) }
      );
      rememberSave(row, version, result.row_version);
      return result;
    }),
  deleteLead: (rowNum: number, sheetRange?: string, rowVersion?: string) =>
    saveInTurn(() => {
      const params = new URLSearchParams();
      if (sheetRange) params.set("sheet_range", sheetRange);
      const version = currentVersion(rowKey(sheetRange, rowNum), rowVersion);
      if (version) params.set("row_version", version);
      const query = params.toString() ? `?${params.toString()}` : "";
      return apiFetch<{ ok: boolean }>(`/api/sheets/lead/${rowNum}${query}`, { method: "DELETE" });
    }),
  importLeads: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return fetch(`/api/sheets/import`, {
      method: "POST",
      body: formData,
    }).then(async (res) => {
      if (!res.ok) {
        const errText = await res.text().catch(() => "Unknown error");
        throw new Error(`Import error ${res.status}: ${errText}`);
      }
      return res.json();
    });
  },
  triggerDailyLeadsDigest: (overrideRecipient?: string) =>
    apiFetch<any>(`/api/dashboard/trigger-daily-leads-digest${overrideRecipient ? `?override_recipient=${encodeURIComponent(overrideRecipient)}` : ""}`, { method: "POST" }),
  triggerProposalsFollowupAlert: (overrideRecipient?: string) =>
    apiFetch<any>(`/api/dashboard/trigger-proposals-followup-alert${overrideRecipient ? `?override_recipient=${encodeURIComponent(overrideRecipient)}` : ""}`, { method: "POST" }),
  previewDailyLeadsDigest: (overrideRecipient?: string) =>
    apiFetch<{ subject: string; html: string; recipients: string[]; is_test_mode: boolean; new_leads_count: number; hot_leads_count: number }>(`/api/dashboard/preview-daily-leads-digest${overrideRecipient ? `?override_recipient=${encodeURIComponent(overrideRecipient)}` : ""}`),
  previewProposalsFollowupAlert: (overrideRecipient?: string) =>
    apiFetch<{ subject: string; html: string; recipients: string[]; is_test_mode: boolean; proposals_today_count: number; followups_due_count: number }>(`/api/dashboard/preview-proposals-followup-alert${overrideRecipient ? `?override_recipient=${encodeURIComponent(overrideRecipient)}` : ""}`),
  getConversations: (leadId?: string, date?: string, leadKey?: string) => {
    const params = new URLSearchParams();
    if (leadId) params.set("lead_id", leadId);
    if (date) params.set("date", date);
    if (leadKey) params.set("lead_key", leadKey);
    const query = params.toString() ? `?${params.toString()}` : "";
    return apiFetch<Conversation[]>(`/api/conversations/${query}`);
  },
  addConversation: (data: { lead_id: string; date: string; conversation_type: string; message: string; lead_key?: string; author?: string }) =>
    apiFetch<Conversation>("/api/conversations/", { method: "POST", body: JSON.stringify(data) }),
  deleteConversation: (id: number) =>
    apiFetch<{ ok: boolean; id: number }>(`/api/conversations/${id}`, { method: "DELETE" }),
};

