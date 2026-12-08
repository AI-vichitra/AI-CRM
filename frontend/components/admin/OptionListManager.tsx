"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Tag, Users, Briefcase, Megaphone, Layers, Trash2, Pencil, Plus, Loader2, ListChecks } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Config } from "@/lib/types";
import {
  REQUIREMENT_OPTIONS,
  PR_REQUIREMENT_OPTIONS,
  CATEGORY_BASE_OPTIONS,
  COG_POC_OPTIONS,
  GOVT_TENDER_STAGE_OPTIONS,
} from "@/lib/lead-options";

type ListKey =
  | "requirement_options"
  | "pr_requirement_options"
  | "category_options"
  | "cog_poc_options"
  | "govt_tender_stage_options";

interface ListSpec {
  key: ListKey;
  title: string;
  description: string;
  presets: string[];
  // The tabs this list's column is scanned on for usage counts and bulk rename. Requirement is
  // tab-scoped (PR Leads has its own separate list, so it's excluded from the main one and vice
  // versa); Category and Cog POC aren't tab-scoped, so every tab that shows the column is scanned.
  tabs: string[];
  column: string;
  splitPattern?: RegExp; // present => the cell holds multiple values; absent => exact single-value match
  joinSeparator?: string;
  icon: React.ComponentType<{ className?: string }>;
}

const LIST_SPECS: ListSpec[] = [
  {
    key: "requirement_options",
    title: "Requirement — Active & Internal Leads",
    description: "Scanned on Active Leads and Internal Leads. PR Leads has its own separate list below.",
    presets: REQUIREMENT_OPTIONS,
    tabs: ["Active Leads", "Internal Leads"],
    column: "Requirement",
    splitPattern: /\s*,\s*/,
    joinSeparator: ", ",
    icon: Tag,
  },
  {
    key: "pr_requirement_options",
    title: "Requirement — PR Leads",
    description: "Scanned on the PR Leads tab only.",
    presets: PR_REQUIREMENT_OPTIONS,
    tabs: ["PR Leads"],
    column: "Requirement",
    splitPattern: /\s*,\s*/,
    joinSeparator: ", ",
    icon: Megaphone,
  },
  {
    key: "category_options",
    title: "Category (Type of Project)",
    description: "Scanned on Active, Internal and PR Leads — Category isn't tab-scoped like Requirement.",
    presets: CATEGORY_BASE_OPTIONS,
    tabs: ["Active Leads", "Internal Leads", "PR Leads"],
    column: "Type of Project",
    icon: Briefcase,
  },
  {
    key: "cog_poc_options",
    title: "Cog POC",
    description: "Scanned on Active, Internal and PR Leads.",
    presets: COG_POC_OPTIONS,
    tabs: ["Active Leads", "Internal Leads", "PR Leads"],
    column: "Cog POC",
    splitPattern: /\s*\+\s*|\s*,\s*/,
    joinSeparator: " + ",
    icon: Users,
  },
  {
    key: "govt_tender_stage_options",
    title: "Stage — Government/Tender",
    description: "Scanned on the Govt Tender tab only. No other tab's Stage field is affected.",
    presets: GOVT_TENDER_STAGE_OPTIONS,
    tabs: ["Govt Tender"],
    column: "Stage",
    icon: Layers,
  },
];

const ALL_TABS = Array.from(new Set(LIST_SPECS.flatMap((s) => s.tabs)));

type Row = Record<string, any>;

function tokensOf(spec: ListSpec, cellValue: unknown): string[] {
  const text = String(cellValue ?? "").trim();
  if (!text) return [];
  if (!spec.splitPattern) return [text];
  return text.split(spec.splitPattern).map((s) => s.trim()).filter(Boolean);
}

function cellMatches(spec: ListSpec, row: Row, option: string): boolean {
  return tokensOf(spec, row[spec.column]).some((t) => t.toLowerCase() === option.toLowerCase());
}

function renamedCell(spec: ListSpec, row: Row, oldName: string, newName: string): string {
  if (!spec.splitPattern) return newName;
  const tokens = tokensOf(spec, row[spec.column]);
  const renamed = tokens.map((t) => (t.toLowerCase() === oldName.toLowerCase() ? newName : t));
  return renamed.join(spec.joinSeparator ?? ", ");
}

