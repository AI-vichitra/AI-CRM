import { act, render, screen, waitFor, within } from "@testing-library/react";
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

describe("automatically saving table dropdowns", () => {
  const rowFor = (company: string) => screen.getByRole("button", { name: company }).closest("tr")!;
  const stageOf = (company: string) => within(rowFor(company)).getAllByRole<HTMLSelectElement>("combobox")[0];

  it("saves the selected option and shows progress until the request finishes", async () => {
    let finish!: () => void;
    const onSaveRowChanges = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const onSavingChange = vi.fn();
    render(table({ onSaveRowChanges, onSavingChange }));

    await userEvent.selectOptions(stageOf("Acme"), "Won");

    expect(stageOf("Acme").value).toBe("Won");
    expect(onSaveRowChanges).toHaveBeenCalledWith(acme, { Stage: "Won" });
    expect(screen.getByRole("status").textContent).toBe("Saving changes...");
    expect(screen.queryByRole("button", { name: /Save Changes|Discard/ })).toBeNull();
    expect(onSavingChange).toHaveBeenLastCalledWith(true);

    await act(async () => finish());
    expect(screen.queryByRole("status")).toBeNull();
    expect(onSavingChange.mock.calls).toEqual([[true], [false]]);
  });

  it("saves a newer selection against the response from the preceding save", async () => {
    let finish!: (row: Record<string, any>) => void;
    const onSaveRowChanges = vi.fn(async () => ({})).mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );
    render(table({ onSaveRowChanges }));

    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.selectOptions(stageOf("Acme"), "Contacted");
    expect(stageOf("Acme").value).toBe("Contacted");
    expect(onSaveRowChanges).toHaveBeenCalledTimes(1);

    const saved = { ...acme, Stage: "Won", _row_version: "new" };
    await act(async () => finish(saved));
    expect(onSaveRowChanges).toHaveBeenLastCalledWith(saved, { Stage: "Contacted" });
  });

  it("restores the saved value after an error and lets the user select the option again", async () => {
    const onSaveRowChanges = vi.fn(async () => {}).mockRejectedValueOnce(new Error("Sheet is busy"));
    render(table({ onSaveRowChanges }));

    await userEvent.selectOptions(stageOf("Acme"), "Won");
    expect(await within(rowFor("Acme")).findByText("Sheet is busy")).toBeTruthy();
    expect(stageOf("Acme").value).toBe("Contacted");

    await userEvent.selectOptions(stageOf("Acme"), "Won");
    expect(onSaveRowChanges).toHaveBeenCalledTimes(2);
    expect(within(rowFor("Acme")).queryByText("Sheet is busy")).toBeNull();
  });

  it("opens the edit window with the saved row when clicked during a save", async () => {
    let finish!: (row: Record<string, any>) => void;
    const onSaveRowChanges = vi.fn(() => new Promise<Record<string, any>>(resolve => { finish = resolve; }));
    const onEdit = vi.fn();
    render(table({ onSaveRowChanges, onEdit, rows: [acme, globex] }));

    await userEvent.selectOptions(stageOf("Acme"), "Won");
    await userEvent.click(within(rowFor("Acme")).getByTitle("Edit Lead"));
    expect(onEdit).not.toHaveBeenCalled();

    const saved = { ...acme, Stage: "Won" };
    await act(async () => finish(saved));
    expect(onEdit).toHaveBeenCalledWith(saved);
  });

  it("keeps the Requirement picker open so selections can continue during a save", async () => {
    let finish!: (row: Record<string, any>) => void;
    const onSaveRowChanges = vi.fn(async () => ({})).mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );
    render(table({ onSaveRowChanges }));

    await userEvent.click(screen.getByRole("button", { name: "PR" }));
    await userEvent.click(screen.getByRole("button", { name: "Branding" }));
    await userEvent.click(screen.getByRole("button", { name: "Strategy" }));
    expect(onSaveRowChanges).toHaveBeenCalledTimes(1);

    const saved = { ...acme, Requirement: "PR, Branding" };
    await act(async () => finish(saved));
    await waitFor(() => expect(onSaveRowChanges).toHaveBeenLastCalledWith(saved, {
      Requirement: "PR, Branding, Strategy",
    }));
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
