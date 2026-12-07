import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CRMTable from "./CRMTable";

vi.mock("@/lib/api");
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

type Props = ComponentProps<typeof CRMTable>;

const HEADERS = ["Date", "Company", "Requirement", "Source", "Stage", "Status", "Cog POC"];

const acme = {
  Date: "10-11-2026",
  Company: "Acme",
  Requirement: "PR",
  Source: "LinkedIn",
  Stage: "Contacted",
  Status: "Warm",
  "Cog POC": "Asha",
  _row_num: 7,
  _sheet_tab: "Active Leads",
  _is_hidden: false,
};
const globex = { ...acme, Company: "Globex", _row_num: 8 };

function table(props: Partial<Props> = {}) {
  return (
    <CRMTable
      headers={HEADERS}
      rows={[acme]}
      visibleColumns={[]}
      columnOrder={[]}
      onSaveConfig={async () => {}}
      currentTab="active_leads"
      {...props}
    />
  );
}

beforeEach(() => {
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

describe("column settings", () => {
  it.each(["active_leads", "internal_leads", "pr_leads"])("are hidden on %s, where the columns are fixed", (currentTab) => {
    render(table({ currentTab }));

    expect(screen.queryByTitle("Configure Columns")).toBeNull();
  });

  it("are shown where they change the table", () => {
    render(table({ currentTab: "other", visibleColumns: ["Company"], columnOrder: HEADERS }));

    expect(screen.getByTitle("Configure Columns")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Company Name"]);
  });
});

describe("changing a lead's dropdowns in the table", () => {
  const rowFor = (company: string) => screen.getByRole("button", { name: company }).closest("tr")!;
  const stageOf = (company: string) => within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[0];
  const statusOf = (company: string) => within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[1];
  const saveButton = (count: number) => screen.getByRole("button", { name: `Save Changes (${count})` });
  const noSaveButton = () => expect(screen.queryByRole("button", { name: /^Save Changes/ })).toBeNull();

  it("is only shown, and marked as unsaved, until Save Changes is clicked", async () => {
    const onSaveRowChanges = vi.fn(async () => {});
    render(table({ onSaveRowChanges }));
    noSaveButton();

    await userEvent.selectOptions(stageOf("Acme"), "Won");

    expect(stageOf("Acme").value).toBe("Won");
    expect(screen.getByTitle("Unsaved change")).toBeTruthy();
    expect(saveButton(1)).toBeTruthy();
    expect(onSaveRowChanges).not.toHaveBeenCalled();
  });

  it("saves every changed field of a lead in one call, then stops showing it as unsaved", async () => {
    const onSaveRowChanges = vi.fn(async () => {});
    render(table({ onSaveRowChanges }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.selectOptions(statusOf("Acme"), "Hot");

    await userEvent.click(saveButton(1));

    expect(onSaveRowChanges).toHaveBeenCalledTimes(1);
    expect(onSaveRowChanges).toHaveBeenCalledWith(expect.objectContaining({ Company: "Acme" }), { Stage: "Won", Status: "Hot" });
    noSaveButton();
    expect(screen.queryByTitle("Unsaved change")).toBeNull();
    expect(toast.success).toHaveBeenCalledWith("Saved 1 lead");
  });

  it("keeps a lead that didn't save as unsaved, with its error, and saves it when clicked again", async () => {
    let acmeFails = true;
    const onSaveRowChanges = vi.fn(async (row: Record<string, any>) => {
      if (row.Company === "Acme" && acmeFails) throw new Error("Sheet is busy");
    });
    render(table({ onSaveRowChanges, rows: [acme, globex] }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.selectOptions(stageOf("Globex"), "Lost");

    await userEvent.click(saveButton(2));

    expect(onSaveRowChanges).toHaveBeenCalledTimes(2);
    expect(stageOf("Acme").value).toBe("Won");
    expect(within(rowFor("Acme")).getByText("Sheet is busy")).toBeTruthy();
    expect(within(rowFor("Globex")).queryByTitle("Unsaved change")).toBeNull();
    expect(saveButton(1)).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Saved 1, but 1 lead failed - still pending");

    acmeFails = false;
    await userEvent.click(saveButton(1));

    expect(onSaveRowChanges).toHaveBeenLastCalledWith(expect.objectContaining({ Company: "Acme" }), { Stage: "Won" });
    noSaveButton();
    expect(screen.queryByText("Sheet is busy")).toBeNull();
  });

  it("keeps a change made while Save Changes was running", async () => {
    let finish = () => {};
    const onSaveRowChanges = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(table({ onSaveRowChanges }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.click(saveButton(1));

    await userEvent.selectOptions(stageOf("Acme"), "Lost");
    await act(async () => finish());

    expect(stageOf("Acme").value).toBe("Lost");
    expect(saveButton(1)).toBeTruthy();
  });

  it("keeps the old value as a change when it's chosen again while the new one is saving", async () => {
    let finish = () => {};
    const onSaveRowChanges = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(table({ onSaveRowChanges }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.click(saveButton(1));

    await userEvent.selectOptions(stageOf("Acme"), "Contacted");
    await act(async () => finish());

    expect(stageOf("Acme").value).toBe("Contacted");
    await userEvent.click(saveButton(1));
    expect(onSaveRowChanges).toHaveBeenLastCalledWith(expect.objectContaining({ Company: "Acme" }), { Stage: "Contacted" });
  });

  it("doesn't replace the dropdown when it becomes unsaved, so an open multi-select stays open", async () => {
    render(table());
    const stage = stageOf("Acme");
    await userEvent.selectOptions(stage, "Won");
    expect(stage.isConnected).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "PR" }));
    await userEvent.click(screen.getByRole("button", { name: "Branding" }));

    expect(screen.getByRole("button", { name: "Strategy" })).toBeTruthy();
  });

  it("keeps an unsaved change when the rows are reloaded", async () => {
    const { rerender } = render(table());
    await userEvent.selectOptions(stageOf("Acme"), "Won");

    rerender(table({ rows: [{ ...acme, Stage: "Lost" }] }));

    expect(stageOf("Acme").value).toBe("Won");
  });

  it("shows the change on that lead only, not on the same row number of another tab", async () => {
    const { rerender } = render(table());
    await userEvent.selectOptions(stageOf("Acme"), "Won");

    rerender(table({ currentTab: "pr_leads", rows: [{ ...acme, Company: "Herald", _sheet_tab: "PR Leads" }] }));

    expect(stageOf("Herald").value).toBe("Contacted");
  });

  it("isn't a change once it's put back to the saved value", async () => {
    render(table());
    await userEvent.selectOptions(stageOf("Acme"), "Won");

    await userEvent.selectOptions(stageOf("Acme"), "Contacted");

    noSaveButton();
  });

  it("is undone by Discard, after confirming as many leads as Save Changes counts", async () => {
    render(table({ rows: [acme, globex] }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.selectOptions(statusOf("Acme"), "Hot");
    await userEvent.selectOptions(stageOf("Globex"), "Lost");
    expect(saveButton(2)).toBeTruthy();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await userEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(confirm).toHaveBeenCalledWith("Discard changes to 2 leads (3 fields)?");
    expect(stageOf("Acme").value).toBe("Contacted");
    noSaveButton();
  });

  it("asks about one lead without field detail when one field changed", async () => {
    render(table());
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    await userEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(confirm).toHaveBeenCalledWith("Discard changes to 1 lead?");
  });

  it("is kept when Discard isn't confirmed", async () => {
    render(table());
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    vi.spyOn(window, "confirm").mockReturnValue(false);

    await userEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(stageOf("Acme").value).toBe("Won");
    expect(saveButton(1)).toBeTruthy();
  });

  it("is undone when the page asks, after the user confirmed an action that discards it", async () => {
    const { rerender } = render(table({ discardToken: 0 }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");

    rerender(table({ discardToken: 1 }));

    expect(stageOf("Acme").value).toBe("Contacted");
    noSaveButton();
  });

  describe("on a lead whose edit window is opened", () => {
    const editLead = (company: string) => userEvent.click(within(rowFor(company)).getByTitle("Edit Lead"));
    const dialog = () => screen.queryByRole("dialog");

    it("opens straight away when that lead has no pending changes, even if another has", async () => {
      const onEdit = vi.fn();
      render(table({ onEdit, rows: [acme, globex] }));
      await userEvent.selectOptions(stageOf("Acme"), "Won");

      await editLead("Globex");

      expect(dialog()).toBeNull();
      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ Company: "Globex" }));
    });

    it("doesn't open until the pending changes are saved or discarded, and Cancel keeps them", async () => {
      const onEdit = vi.fn();
      render(table({ onEdit }));
      await userEvent.selectOptions(stageOf("Acme"), "Won");

      await editLead("Acme");
      expect(screen.getByRole("dialog", { name: "Acme has 1 pending change" })).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(dialog()).toBeNull();
      expect(onEdit).not.toHaveBeenCalled();
      expect(stageOf("Acme").value).toBe("Won");
    });

    it("opens with the saved lead after Save and open", async () => {
      const onEdit = vi.fn();
      const onSaveRowChanges = vi.fn(async (row: Record<string, any>, fields: Record<string, string>) => ({ ...row, ...fields }));
      render(table({ onEdit, onSaveRowChanges }));
      await userEvent.selectOptions(stageOf("Acme"), "Won");
      await editLead("Acme");

      await userEvent.click(screen.getByRole("button", { name: "Save and open" }));

      expect(onSaveRowChanges).toHaveBeenCalledWith(expect.objectContaining({ Company: "Acme" }), { Stage: "Won" });
      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ Company: "Acme", Stage: "Won" }));
      expect(dialog()).toBeNull();
      noSaveButton();
    });

    it("opens with what's saved after Discard and open, and only that lead's changes go", async () => {
      const onEdit = vi.fn();
      render(table({ onEdit, rows: [acme, globex] }));
      await userEvent.selectOptions(stageOf("Acme"), "Won");
      await userEvent.selectOptions(stageOf("Globex"), "Lost");
      await editLead("Acme");

      await userEvent.click(screen.getByRole("button", { name: "Discard and open" }));

      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ Company: "Acme", Stage: "Contacted" }));
      expect(stageOf("Acme").value).toBe("Contacted");
      expect(stageOf("Globex").value).toBe("Lost");
      expect(saveButton(1)).toBeTruthy();
    });

    it("stays closed, with the error, when Save and open fails", async () => {
      const onEdit = vi.fn();
      const onSaveRowChanges = vi.fn(async () => {
        throw new Error("Sheet is busy");
      });
      render(table({ onEdit, onSaveRowChanges }));
      await userEvent.selectOptions(stageOf("Acme"), "Won");
      await editLead("Acme");

      await userEvent.click(screen.getByRole("button", { name: "Save and open" }));

      expect(within(screen.getByRole("dialog")).getByText("Sheet is busy")).toBeTruthy();
      expect(onEdit).not.toHaveBeenCalled();
      expect(stageOf("Acme").value).toBe("Won");
    });
  });

  it("tells the page how many leads have unsaved changes", async () => {
    const onDirtyCountChange = vi.fn();
    const { unmount } = render(table({ onDirtyCountChange, rows: [acme, globex] }));
    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.selectOptions(statusOf("Acme"), "Hot");
    await userEvent.selectOptions(stageOf("Globex"), "Lost");
    expect(onDirtyCountChange).toHaveBeenLastCalledWith(2);

    unmount();

    expect(onDirtyCountChange).toHaveBeenLastCalledWith(0);
  });
});

describe("the Requirement multi-select on each tab", () => {
  const herald = { ...acme, Company: "Herald", Requirement: "PR, Media plan", _sheet_tab: "PR Leads" };
  const openRequirement = (label: string) => userEvent.click(screen.getByRole("button", { name: label }));
  const addNew = async (value: string) => {
    await userEvent.click(screen.getByRole("button", { name: "Add New" }));
    await userEvent.type(screen.getByPlaceholderText("New requirement..."), `${value}{Enter}`);
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
  };

  it("on PR Leads, is the multi-select with the PR preset list when no custom PR list is configured, keeping a stored value that isn't in it", async () => {
    render(table({ currentTab: "pr_leads", rows: [herald], requirementOptions: ["Podcasts"] }));

    await openRequirement("PR, Media plan");

    for (const opt of ["PR", "Video Production", "ATL", "BTL", "Recruitment and Training", "Media plan"]) {
      expect(screen.getByRole("button", { name: opt })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Branding" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Podcasts" })).toBeNull();
  });

  // A present pr_requirement_options is authoritative, even when empty - that's what makes deleting
  // every PR preset from the Settings picker actually take effect, instead of the preset reappearing.
  it("on PR Leads, a configured PR list replaces the presets rather than adding to them", async () => {
    render(table({ currentTab: "pr_leads", rows: [herald], prRequirementOptions: ["Events"] }));

    await openRequirement("PR, Media plan");

    expect(screen.getByRole("button", { name: "Events" })).toBeTruthy();
    // "PR" and "Media plan" are this lead's already-stored values, kept visible even though neither
    // is in the configured list - that's the existing "don't lose a stored value" rule, unrelated here.
    expect(screen.getByRole("button", { name: "PR" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Media plan" })).toBeTruthy();
    for (const preset of ["Video Production", "ATL", "BTL", "Recruitment and Training"]) {
      expect(screen.queryByRole("button", { name: preset })).toBeNull();
    }
  });

  it("on PR Leads, shows a blank Requirement as blank, like the other tabs", () => {
    render(table({ currentTab: "pr_leads", rows: [{ ...herald, Requirement: "" }] }));

    expect(screen.getByRole("button", { name: "-- Select --" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PR" })).toBeNull();
  });

  it("on PR Leads, writes the selection comma-joined", async () => {
    const onSaveRowChanges = vi.fn(async () => {});
    render(table({ currentTab: "pr_leads", rows: [herald], onSaveRowChanges }));
    await openRequirement("PR, Media plan");

    await userEvent.click(screen.getByRole("button", { name: "ATL" }));
    await userEvent.click(document.querySelector<HTMLElement>(".fixed.inset-0")!);
    await userEvent.click(screen.getByRole("button", { name: "Save Changes (1)" }));

    expect(onSaveRowChanges).toHaveBeenCalledWith(expect.objectContaining({ Company: "Herald" }), {
      Requirement: "PR, Media plan, ATL",
    });
  });

  it("on Active Leads, keeps the existing list without the PR-only options", async () => {
    render(table({ prRequirementOptions: ["Events"] }));

    await openRequirement("PR");

    expect(screen.getByRole("button", { name: "Branding" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Video Production" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Events" })).toBeNull();
  });

  it("Add New on PR Leads saves to the PR list only", async () => {
    const onAddRequirementOption = vi.fn(async () => {});
    const onAddPrRequirementOption = vi.fn(async () => {});
    render(table({ currentTab: "pr_leads", rows: [herald], onAddRequirementOption, onAddPrRequirementOption }));
    await openRequirement("PR, Media plan");

    await addNew("Events");

    expect(onAddPrRequirementOption).toHaveBeenCalledWith("Events");
    expect(onAddRequirementOption).not.toHaveBeenCalled();
  });

  it("Add New on Active Leads saves to the existing list only", async () => {
    const onAddRequirementOption = vi.fn(async () => {});
    const onAddPrRequirementOption = vi.fn(async () => {});
    render(table({ onAddRequirementOption, onAddPrRequirementOption }));
    await openRequirement("PR");

    await addNew("Podcasts");

    expect(onAddRequirementOption).toHaveBeenCalledWith("Podcasts");
    expect(onAddPrRequirementOption).not.toHaveBeenCalled();
  });

  it("Add New on PR Leads selects a preset instead of adding a duplicate", async () => {
    const onAddPrRequirementOption = vi.fn(async () => {});
    render(table({ currentTab: "pr_leads", rows: [herald], onAddPrRequirementOption }));
    await openRequirement("PR, Media plan");

    await userEvent.click(screen.getByRole("button", { name: "Add New" }));
    await userEvent.type(screen.getByPlaceholderText("New requirement..."), "video production{Enter}");

    expect(onAddPrRequirementOption).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "PR, Media plan, Video Production" })).toBeTruthy();
  });
});

describe("the Cog POC multi-select's option list (same resolution rule as Requirement)", () => {
  const openCogPoc = (label: string) => userEvent.click(screen.getByRole("button", { name: label }));
  // The trigger button's own label equals the lead's stored value here ("Asha"), which would also
  // match the panel's chip for it - scope to the open panel so the two can't be confused.
  const panel = () => within(document.querySelector<HTMLElement>(".fixed.w-56")!);

  it("falls back to the presets when cogPocOptions is absent, keeping a stored value that isn't in them", async () => {
    render(table());

    await openCogPoc("Asha");

    for (const opt of ["Prachi", "Anoop", "Kanika", "Daksh", "Shaurya", "Deepakshi", "Asha"]) {
      expect(panel().getByRole("button", { name: opt })).toBeTruthy();
    }
  });

  it("a configured, even empty, cogPocOptions is authoritative and replaces the presets", async () => {
    render(table({ cogPocOptions: [] }));

    await openCogPoc("Asha");

    for (const preset of ["Prachi", "Anoop", "Kanika", "Daksh", "Shaurya", "Deepakshi"]) {
      expect(panel().queryByRole("button", { name: preset })).toBeNull();
    }
    expect(panel().getByRole("button", { name: "Asha" })).toBeTruthy(); // the lead's own stored value
  });
});
