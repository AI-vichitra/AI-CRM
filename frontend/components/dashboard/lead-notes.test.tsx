import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import ActionConversationModal from "./ActionConversationModal";
import CRMTable from "./CRMTable";

vi.mock("@/lib/api");
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const lead = (fields: Record<string, any>) => ({
  Date: "10-11-2026",
  Stage: "Contacted",
  Status: "Warm",
  _row_num: 7,
  _sheet_tab: "Active Leads",
  ...fields,
});

const modal = (row: Record<string, any>) => <ActionConversationModal isOpen onClose={() => {}} lead={row} currentUser={null} />;

const lookup = () => vi.mocked(api.getConversations).mock.calls.map(([id, date, key]) => [id, date, key]);

beforeEach(() => {
  vi.mocked(api.getConversations).mockReset().mockResolvedValue([]);
  vi.mocked(api.addConversation).mockReset();
});

describe("a lead's conversation notes in the conversation window", () => {
  it("are looked up by company name only, wherever the lead's row is", async () => {
    const { unmount } = render(modal(lead({ Company: "Acme", _row_num: 5 })));
    await waitFor(() => expect(lookup()).toEqual([["Acme", undefined, "Acme"]]));
    unmount();
    vi.mocked(api.getConversations).mockClear();

    render(modal(lead({ "Company Name": "Acme", _row_num: 9, _sheet_tab: "PR Leads" })));
    await waitFor(() => expect(lookup()).toEqual([["Acme", undefined, "Acme"]]));
  });

  it("are saved under the company name", async () => {
    vi.mocked(api.addConversation).mockResolvedValue({} as any);
    render(modal(lead({ Company: "Acme" })));

    await userEvent.type(screen.getByPlaceholderText("Type your message..."), "Called");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.addConversation).toHaveBeenCalled());
    const sent = vi.mocked(api.addConversation).mock.calls[0][0];
    expect([sent.lead_id, sent.lead_key]).toEqual(["Acme", "Acme"]);
  });

  it("are not shared by leads with no company, on the same row of different tabs", async () => {
    const { unmount } = render(modal(lead({ _row_num: 5, _sheet_tab: "Active Leads" })));
    await waitFor(() => expect(lookup()).toEqual([["Active Leads:5", undefined, "Active Leads:5"]]));
    unmount();
    vi.mocked(api.getConversations).mockClear();

    render(modal(lead({ _row_num: 5, _sheet_tab: "PR Leads" })));
    await waitFor(() => expect(lookup()).toEqual([["PR Leads:5", undefined, "PR Leads:5"]]));
  });

  it("are filed under an empty tab name, never undefined, for a lead with no company or tab", async () => {
    render(modal({ Stage: "Lead", _row_num: 5 }));
    await waitFor(() => expect(lookup()).toEqual([[":5", undefined, ":5"]]));
  });

  it("are not shared by companies on the same row of different tabs", async () => {
    const { unmount } = render(modal(lead({ Company: "Acme", _row_num: 5 })));
    await waitFor(() => expect(lookup()).toEqual([["Acme", undefined, "Acme"]]));
    unmount();
    vi.mocked(api.getConversations).mockClear();

    render(modal(lead({ Company: "Herald", _row_num: 5, _sheet_tab: "PR Leads" })));
    await waitFor(() => expect(lookup()).toEqual([["Herald", undefined, "Herald"]]));
  });
});

describe("a lead's conversation notes in its details", () => {
  it("are looked up by company name only, wherever the lead's row is", async () => {
    const headers = ["Company", "Stage"];
    const table = (rows: Record<string, any>[]) => (
      <CRMTable
        headers={headers}
        rows={rows}
        visibleColumns={[]}
        columnOrder={[]}
        onSaveConfig={async () => {}}
        currentTab="active_leads"
      />
    );
    render(table([lead({ Company: "Acme", _row_num: 5 })]));
    await userEvent.click(screen.getByRole("button", { name: "Acme" }));
    await waitFor(() => expect(lookup()).toEqual([["Acme", undefined, "Acme"]]));
  });
});