function leadLabel(row: Row): string {
  return row.Company || row["Company/Brand Name"] || row["Tender Name"] || `row ${row._row_num}`;
}

type RenameState = { specKey: ListKey; oldName: string; newName: string; previewing: boolean } | null;
type Failures = { specKey: ListKey; oldName: string; newName: string; failed: string[]; succeeded: number } | null;

export default function OptionListManager() {
  const [config, setConfig] = useState<Config | null>(null);
  const [rowsByTab, setRowsByTab] = useState<Record<string, Row[]>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null); // `${specKey}:${option}` while an action is in flight
  const [addInputs, setAddInputs] = useState<Record<ListKey, string>>({
    requirement_options: "",
    pr_requirement_options: "",
    category_options: "",
    cog_poc_options: "",
    govt_tender_stage_options: "",
  });
  const [rename, setRename] = useState<RenameState>(null);
  const [lastFailures, setLastFailures] = useState<Failures>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [cfg, ...sheets] = await Promise.all([
        api.getConfig(),
        ...ALL_TABS.map((tab) => api.getSheetData(true, tab).catch(() => null)),
      ]);
      setConfig(cfg);
      const next: Record<string, Row[]> = {};
      ALL_TABS.forEach((tab, i) => {
        next[tab] = sheets[i]?.rows ?? [];
      });
      setRowsByTab(next);
    } catch (err: any) {
      toast.error("Couldn't load option lists: " + (err?.message || "unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const effectiveList = (spec: ListSpec): string[] => {
    const stored = config?.[spec.key];
    return stored == null ? spec.presets : stored;
  };

  const usageRows = (spec: ListSpec, option: string): Row[] =>
    spec.tabs.flatMap((tab) => (rowsByTab[tab] || []).filter((row) => cellMatches(spec, row, option)));

  const save = async (patch: Partial<Config>) => {
    const previous = config;
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
    try {
      const updated = await api.updateConfig(patch);
      setConfig(updated);
    } catch (err: any) {
      setConfig(previous);
      toast.error("Couldn't save: " + (err?.message || "unknown error"));
      throw err;
    }
  };

  const handleAdd = async (spec: ListSpec) => {
    const raw = addInputs[spec.key].trim();
    if (!raw) return;
    const current = effectiveList(spec);
    const dupe = current.find((o) => o.toLowerCase() === raw.toLowerCase());
    if (dupe) {
      toast.error(`"${dupe}" is already in the list`);
      return;
    }
    setBusyKey(`${spec.key}:__add`);
    try {
      await save({ [spec.key]: [...current, raw] } as Partial<Config>);
      setAddInputs((prev) => ({ ...prev, [spec.key]: "" }));
      toast.success(`Added "${raw}"`);
    } catch {
      // save() already toasted the error
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (spec: ListSpec, option: string) => {
    const current = effectiveList(spec);
    const count = usageRows(spec, option).length;
    const confirmed = window.confirm(
      `Remove "${option}" from the ${spec.title} picker?\n\n` +
        "This removes it from the picker ONLY. It does not change any existing lead - " +
        (count > 0
          ? `${count} lead(s) currently hold this value and will keep showing "${option}" as a custom (non-picker) value.`
          : "no existing leads currently hold this value.")
    );
    if (!confirmed) return;
    setBusyKey(`${spec.key}:${option}`);
    try {
      await save({ [spec.key]: current.filter((o) => o.toLowerCase() !== option.toLowerCase()) } as Partial<Config>);
      toast.success(`Removed "${option}" from the picker`);
    } catch {
      // save() already toasted
    } finally {
      setBusyKey(null);
    }
  };

  const startRename = (spec: ListSpec, oldName: string) =>
    setRename({ specKey: spec.key, oldName, newName: oldName, previewing: false });

  const validateRename = (spec: ListSpec, oldName: string, newName: string): string | null => {
    if (!newName.trim()) return "Enter a new name first";
    const current = effectiveList(spec);
    const dupe = current.find(
      (o) => o.toLowerCase() === newName.trim().toLowerCase() && o.toLowerCase() !== oldName.toLowerCase()
    );
    if (dupe) return `"${dupe}" is already in the list`;
    return null;
  };

  const renamePickerOnly = async (spec: ListSpec) => {
    if (!rename) return;
    const newName = rename.newName.trim();
    const error = validateRename(spec, rename.oldName, newName);
    if (error) {
      toast.error(error);
      return;
    }
    setBusyKey(`${spec.key}:${rename.oldName}`);
    try {
      const current = effectiveList(spec);
      const updated = current.map((o) => (o.toLowerCase() === rename.oldName.toLowerCase() ? newName : o));
      await save({ [spec.key]: updated } as Partial<Config>);
      toast.success(`Renamed "${rename.oldName}" to "${newName}" in the picker. Existing leads keep "${rename.oldName}".`);
      setRename(null);
    } catch {
      // already toasted
    } finally {
      setBusyKey(null);
    }
  };

  const renameAndMigrate = async (spec: ListSpec) => {
    if (!rename) return;
    const newName = rename.newName.trim();
    const error = validateRename(spec, rename.oldName, newName);
    if (error) {
      toast.error(error);
      return;
    }
    const affected = usageRows(spec, rename.oldName);
    if (!rename.previewing) {
      setRename({ ...rename, newName, previewing: true });
      return;
    }

    setBusyKey(`${spec.key}:${rename.oldName}`);
    setLastFailures(null);
    const failed: string[] = [];
    let succeeded = 0;
    for (const row of affected) {
      try {
        await api.updateLead(
          row._row_num,
          { [spec.column]: renamedCell(spec, row, rename.oldName, newName), _row_version: row._row_version },
          row._sheet_tab
        );
        succeeded++;
      } catch {
        failed.push(`${leadLabel(row)} (${row._sheet_tab})`);
      }
    }

    try {
      const current = effectiveList(spec);
      const updated = current.map((o) => (o.toLowerCase() === rename.oldName.toLowerCase() ? newName : o));
      await save({ [spec.key]: updated } as Partial<Config>);
    } catch {
      // already toasted; the picker keeps the old name, leads already written keep the new value
    }

    setLastFailures(
      failed.length > 0 ? { specKey: spec.key, oldName: rename.oldName, newName, failed, succeeded } : null
    );
    if (failed.length === 0) {
      toast.success(`Renamed "${rename.oldName}" to "${newName}" and updated ${succeeded} lead(s)`);
    } else {
      toast.error(`Updated ${succeeded} lead(s), but ${failed.length} failed and were left unchanged`);
    }
    setBusyKey(null);
    setRename(null);
    loadAll();
  };

  const renamePreviewTabs = (spec: ListSpec) => {
    if (!rename) return { count: 0, tabs: 0 };
    const affected = usageRows(spec, rename.oldName);
    return { count: affected.length, tabs: new Set(affected.map((r) => r._sheet_tab)).size };
  };

  return (
    <div className="bg-white dark:bg-[#0C0C12]/20 rounded-xl p-6 border border-gray-200 dark:border-[rgba(255,255,255,0.06)] shadow-xl space-y-6">
      <div className="flex items-center justify-between gap-3 border-b border-gray-100 dark:border-white/5 pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-sky-500/10 rounded-xl border border-sky-500/20 text-sky-400">
            <ListChecks className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white tracking-wide">Option Lists</h3>
            <p className="text-xs text-gray-500 dark:text-[#888899] mt-0.5">
              Manage the dropdown choices for Requirement, Category and Cog POC across the leads tables,
              and Stage on the Government/Tender tab
            </p>
          </div>
        </div>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
      </div>

      {LIST_SPECS.map((spec) => {
        const Icon = spec.icon;
        const options = effectiveList(spec);
        const isRenamingThisList = rename?.specKey === spec.key;
        const failuresHere = lastFailures?.specKey === spec.key ? lastFailures : null;

        return (
          <div
            key={spec.key}
            className="bg-white/60 dark:bg-black/20 p-4 rounded-lg border border-gray-200 dark:border-white/10 space-y-3"
          >
            <div className="flex items-center gap-2">
              <Icon className="w-4 h-4 text-gray-500 dark:text-gray-400" />
              <span className="text-sm font-bold text-gray-900 dark:text-white">{spec.title}</span>
              <span className="text-[10px] font-mono opacity-60">{options.length} option(s)</span>
            </div>
            <p className="text-xs text-gray-500 dark:text-[#888899]">{spec.description}</p>

            {failuresHere && (
              <div className="text-xs bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 rounded-md p-2.5">
                Renaming "{failuresHere.oldName}" to "{failuresHere.newName}" updated {failuresHere.succeeded}{" "}
                lead(s), but these failed and were left unchanged (still "{failuresHere.oldName}"):
                <ul className="list-disc ml-4 mt-1">
                  {failuresHere.failed.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-1.5">
              {options.map((option) => {
                const isPreset = spec.presets.some((p) => p.toLowerCase() === option.toLowerCase());
                const count = usageRows(spec, option).length;
                const busy = busyKey === `${spec.key}:${option}`;
                const isRenamingThis = isRenamingThisList && rename?.oldName === option;

                return (
                  <div
                    key={option}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10"
                  >
                    {isRenamingThis && rename ? (
                      <div className="flex-1 flex flex-col gap-2">
                        <input
                          type="text"
                          value={rename.newName}
                          onChange={(e) => setRename({ ...rename, newName: e.target.value, previewing: false })}
                          className="px-2 py-1 text-xs bg-white dark:bg-black/40 border border-sky-500/40 rounded-md text-gray-900 dark:text-white outline-none"
                          autoFocus
                        />
                        {rename.previewing && (
                          <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md p-2">
                            This updates {renamePreviewTabs(spec).count} lead(s) across {renamePreviewTabs(spec).tabs}{" "}
                            tab(s). Confirm to rewrite them to "{rename.newName.trim()}" now.
                          </div>
                        )}
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => renamePickerOnly(spec)}
                            disabled={busy}
                            className="px-2.5 py-1 text-xs font-semibold rounded-md bg-gray-200 dark:bg-white/10 text-gray-800 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-white/20 transition-all cursor-pointer disabled:opacity-50"
                          >
                            Picker only
                          </button>
                          <button
                            type="button"
                            onClick={() => renameAndMigrate(spec)}
                            disabled={busy}
                            className="px-2.5 py-1 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 transition-all cursor-pointer disabled:opacity-50"
                          >
                            {busy ? "Working..." : rename.previewing ? "Confirm rename & update leads" : "Rename & update leads"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRename(null)}
                            disabled={busy}
                            className="px-2.5 py-1 text-xs font-semibold rounded-md text-gray-500 hover:text-gray-900 dark:hover:text-white transition-all cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <span className="flex-1 text-xs font-medium text-gray-800 dark:text-gray-200">{option}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                            isPreset
                              ? "bg-gray-200 dark:bg-white/10 text-gray-600 dark:text-gray-300"
                              : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                          }`}
                        >
                          {isPreset ? "Preset" : "Custom"}
                        </span>
                        <span className="text-[10px] font-mono text-gray-500 dark:text-gray-400 whitespace-nowrap">
                          used in {count} lead{count === 1 ? "" : "s"}
                        </span>
                        <button
                          type="button"
                          onClick={() => startRename(spec, option)}
                          disabled={busy || loading}
                          title={`Rename "${option}"`}
                          className="text-gray-400 hover:text-sky-500 transition-colors cursor-pointer disabled:opacity-40"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(spec, option)}
                          disabled={busy || loading}
                          title={`Remove "${option}" from the picker`}
                          className="text-gray-400 hover:text-red-500 transition-colors cursor-pointer disabled:opacity-40"
                        >
                          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
              {options.length === 0 && (
                <p className="text-xs text-gray-400 italic px-1">No options - every value on this column will show as custom.</p>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAdd(spec);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={addInputs[spec.key]}
                onChange={(e) => setAddInputs((prev) => ({ ...prev, [spec.key]: e.target.value }))}
                placeholder={`Add a new ${spec.column.toLowerCase()} option...`}
                className="flex-1 px-2.5 py-1 text-xs bg-white dark:bg-black/40 border border-gray-300 dark:border-white/10 rounded-md text-gray-900 dark:text-white outline-none"
              />
              <button
                type="submit"
                disabled={busyKey === `${spec.key}:__add`}
                className="px-3 py-1 bg-sky-600 hover:bg-sky-500 text-white font-semibold text-xs rounded-md transition-all cursor-pointer flex items-center gap-1 disabled:opacity-50"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </form>
          </div>
        );
      })}
    </div>
  );
}
