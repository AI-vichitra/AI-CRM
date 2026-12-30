"use client";

import React, { useState, useEffect, useRef, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import DashboardShell from "../../components/dashboard/DashboardShell";
import MetricCard from "../../components/dashboard/MetricCard";
import CRMTable from "../../components/dashboard/CRMTable";
import GraphWidget from "../../components/dashboard/GraphWidget";
import GraphBuilder from "../../components/dashboard/GraphBuilder";
import EmptyState from "../../components/dashboard/EmptyState";
import LeadFormModal from "../../components/dashboard/LeadFormModal";
import ActionConversationModal from "../../components/dashboard/ActionConversationModal";
import RevenueAnalysisWidget from "../../components/dashboard/RevenueAnalysisWidget";
import LeadsTrendWidget from "../../components/dashboard/LeadsTrendWidget";
import LeadsByChannelWidget from "../../components/dashboard/LeadsByChannelWidget";
import DateRangeFilter, { DateFilterValue } from "../../components/dashboard/DateRangeFilter";
import DataPlatformView from "../../components/dashboard/DataPlatformView";
import ProposalTrackerView from "../../components/dashboard/ProposalTrackerView";
import FollowUpDashboardView from "../../components/dashboard/FollowUpDashboardView";
import TenderDashboardView from "../../components/dashboard/TenderDashboardView";
import { api } from "../../lib/api";
import { parseDate } from "../../lib/parse-date";
import { changeShown, leadAfterSave, withChanges } from "../../lib/shown-lead";
import { SheetData, DashboardSummary, GraphConfig } from "../../lib/types";
import {
  REQUIREMENT_OPTIONS,
  PR_REQUIREMENT_OPTIONS,
  CATEGORY_BASE_OPTIONS,
  COG_POC_OPTIONS,
  GOVT_TENDER_STAGE_OPTIONS,
} from "../../lib/lead-options";
import { toast } from "sonner";
import { RefreshCw, Search, Bell, X, AlertCircle, Eye, EyeOff } from "lucide-react";

// Parses revenue-like cell values, including expressions like "10,00,000 + 27,00,000 (4,50,000 X 6)"
const parseRevenueValue = (raw: any): number => {
  if (raw === undefined || raw === null) return 0;
  const str = String(raw).trim();
  if (!str || str === "—" || str === "-") return 0;

  const basePart = str.split("(")[0].trim();
  if (basePart.includes("+")) {
    return basePart.split("+").reduce((acc, part) => {
      const clean = part.replace(/[^0-9.-]/g, "").trim();
      const num = parseFloat(clean);
      return acc + (isNaN(num) ? 0 : num);
    }, 0);
  }

  const clean = basePart.replace(/[^0-9.-]/g, "").trim();
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : num;
};

const findRevenueHeader = (headers: string[] | undefined): string => {
  if (!headers) return "";
  return headers.find(h => {
    const hl = h.toLowerCase();
    return hl.includes("estimated") || hl.includes("est") || hl.includes("revenue") || hl.includes("estimation");
  }) || headers.find(h => {
    const hl = h.toLowerCase();
    return hl.includes("value") || hl.includes("amount") || hl.includes("deal size");
  }) || "";
};

// Date-range presets shared by the Dashboard's "Revenue" and "Lead by Channel" charts
const RANGE_PRESETS: Record<string, { count: number; offset: number }> = {
  this_month: { count: 1, offset: 0 },
  last_month: { count: 1, offset: 1 },
  "3": { count: 3, offset: 0 },
  "6": { count: 6, offset: 0 },
  "12": { count: 12, offset: 0 },
};

const getRangeMonths = (rangeKey: string): { label: string; year: number; month: number }[] => {
  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const preset = RANGE_PRESETS[rangeKey] || RANGE_PRESETS["6"];
  const now = new Date();
  const endMonth = new Date(now.getFullYear(), now.getMonth() - preset.offset, 1);
  return Array.from({ length: preset.count }, (_, i) => {
    const d = new Date(endMonth.getFullYear(), endMonth.getMonth() - (preset.count - 1 - i), 1);
    return { label: MONTHS_SHORT[d.getMonth()], year: d.getFullYear(), month: d.getMonth() };
  });
};

function DashboardSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-gray-200 dark:border-[rgba(255,255,255,0.06)] bg-gray-50/60 dark:bg-white/[0.02] p-5">
      <h3 className="text-xs font-semibold text-gray-500 dark:text-[#888899] tracking-wide uppercase font-mono mb-4">
        {title}
      </h3>
      {children}
    </div>
  );
}

// Resolves a DateFilterValue preset (or custom range) into an actual [start, end] Date range.
// Returns null for "all" (no filtering).
const getPresetRange = (filter: DateFilterValue): { start: Date; end: Date } | null => {
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

  if (filter.preset === "today") {
    return { start: startOfDay(now), end: endOfDay(now) };
  }
  if (filter.preset === "this_week") {
    const day = now.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    return { start: startOfDay(start), end: endOfDay(end) };
  }
  if (filter.preset === "this_month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { start: startOfDay(start), end: endOfDay(end) };
  }
  if (filter.preset === "last_month") {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    return { start: startOfDay(start), end: endOfDay(end) };
  }
  if (filter.preset === "this_year") {
    const start = new Date(now.getFullYear(), 0, 1);
    const end = new Date(now.getFullYear(), 11, 31);
    return { start: startOfDay(start), end: endOfDay(end) };
  }
  if (filter.preset === "custom" && filter.startDate && filter.endDate) {
    const s = new Date(`${filter.startDate}T00:00:00`);
    const e = new Date(`${filter.endDate}T23:59:59.999`);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return null;
    return { start: s, end: e };
  }
  return null;
};

const isToday = (dateVal: any): boolean => {
  const d = parseDate(dateVal);
  if (!d) return false;
  const today = new Date();
  return (
    d.getDate() === today.getDate() &&
    d.getMonth() === today.getMonth() &&
    d.getFullYear() === today.getFullYear()
  );
};



// Government tenders are kept in their own sheet tab, whose real title ends with a space.
const GOVT_TENDER_TAB = "Govt Tender";
// The user's decision (2 Dec 2026): new leads made in the CRM go to this tab. PR leads still go to "PR Leads",
// with their copy in "Active Leads", so edits and deletes keep the two copies in step. Tenders go to their tab.
const NEW_LEADS_TAB = "Active Leads from Sept";
// Only that tab's rows are tenders. Without the tab, the server sends the main tab's rows instead, and while the
// sheet can't be read, saved local leads, which have no tab.
const isGovtTender = (row: Record<string, any>) => String(row._sheet_tab ?? "").trim().toLowerCase() === "govt tender";

// Stages and statuses can each be under two names.
const OTHER_NAME: Record<string, string[]> = {
  Stage: ["Lead Status"],
  "Lead Status": ["Stage"],
  Status: ["Lead"],
  Lead: ["Status"],
};

export default function DashboardPage() {
  return (
    <Suspense fallback={
      <div className="flex h-screen w-screen items-center justify-center bg-[#0A0A0F] text-white">
        <div className="flex flex-col items-center gap-4">
          <div className="relative flex h-10 w-10">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-10 w-10 bg-emerald-500 flex items-center justify-center">
              <svg className="w-5 h-5 text-black" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <circle cx="12" cy="12" r="10" strokeDasharray="3 3" />
                <circle cx="12" cy="12" r="2" fill="currentColor" />
              </svg>
            </span>
          </div>
          <span className="text-xs font-semibold tracking-[0.2em] uppercase text-gray-400">Loading Workspace...</span>
        </div>
      </div>
    }>
      <DashboardContent />
    </Suspense>
  );
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab") || "dashboard";
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [sheetData, setSheetData] = useState<SheetData | null>(null);
  const hasLoaded = useRef(false);
  // What the main table shows: its tab, and whether those are saved local leads instead of the sheet's.
  const shown = useRef<{ tab: string; local: boolean } | null>(null);
  const [cantLoad, setCantLoad] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [showAlertPanel, setShowAlertPanel] = useState(false);
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ preset: "this_month", startDate: "", endDate: "" });
  const tableSaving = useRef(false);
  const tableSaveRevision = useRef(0);
  // Reload again if an automatic save overlapped the sheet read.
  const reloadWaiting = useRef(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedKpiTab, setSelectedKpiTab] = useState<string>("Total Leads");

  const [internalLeadsData, setInternalLeadsData] = useState<SheetData | null>(null);
  const [prLeadsData, setPrLeadsData] = useState<SheetData | null>(null);
  // Government tender tracker data, from the separate "Govt Tender" sheet tab
  const [govtTenderData, setGovtTenderData] = useState<SheetData | null>(null);
  const [leadsTrendMonths, setLeadsTrendMonths] = useState<string>("6");
  const [leadsByChannelMonths, setLeadsByChannelMonths] = useState<string>("6");

  const [currentUser, setCurrentUser] = useState<{ name?: string; email?: string } | null>(null);

  const [isLeadModalOpen, setIsLeadModalOpen] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Record<string, any> | null>(null);
  const [modalTitle, setModalTitle] = useState("Add New Lead");

  const [isActionModalOpen, setIsActionModalOpen] = useState(false);
  const [selectedActionLead, setSelectedActionLead] = useState<Record<string, any> | null>(null);

  // The screen that is open now, which an earlier, slower load may no longer be for.
  const currentTab = useRef("");
  const leadsTabFor = (screen: string) => (screen === "pr_leads" ? "PR Leads" : "Active Leads");

  async function loadData(showToast = false, bypassCache = false, force = false) {
    if (!force && tableSaving.current) {
      reloadWaiting.current = true;
      return;
    }
    reloadWaiting.current = false;
    const saveRevision = tableSaveRevision.current;
    const leadsTab = currentTab.current;
    // Google allows 60 reads a minute, so only the screens that show tenders load them.
    const withTenders = tab === "dashboard" || tab === "tenders";
    try {
      const [sum, data, authStatus, internalData, prData, govtData] = await Promise.all([
        api.getDashboardSummary(bypassCache),
        api.getSheetData(bypassCache, leadsTab),
        api.getAuthStatus().catch(() => null),
        api.getSheetData(bypassCache, "Internal Leads").catch(() => null),
        api.getSheetData(bypassCache, "PR Leads").catch(() => null),
        // Only the screens that show tenders read their tab, to stay under Google's read limit
        withTenders ? api.getSheetData(bypassCache, GOVT_TENDER_TAB).catch(() => null) : null,
      ]);
      // Opening another screen starts its own load, so this reply must not replace that screen's leads.
      if (leadsTab !== currentTab.current) return;
      if (!force && tableSaving.current) {
        reloadWaiting.current = true;
        return;
      }
      if (saveRevision !== tableSaveRevision.current) {
        void loadData(showToast, true);
        return;
      }
      hasLoaded.current = true;
      // The server answers with saved local leads and an error when the sheet can't be read. Those must not
      // replace this tab's leads that are already on screen.
      const keep = !!data.error && shown.current?.tab === currentTab.current;
      if (!keep) shown.current = data.rows.length ? { tab: leadsTab, local: !!data.error } : null;
      // A fixed id keeps one warning on screen however many loads fail.
      // It stays until closed, so it sits at the bottom centre, clear of the toolbar, page and Save buttons.
      const loadError = data.error || internalData?.error || prData?.error || govtData?.error;
      if (loadError) {
        const what = !data.error
          ? "Some leads couldn't be loaded"
          : !shown.current
            ? "No leads could be loaded"
            : shown.current.local
              ? "Showing saved local leads"
              : "Leads couldn't be refreshed";
        toast.warning(`${what}: ${loadError}`, { id: "load-error", duration: Infinity, position: "bottom-center" });
      } else {
        toast.dismiss("load-error");
      }
      setCantLoad(!!data.error && !shown.current);
      if (keep) return true; // Tells the caller the leads on screen weren't replaced
      setSummary(sum);
      setSheetData(data);
      // If only these failed, their saved local leads would be added to the real ones, so keep the last good ones.
      // A missing "Govt Tender" tab makes the server send the main tab, so only that tab's own rows are tenders.
      // (Restored after the merge of main, b1c2f04, which set these straight from the replies.)
      const lastGood = (reply: SheetData | null) => (old: SheetData | null) =>
        data.error ? reply : [reply, old].find(d => d && !d.error) ?? null;
      setInternalLeadsData(lastGood(internalData));
      setPrLeadsData(lastGood(prData));
      if (withTenders) setGovtTenderData(lastGood(govtData && { ...govtData, rows: govtData.rows.filter(isGovtTender) }));
      if (authStatus?.authenticated) {
        let cleanName = authStatus.name || "";
        if (!cleanName && authStatus.email) {
          const prefix = authStatus.email.split("@")[0].replace(/[._]/g, " ");
          cleanName = prefix.charAt(0).toUpperCase() + prefix.slice(1);
        }
        setCurrentUser({ name: cleanName, email: authStatus.email });
      }
      if (showToast && !loadError) {
        toast.success("CRM dashboard synchronized");
      }

      if (data && data.rows) {
        const deadlineHeader = data.headers.find(h => {
          const hl = h.toLowerCase();
          return hl.includes("deadline") || hl.includes("due");
        }) || "";
        if (deadlineHeader) {
          const due = data.rows.filter(row => isToday(row[deadlineHeader]));
          if (due.length > 0) {
            setShowAlertPanel(true);
          }
        }
      }
    } catch (err: any) {
      // The shell only redirects signed-out people when the page opens. Once leads are showing, a hidden 401
      // would make old leads look current. Loads can overlap, so this is a ref: state could be out of date.
      if (err.status !== 401 || hasLoaded.current) {
        toast.error(err.message || "Failed to load CRM data");
      }
      // With no leads on screen, a failed load must not look like an empty CRM, which shows setup.
      if (err.status !== 401) setCantLoad(shown.current?.tab !== currentTab.current);
    } finally {
      // A skipped load leaves nothing on screen yet, so the screen that is open keeps loading until its own load ends.
      if (leadsTab === currentTab.current) setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    setSelectedKpiTab("Total Leads");
    currentTab.current = leadsTabFor(tab);
    loadData(false, false, true);
  }, [tab]);

  const handleTableSavingChange = (saving: boolean) => {
    tableSaving.current = saving;
    tableSaveRevision.current += 1;
    if (!saving && reloadWaiting.current) void loadData(false, true);
  };

  const requireTableSavesComplete = () => {
    if (!tableSaving.current) return true;
    toast.info("Lead changes are saving. Try again in a moment.");
    return false;
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(true, true);
  };

  const handleLoadMock = async () => {
    setLoading(true);
    try {
      await api.updateConfig({
        sheet_url: "mock",
        sheet_range: "Sheet1"
      });
      await loadData();
      toast.success("Synchronized with Mock CRM Playground data");
    } catch (err: any) {
      toast.error("Failed to load mock data");
      setLoading(false);
    }
  };

  const handleSaveTableConfig = async (visible: string[], order: string[]) => {
    if (summary) {
      setSummary({
        ...summary,
        visible_columns: visible,
        column_order: order,
      });
    }
    await api.updateConfig({
      visible_columns: visible,
      column_order: order,
    });
  };

  const handleAddRequirementOption = async (opt: string) => {
    if (!summary) return;
    // Absent means the config key never existed, i.e. this install has never written to it - the
    // visible list up to now was the hardcoded preset, so seeding from it on this first write is what
    // keeps the dropdown's contents unchanged instead of collapsing to only the newly added option.
    const previous = summary.requirement_options ?? REQUIREMENT_OPTIONS;
    const updated = [...previous, opt];
    setSummary({
      ...summary,
      requirement_options: updated,
    });
    try {
      await api.updateConfig({
        requirement_options: updated,
      });
    } catch (err) {
      // The save failed, so the new requirement must not look saved anywhere in the UI.
      setSummary((prev) => (prev ? { ...prev, requirement_options: previous } : prev));
      throw err;
    }
  };

  const handleAddPrRequirementOption = async (opt: string) => {
    if (!summary) return;
    const previous = summary.pr_requirement_options ?? PR_REQUIREMENT_OPTIONS;
    const updated = [...previous, opt];
    setSummary({
      ...summary,
      pr_requirement_options: updated,
    });
    try {
      await api.updateConfig({
        pr_requirement_options: updated,
      });
    } catch (err) {
      // The save failed, so the new requirement must not look saved anywhere in the UI.
      setSummary((prev) => (prev ? { ...prev, pr_requirement_options: previous } : prev));
      throw err;
    }
  };

  const handleAddCategoryOption = async (opt: string) => {
    if (!summary) return;
    const previous = summary.category_options ?? CATEGORY_BASE_OPTIONS;
    const updated = [...previous, opt];
    setSummary({
      ...summary,
      category_options: updated,
    });
    try {
      await api.updateConfig({
        category_options: updated,
      });
    } catch (err) {
      // The save failed, so the new category must not look saved anywhere in the UI.
      setSummary((prev) => (prev ? { ...prev, category_options: previous } : prev));
      throw err;
    }
  };

  const handleAddCogPocOption = async (opt: string) => {
    if (!summary) return;
    const previous = summary.cog_poc_options ?? COG_POC_OPTIONS;
    const updated = [...previous, opt];
    setSummary({
      ...summary,
      cog_poc_options: updated,
    });
    try {
      await api.updateConfig({
        cog_poc_options: updated,
      });
    } catch (err) {
      // The save failed, so the new Cog POC must not look saved anywhere in the UI.
      setSummary((prev) => (prev ? { ...prev, cog_poc_options: previous } : prev));
      throw err;
    }
  };

  const handleAddGovtTenderStageOption = async (opt: string) => {
    if (!summary) return;
    const previous = summary.govt_tender_stage_options ?? GOVT_TENDER_STAGE_OPTIONS;
    const updated = [...previous, opt];
    setSummary({
      ...summary,
      govt_tender_stage_options: updated,
    });
    try {
      await api.updateConfig({
        govt_tender_stage_options: updated,
      });
    } catch (err) {
      // The save failed, so the new stage must not look saved anywhere in the UI.
      setSummary((prev) => (prev ? { ...prev, govt_tender_stage_options: previous } : prev));
      throw err;
    }
  };

  const handleAddGraph = async (newGraph: GraphConfig) => {
    if (!summary) return;
    const updatedGraphs = [...(summary.graphs || []), newGraph];
    setSummary({
      ...summary,
      graphs: updatedGraphs,
    });
    await api.updateConfig({
      graphs: updatedGraphs,
    });
  };

  const handleDeleteGraph = async (id: string) => {
    if (!summary) return;
    const updatedGraphs = (summary.graphs || []).filter((g) => g.id !== id);
    setSummary({
      ...summary,
      graphs: updatedGraphs,
    });
    await api.updateConfig({
      graphs: updatedGraphs,
    });
  };

  const handleAddLead = () => {
    const defaultSource = tab === "active_leads"
      ? (outboundSources[0] ? outboundSources[0].charAt(0).toUpperCase() + outboundSources[0].slice(1) : "LinkedIn")
      : tab === "tenders"
        ? "Tender"
        : "Website";
    setSelectedLead({ Source: defaultSource });
    setModalTitle("Add New Lead");
    setIsLeadModalOpen(true);
  };

  const handleEditLead = (row: Record<string, any>) => {
    setSelectedActionLead(row);
    setIsActionModalOpen(true);
  };

  const handleDeleteLead = async (row: Record<string, any>) => {
    if (!requireTableSavesComplete()) return;
    const rowNum = row._row_num;
    if (!rowNum) {
      toast.error("Invalid lead row index");
      return;
    }
    const confirmed = window.confirm(
      "Are you sure you want to delete this lead? This will permanently remove the row from the Google Sheet."
    );
    if (!confirmed) return;

    try {
      setRefreshing(true);
      // The server deletes only the row version that was shown (restored after the merge of main, b1c2f04)
      const targetTabRange = row._sheet_tab || leadsTabFor(tab);
      await api.deleteLead(rowNum, targetTabRange, row._row_version);
      toast.success("Lead deleted successfully");
      await loadData(false, true);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete lead");
    } finally {
      setRefreshing(false);
    }
  };

  // Returns the saved lead, for screens that keep showing it
  const saveLead = async (leadDataInput: Record<string, any>, fromEditWindow = false): Promise<Record<string, any> | undefined> => {
    let shown: Record<string, any> | undefined;
    try {
      setRefreshing(true);
      // Add and edit forms both save through here, and the last opened lead stays in state after
      // its window closes. Only the submitted data says which row and tab this save is for.
      // (Restored after the merge of main, b1c2f04, which dropped isNewTender, so every add failed.)
      const targetRowNum = leadDataInput._row_num;
      const isNewTender = !leadDataInput._sheet_tab && tab === "tenders";
      const newLeadTab = tab === "pr_leads" ? "PR Leads" : NEW_LEADS_TAB;
      const targetTabRange = leadDataInput._sheet_tab || (isNewTender ? GOVT_TENDER_TAB : targetRowNum ? leadsTabFor(tab) : newLeadTab);

      if (targetRowNum) {
        const updated = leadAfterSave(leadDataInput, await api.updateLead(targetRowNum, leadDataInput, targetTabRange));
        shown = updated;
        // Show this save immediately, even if the reload waits for another lead's automatic save.
        setSheetData((prev) => prev && {
          ...prev,
          rows: prev.rows.map((r) =>
            r._row_num === targetRowNum && r._sheet_tab === leadDataInput._sheet_tab ? { ...r, ...updated } : r
          ),
        });
        toast.success("Lead updated successfully");
        // A new lead object refills the open edit window. Only its own save may do that, not a postpone made beside it.
        if (fromEditWindow) setSelectedActionLead(prev =>
          prev && prev._row_num === targetRowNum && prev._sheet_tab === leadDataInput._sheet_tab
            ? updated
            : prev
        );
      } else {
        // The tender form names its fields after the tab's columns. Without them, it uses names the tab doesn't
        // have, and the server would add those as new columns.
        if (isNewTender && !govtTenderData?.headers.length) {
          throw new Error("The Govt Tender tab hasn't loaded yet, so nothing was saved. Click refresh and try again.");
        }
        // Without the tab, the server would add a tender to the main tab, so it must refuse instead.
        if (isNewTender) await api.addLead(leadDataInput, targetTabRange, true);
        else await api.addLead(leadDataInput, targetTabRange);
        toast.success("Lead added successfully");
        setDateFilter({ preset: "all", startDate: "", endDate: "" });
        setSelectedKpiTab("Total Leads");
        setSearchTerm("");
      }
      await loadData(false, true);
      return shown;
    } catch (err: any) {
      toast.error(err.message || "Failed to save lead");
      throw err;
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveLead = async (leadDataInput: Record<string, any>) => {
    await saveLead(leadDataInput);
  };

  const handleQuickUpdateStage = async (row: Record<string, any>, newStage: string, col: string) => {
    try {
      setRefreshing(true);
      const rowNum = row._row_num;
      if (!rowNum) {
        toast.error("Invalid lead row index");
        return;
      }
      const targetTabRange = row._sheet_tab || leadsTabFor(tab);
      const changes = changeShown(row, col, newStage, OTHER_NAME[col]);

      setSheetData((prev) => {
        if (!prev) return prev;
        const newRows = prev.rows.map((r) =>
          r._row_num === rowNum && r._sheet_tab === row._sheet_tab ? { ...r, ...changes } : r
        );
        return { ...prev, rows: newRows };
      });

      await api.updateLead(rowNum, withChanges(row, changes), targetTabRange);
      toast.success(`Proposal stage moved to "${newStage}"`);
      await loadData(false, true);
    } catch (err: any) {
      toast.error(err.message || "Failed to update proposal stage");
      await loadData(false, true);
    } finally {
      setRefreshing(false);
    }
  };

  // Apply the server's saved row directly so other dropdown saves can keep running.
  const handleSaveRowChanges = async (row: Record<string, any>, fields: Record<string, string>) => {
    const rowNum = row._row_num;
    if (!rowNum) throw new Error("Invalid lead row index");
    const targetTabRange = row._sheet_tab || leadsTabFor(tab);

    let changes: Record<string, any> = {};
    for (const [col, newValue] of Object.entries(fields)) {
      changes = { ...changes, ...changeShown(row, col, newValue, OTHER_NAME[col]) };
    }

    const payload = withChanges(row, changes);
    const result = await api.updateLead(rowNum, payload, targetTabRange);
    const updated = leadAfterSave(payload, result);

    setSheetData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r._row_num === rowNum && r._sheet_tab === row._sheet_tab ? { ...r, ...updated } : r
        ),
      };
    });
    return { ...row, ...updated };
  };

  const isConfigured = summary?.configured || sheetData?.configured || (sheetData && sheetData.rows.length > 0);

  // Dynamic default graph configuration based on sheet headers
  const dateCol = sheetData?.headers.find(h => h.toLowerCase().includes("date")) || sheetData?.headers[5] || "";

  const activeDateRange = React.useMemo(() => getPresetRange(dateFilter), [dateFilter]);

  const isTendersTab = tab === "tenders";
  const isInternalLeadsTab = tab === "internal_leads";
  const isPrLeadsTab = tab === "pr_leads";

  // Lead Source classification from config (defaults to ["LinkedIn"] as Outbound, others as Inbound)
  const outboundSources = React.useMemo(() => {
    const list = summary?.outbound_sources && summary.outbound_sources.length > 0
      ? summary.outbound_sources
      : ["LinkedIn"];
    return list.map(s => s.trim().toLowerCase());
  }, [summary?.outbound_sources]);

  const sourceColName = React.useMemo(() => {
    return sheetData?.headers.find(h => {
      const hl = h.toLowerCase().trim();
      return hl === "source" || hl === "sources" || hl.includes("source") || hl.includes("lead source");
    }) || "Source";
  }, [sheetData?.headers]);

  const getLeadSource = React.useCallback((row: Record<string, any>): string => {
    let val = String(row[sourceColName] || "").trim();
    if (!val) {
      for (const [k, v] of Object.entries(row)) {
        const kl = k.toLowerCase().trim();
        if ((kl === "source" || kl === "sources" || kl.includes("source") || kl.includes("lead source")) && String(v || "").trim()) {
          val = String(v).trim();
          break;
        }
      }
    }
    return val;
  }, [sourceColName]);

  const isRowTender = React.useCallback((row: Record<string, any>) => {
    const val = getLeadSource(row).toLowerCase();
    if (val === "tender") return true;
    for (const [k, v] of Object.entries(row)) {
      const kl = k.toLowerCase().trim();
      if ((kl === "source" || kl === "sources" || kl.includes("source") || kl.includes("lead source")) && String(v || "").trim().toLowerCase() === "tender") {
        return true;
      }
    }
    return false;
  }, [getLeadSource]);

  const isRowOutbound = React.useCallback((row: Record<string, any>) => {
    if (isRowTender(row)) return false;
    let src = getLeadSource(row).toLowerCase();
    if (src === "linkediin") src = "linkedin";
    return outboundSources.includes(src);
  }, [isRowTender, getLeadSource, outboundSources]);

  const isRowInbound = React.useCallback((row: Record<string, any>) => {
    if (isRowTender(row)) return false;
    let src = getLeadSource(row).toLowerCase();
    if (src === "linkediin") src = "linkedin";
    return !outboundSources.includes(src);
  }, [isRowTender, getLeadSource, outboundSources]);

  const isRowPr = React.useCallback((row: Record<string, any>) => {
    if (isRowTender(row)) return false;
    const src = getLeadSource(row).toLowerCase();
    if (src === "pr") return true;
    return row._sheet_tab === "PR Leads";
  }, [isRowTender, getLeadSource]);

  // Combined lead rows across Active Leads and Internal Leads to ensure no leads are lost
  const allLeadsRows = React.useMemo(() => {
    const seen = new Set<string>();
    const list: Record<string, any>[] = [];
    const append = (rows?: Record<string, any>[]) => {
      if (!rows) return;
      for (const r of rows) {
        const key = `${r._sheet_tab || ''}_${r._row_num || ''}_${r['Lead ID'] || r['No.'] || r['Company'] || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push(r);
        }
      }
    };
    append(sheetData?.rows);
    append(internalLeadsData?.rows);
    return list;
  }, [sheetData?.rows, internalLeadsData?.rows]);

  const filteredRows = React.useMemo(() => {
    if (!sheetData) return [];

    let rows = allLeadsRows;

    // By default, strictly filter out hidden / collapsed rows from Google Sheets (archive)
    if (!includeArchived) {
      rows = rows.filter(row => !row._is_hidden);
    }

    if (isTendersTab) {
      rows = rows.filter(row => isRowTender(row));
    } else if (isPrLeadsTab) {
      rows = (prLeadsData?.rows || []).filter(row => includeArchived || !row._is_hidden);
      if (rows.length === 0) {
        rows = allLeadsRows.filter(row => isRowPr(row));
      }
    } else if (isInternalLeadsTab) {
      rows = rows.filter(row => isRowInbound(row));
    } else {
      rows = rows.filter(row => isRowOutbound(row));
    }

    let finalRows = rows;
    if (activeDateRange && dateCol) {
      finalRows = rows.filter(row => {
        const d = parseDate(row[dateCol]);
        if (!d) return false;
        return d >= activeDateRange.start && d <= activeDateRange.end;
      });
    }

    if (dateCol) {
      return [...finalRows].sort((a, b) => {
        const dateA = parseDate(a[dateCol]);
        const dateB = parseDate(b[dateCol]);
        if (dateA && dateB) return dateB.getTime() - dateA.getTime();
        if (dateA && !dateB) return -1;
        if (!dateA && dateB) return 1;
        return 0;
      });
    }

    return finalRows;
  }, [sheetData, allLeadsRows, prLeadsData, isTendersTab, isPrLeadsTab, isInternalLeadsTab, isRowTender, isRowPr, isRowInbound, isRowOutbound, includeArchived, activeDateRange, dateCol]);

  const filteredSheetData = React.useMemo<SheetData | null>(() => {
    if (!sheetData) return null;
    return {
      ...sheetData,
      rows: filteredRows
    };
  }, [sheetData, filteredRows]);

  // Non-tender sheet data for the Proposal Tracker. It keeps hidden rows, because the tracker has its
  // own switch for them and only shows the switch when it receives some.
  const nonTenderSheetData = React.useMemo<SheetData | null>(() => {
    if (!sheetData) return null;
    const nonTenders = allLeadsRows.filter(row => !isRowTender(row));
    return {
      ...sheetData,
      rows: nonTenders,
      total: nonTenders.length
    };
  }, [sheetData, allLeadsRows, isRowTender]);

  const activeLeadsSheetData = React.useMemo<SheetData | null>(() => {
    if (!sheetData) return null;
    const nonTenders = allLeadsRows.filter(row => {
      if (!includeArchived && row._is_hidden) return false;
      return !isRowTender(row);
    });

    return {
      ...sheetData,
      rows: nonTenders,
      total: nonTenders.length
    };
  }, [sheetData, allLeadsRows, includeArchived, isRowTender]);

  const sourceBreakdown = React.useMemo(() => {
    const outboundDateCol = sheetData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const prDateCol = prLeadsData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const govtDateCol = govtTenderData?.headers.find(h => h.toLowerCase().includes("date")) || "";

    const inRange = (row: Record<string, any>, col: string) => {
      if (!activeDateRange || !col) return true;
      const d = parseDate(row[col]);
      return !!d && d >= activeDateRange.start && d <= activeDateRange.end;
    };

    const visibleAll = allLeadsRows.filter(row => {
      if (!includeArchived && row._is_hidden) return false;
      return inRange(row, outboundDateCol);
    });

    const outboundCount = visibleAll.filter(row => isRowOutbound(row)).length;
    const inboundCount = visibleAll.filter(row => isRowInbound(row)).length;
    // Government tenders are the "Govt Tender" tab's rows, not Active Leads rows whose Source is "Tender".
    // Government tenders live in their own dedicated "Govt Tender" sheet, not as
    // Source === "Tender" rows within Active Leads.
    const govtCount = (govtTenderData?.rows || []).filter(row => (includeArchived || !row._is_hidden) && inRange(row, govtDateCol)).length;
    const prCount = (prLeadsData?.rows || []).filter(row => (includeArchived || !row._is_hidden) && inRange(row, prDateCol)).length;

    return {
      outbound: outboundCount,
      inbound: inboundCount,
      pr: prCount,
      govt: govtCount,
    };
  }, [allLeadsRows, prLeadsData, govtTenderData, sheetData?.headers, includeArchived, activeDateRange, isRowOutbound, isRowInbound]);

  // Combined revenue data for the Dashboard tab's Revenue Analysis widget:
  // Active Leads (Outbound) + Internal Leads (Inbound) + PR Leads (PR) + Govt Tender (Government), all summed together.
  // Rows of the lead tabs whose Source is "Tender" are left out, like on every other screen, so no tender counts twice.
  const dashboardRevenueSheetData = React.useMemo<SheetData | null>(() => {
    if (!sheetData) return null;

    const byMonth = (rows: Record<string, any>[], col = dateCol) => {
      if (!activeDateRange || !col) return rows;
      return rows.filter(row => {
        const d = parseDate(row[col]);
        if (!d) return false;
        return d >= activeDateRange.start && d <= activeDateRange.end;
      });
    };

    const visible = (rows: Record<string, any>[]) => rows.filter(row => includeArchived || !row._is_hidden);

    // Local leads come back for every tab, and a PR lead may be typed into both Active Leads and PR Leads.
    // Each lead counts once, by tab and row (local leads have no tab). A PR row is the same deal as an Active
    // row with the same company and date that is marked PR, and each Active row can match only one PR row,
    // so a company's real repeat deals still count.
    const seen = new Set<string>();
    const unique = (rows: Record<string, any>[]) =>
      rows.filter(row => {
        const key = `${row._sheet_tab ?? ""}|${row._row_num}`;
        return !seen.has(key) && !!seen.add(key);
      });
    const notTender = (rows: Record<string, any>[]) => rows.filter(row => !isRowTender(row));
    const activeRows = unique(byMonth(visible(notTender(sheetData.rows || []))));
    const internalRows = unique(byMonth(visible(notTender(internalLeadsData?.rows || []))));
    const govtDateCol = govtTenderData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const govtRows = unique(byMonth(visible(govtTenderData?.rows || []), govtDateCol));
    // Without both a company and a date, two rows can't be told apart from two separate deals.
    const dealKey = (row: Record<string, any>) => {
      const company = String(row.Company ?? "").trim().replace(/\s+/g, " ").toLowerCase();
      const date = parseDate(row[dateCol])?.getTime();
      return company && date ? `${company}|${date}` : null;
    };
    const unmatchedPrEntries = new Map<string, number>();
    activeRows.forEach(row => {
      const key = dealKey(row);
      if (key && /\bPR\b/i.test(String(row.Requirement ?? ""))) {
        unmatchedPrEntries.set(key, (unmatchedPrEntries.get(key) ?? 0) + 1);
      }
    });
    const prRows = unique(byMonth(visible(prLeadsData?.rows || []))).filter(row => {
      const key = dealKey(row);
      const waiting = (key && unmatchedPrEntries.get(key)) || 0;
      if (!key || waiting === 0) return true;
      unmatchedPrEntries.set(key, waiting - 1);
      return false;
    });

    const combinedRows = [...activeRows, ...internalRows, ...prRows, ...govtRows];

    const headerSet = new Set<string>([
      ...sheetData.headers,
      ...(internalLeadsData?.headers || []),
      ...(prLeadsData?.headers || []),
    ]);

    return {
      ...sheetData,
      headers: Array.from(headerSet),
      rows: combinedRows,
      total: combinedRows.length,
    };
  }, [sheetData, internalLeadsData, prLeadsData, govtTenderData, includeArchived, activeDateRange, dateCol, isRowTender]);

  const getLeadCategory = (row: Record<string, any>): "won" | "lost" | "active" => {
    // "Lead Status" holds a stage and "Lead" holds a status, despite their names. Cold means Lost only as
    // a stage. As a status, it's just how interested the lead is.
    const stgVals: { stg: string; isStage: boolean }[] = [];
    for (const [k, v] of Object.entries(row)) {
      const kl = k.toLowerCase().trim();
      const isStage = kl.includes("stage") || kl.includes("lead status");
      if (isStage || kl.includes("status") || kl === "lead") {
        const val = String(v || "").toLowerCase().trim();
        if (val) stgVals.push({ stg: val, isStage });
      }
    }

    let isWon = false;
    let isLost = false;

    stgVals.forEach(({ stg, isStage }) => {
      if (["won", "closed won", "converted", "completed", "hired", "success"].some(x => stg.includes(x))) {
        isWon = true;
      }
      if (["lost", "closed lost", "dead", "dropped", "not qualified", "spam"].some(x => stg.includes(x)) || (isStage && stg.includes("cold"))) {
        isLost = true;
      }
    });

    if (isWon) return "won";
    if (isLost) return "lost";
    return "active";
  };

  // Whether a lead's Stage (or its "Lead Status" alias) is the canonical "Contacted" option.
  // Only used to split the Outbound "Active Leads" card into "Active Leads" + "Contacted".
  const isLeadContactedStage = (row: Record<string, any>): boolean => {
    for (const [k, v] of Object.entries(row)) {
      const kl = k.toLowerCase().trim();
      if (kl.includes("stage") || kl.includes("lead status")) {
        if (String(v || "").toLowerCase().trim() === "contacted") return true;
      }
    }
    return false;
  };

  // The total cards for a list of leads. On Outbound only, splitContacted pulls "Contacted"-stage
  // leads out of "Active Leads" into their own card.
  const totalCards = (rows: Record<string, any>[], opts?: { splitContacted?: boolean }) => {
    const totalRows = rows.length;

    let activeCount = 0;
    let contactedCount = 0;
    let closedWonCount = 0;
    let closedLostCount = 0;

    rows.forEach(row => {
      const cat = getLeadCategory(row);
      if (cat === "won") closedWonCount++;
      else if (cat === "lost") closedLostCount++;
      else if (opts?.splitContacted && isLeadContactedStage(row)) contactedCount++;
      else activeCount++;
    });

    const cards: { label: string; value: string; subtext?: string }[] = [
      { label: "Total Leads", value: totalRows.toLocaleString("en-IN") },
      { label: "Active Leads", value: activeCount.toLocaleString("en-IN"), subtext: "In-Conversation" },
    ];
    if (opts?.splitContacted) {
      cards.push({ label: "Contacted", value: contactedCount.toLocaleString("en-IN") });
    }
    cards.push(
      { label: "Won", value: closedWonCount.toLocaleString("en-IN") },
      { label: "Lost", value: closedLostCount.toLocaleString("en-IN") },
    );
    return cards;
  };

  // Dashboard "Leads" trend: Inbound / Outbound / PR / Government estimated revenue for the selected duration
  const leadsTrendData = React.useMemo(() => {
    const months = getRangeMonths(leadsTrendMonths);

    const outboundRows = allLeadsRows.filter(r => (includeArchived || !r._is_hidden) && isRowOutbound(r));
    const inboundRows = allLeadsRows.filter(r => (includeArchived || !r._is_hidden) && isRowInbound(r));
    const prRows = (prLeadsData?.rows || []).filter(r => includeArchived || !r._is_hidden);
    // Government tenders are the "Govt Tender" tab's rows, not Active Leads rows whose Source is "Tender".
    // Government tenders live in their own dedicated "Govt Tender" sheet, not as
    // Source === "Tender" rows within Active Leads.
    const govtRows = (govtTenderData?.rows || []).filter(r => includeArchived || !r._is_hidden);

    const outboundDateCol = sheetData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const inboundDateCol = internalLeadsData?.headers.find(h => h.toLowerCase().includes("date")) || outboundDateCol;
    const prDateCol = prLeadsData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const govtDateCol = govtTenderData?.headers.find(h => h.toLowerCase().includes("date")) || "";

    const outboundRevenueCol = findRevenueHeader(sheetData?.headers);
    const inboundRevenueCol = findRevenueHeader(internalLeadsData?.headers) || outboundRevenueCol;
    const prRevenueCol = findRevenueHeader(prLeadsData?.headers);
    // The "Govt Tender" sheet has no revenue column — this legitimately sums to 0.
    const govtRevenueCol = findRevenueHeader(govtTenderData?.headers);

    const sumRevenueForMonth = (rows: Record<string, any>[], dateCol: string, revenueCol: string, m: { year: number; month: number }) => {
      if (!dateCol || !revenueCol) return 0;
      return rows.reduce((sum, row) => {
        const d = parseDate(row[dateCol]);
        if (!d || d.getFullYear() !== m.year || d.getMonth() !== m.month) return sum;
        return sum + parseRevenueValue(row[revenueCol]);
      }, 0);
    };

    return months.map(m => ({
      name: m.label,
      Inbound: sumRevenueForMonth(inboundRows, inboundDateCol, inboundRevenueCol, m),
      Outbound: sumRevenueForMonth(outboundRows, outboundDateCol, outboundRevenueCol, m),
      PR: sumRevenueForMonth(prRows, prDateCol, prRevenueCol, m),
      Government: sumRevenueForMonth(govtRows, govtDateCol, govtRevenueCol, m),
    }));
  }, [allLeadsRows, prLeadsData, govtTenderData, sheetData?.headers, internalLeadsData?.headers, includeArchived, leadsTrendMonths, isRowOutbound, isRowInbound]);

  // Dashboard "Lead by Channel": month-wise lead counts for Inbound / Outbound / PR / Government
  const leadsByChannelData = React.useMemo(() => {
    const months = getRangeMonths(leadsByChannelMonths);

    const outboundRows = allLeadsRows.filter(r => (includeArchived || !r._is_hidden) && isRowOutbound(r));
    const inboundRows = allLeadsRows.filter(r => (includeArchived || !r._is_hidden) && isRowInbound(r));
    const prRows = (prLeadsData?.rows || []).filter(r => includeArchived || !r._is_hidden);
    // Government tenders live in their own dedicated "Govt Tender" sheet, not as
    // Source === "Tender" rows within Active Leads.
    const govtRows = (govtTenderData?.rows || []).filter(r => includeArchived || !r._is_hidden);

    const outboundDateCol = sheetData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const inboundDateCol = internalLeadsData?.headers.find(h => h.toLowerCase().includes("date")) || outboundDateCol;
    const prDateCol = prLeadsData?.headers.find(h => h.toLowerCase().includes("date")) || "";
    const govtDateCol = govtTenderData?.headers.find(h => h.toLowerCase().includes("date")) || "";

    const countForMonth = (rows: Record<string, any>[], col: string, m: { year: number; month: number }) => {
      if (!col) return 0;
      return rows.filter(row => {
        const d = parseDate(row[col]);
        return !!d && d.getFullYear() === m.year && d.getMonth() === m.month;
      }).length;
    };

    return months.map(m => ({
      name: m.label,
      Inbound: countForMonth(inboundRows, inboundDateCol, m),
      Outbound: countForMonth(outboundRows, outboundDateCol, m),
      PR: countForMonth(prRows, prDateCol, m),
      Government: countForMonth(govtRows, govtDateCol, m),
    }));
  }, [allLeadsRows, prLeadsData, govtTenderData, sheetData?.headers, internalLeadsData?.headers, includeArchived, leadsByChannelMonths, isRowOutbound, isRowInbound]);

  // const inboundColdRows = React.useMemo(() => {
  //   if (!isInternalLeadsTab) return [];
  //   return filteredRows.filter(row => {
  //     const status = String(row.Status ?? "").trim() || String(row.Lead ?? "").trim();
  //     return status.toLowerCase() === "cold";
  //   });
  // }, [filteredRows, isInternalLeadsTab]);


  const isColdLead = (row: Record<string, any>): boolean => {
    const status =
      String(row.Status ?? "").trim() ||
      String(row.Lead ?? "").trim();

    return status.toLowerCase() === "cold";
  };

  // const inboundColdRows = React.useMemo(() => {
  //   if (!isInternalLeadsTab) return [];

  //   return filteredRows.filter(isColdLead);
  // }, [filteredRows, isInternalLeadsTab]);


  const coldRows = React.useMemo(() => {
    return filteredRows.filter(isColdLead);
  }, [filteredRows]);

  // const displayKpis = React.useMemo(() => {
  //   if (!sheetData) return [];
  //   const cards = totalCards(filteredRows, { splitContacted: tab === "active_leads" });
  //   if (isInternalLeadsTab) {
  //     cards.push({ label: "Cold", value: inboundColdRows.length.toLocaleString("en-IN") });
  //   }
  //   return cards;
  // }, [filteredRows, sheetData, tab, isInternalLeadsTab, inboundColdRows]);

  // Dashboard "Lead Overview" KPIs: Total/Active/Won/Lost combined across all 4 channels
  // (Inbound + Outbound + PR + Government), reusing the same combined dataset as the Revenue chart
  // const dashboardOverviewKpis = React.useMemo(() => {
  //   if (!dashboardRevenueSheetData) return [];
  //   return totalCards(dashboardRevenueSheetData.rows);
  // }, [dashboardRevenueSheetData]);

  const displayKpis = React.useMemo(() => {
    if (!sheetData) return [];

    const cards = totalCards(filteredRows, {
      splitContacted: tab === "active_leads",
    });

    if (isInternalLeadsTab || tab === "active_leads") {
      cards.push({
        label: "Cold",
        value: coldRows.length.toLocaleString("en-IN"),
      });
    }

    return cards;
  }, [
    filteredRows,
    sheetData,
    tab,
    isInternalLeadsTab,
    coldRows,
  ]);

  const dashboardOverviewKpis = React.useMemo(() => {
    if (!dashboardRevenueSheetData) return [];

    const rows = dashboardRevenueSheetData.rows;

    const cards = totalCards(rows);

    const coldCount = rows.filter(isColdLead).length;

    cards.push({
      label: "Cold",
      value: coldCount.toLocaleString("en-IN"),
    });

    return cards;
  }, [dashboardRevenueSheetData]);
  const tableRows = React.useMemo(() => {
    if (selectedKpiTab === "Active Leads") {
      return filteredRows.filter(r => getLeadCategory(r) === "active" && !(tab === "active_leads" && isLeadContactedStage(r)));
    }
    if (selectedKpiTab === "Contacted") {
      return filteredRows.filter(r => getLeadCategory(r) === "active" && isLeadContactedStage(r));
    }
    // Clicking a card selects its label.
    if (selectedKpiTab === "Won") {
      return filteredRows.filter(r => getLeadCategory(r) === "won");
    }
    if (selectedKpiTab === "Lost") {
      return filteredRows.filter(r => getLeadCategory(r) === "lost");
    }
    // if (selectedKpiTab === "Cold" && isInternalLeadsTab) {
    //   return inboundColdRows;
    // }

    if (selectedKpiTab === "Cold") {
      return coldRows;
    }
    if (isInternalLeadsTab) {
      return filteredRows.filter(row => {
        const stage = String(row.Stage ?? "").trim() || String(row["Lead Status"] ?? "").trim();
        return stage.toLowerCase() !== "lost";
      });
    }
    return filteredRows;
  }, [filteredRows, selectedKpiTab, tab, coldRows, isInternalLeadsTab]);

  const userGraphs = summary?.graphs || [];
  const lineGraphs = userGraphs.filter(g => g.type !== "pie");
  const pieGraphs = userGraphs.filter(g => g.type === "pie");

  const extraGraphs = [
    ...lineGraphs.slice(1),
    ...pieGraphs.slice(1)
  ];

  const deadlineHeader = sheetData?.headers.find(h => {
    const hl = h.toLowerCase();
    return hl.includes("deadline") || hl.includes("due");
  }) || "";

  const dueTodayLeads = deadlineHeader
    ? filteredRows.filter(row => isToday(row[deadlineHeader]))
    : [];

  if (loading) {
    return (
      <DashboardShell>
        <div className="space-y-8 animate-pulse">
          <div className="h-10 w-48 bg-white/5 rounded-lg" />
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
            <div className="h-24 bg-white/5 rounded-lg" />
            <div className="h-24 bg-white/5 rounded-lg" />
            <div className="h-24 bg-white/5 rounded-lg" />
            <div className="h-24 bg-white/5 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 h-96 bg-white/5 rounded-lg" />
            <div className="lg:col-span-1 h-96 bg-white/5 rounded-lg" />
          </div>
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell
      onBeforeNavigate={requireTableSavesComplete}
    >
      {cantLoad ? (
        <div className="flex flex-col items-center justify-center py-24 gap-4">
          <p className="text-sm text-gray-700 dark:text-white">Couldn&apos;t load the CRM.</p>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : !isConfigured ? (
        <EmptyState onLoadMock={handleLoadMock} />
      ) : tab === "data" && sheetData ? (
        <DataPlatformView sheetData={sheetData} onRefresh={() => loadData(false, true).then(() => { })} />
      ) : tab === "followups" && sheetData ? (
        <>
          <FollowUpDashboardView
            sheetData={activeLeadsSheetData || sheetData}
            onEditLead={handleEditLead}
            onAddLead={() => {
              setSelectedLead({});
              setModalTitle("Schedule New Follow-Up");
              setIsLeadModalOpen(true);
            }}
            onSaveLead={handleSaveLead}
            onDeleteLead={handleDeleteLead}
            onRefresh={handleRefresh}
            refreshing={refreshing}
          />
          {/* Lead CRUD Modal for Follow-Ups */}
          <LeadFormModal
            isOpen={isLeadModalOpen}
            onClose={() => setIsLeadModalOpen(false)}
            headers={sheetData.headers}
            initialData={selectedLead}
            onSave={handleSaveLead}
            title={modalTitle}
            currentTab={tab}
            mandatoryColumns={summary?.mandatory_columns || []}
            defaultCogPoc={currentUser?.name}
          />
        </>
      ) : tab === "proposals" && sheetData ? (
        <>
          <ProposalTrackerView
            sheetData={nonTenderSheetData || sheetData}
            onEditLead={handleEditLead}
            onAddLead={() => {
              setSelectedLead({ Stage: "Proposal sent" });
              setModalTitle("Track New Proposal");
              setIsLeadModalOpen(true);
            }}
            onUpdateStage={handleQuickUpdateStage}
            onDeleteLead={handleDeleteLead}
            onRefresh={handleRefresh}
            refreshing={refreshing}
          />
          {/* Lead CRUD Modal for Proposals */}
          <LeadFormModal
            isOpen={isLeadModalOpen}
            onClose={() => setIsLeadModalOpen(false)}
            headers={sheetData.headers}
            initialData={selectedLead}
            onSave={handleSaveLead}
            title={modalTitle}
            mandatoryColumns={summary?.mandatory_columns || []}
            defaultCogPoc={currentUser?.name}
          />
        </>
      ) : tab === "tenders" ? (
        <TenderDashboardView
          sheetData={govtTenderData || { headers: [], rows: [], total: 0, configured: true }}
          onRefresh={handleRefresh}
          onSaveLead={saveLead}
          onDeleteLead={handleDeleteLead}
          refreshing={refreshing}
          stageOptions={summary?.govt_tender_stage_options}
          onAddStageOption={handleAddGovtTenderStageOption}
        />
      ) : tab === "help" ? (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-sans text-2xl text-gray-900 dark:text-white font-bold tracking-tight">Help & Documentation</h1>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Learn how to find your way around the CRM and keep your leads up to date.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-5 bg-white dark:bg-[#111118] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded-2xl shadow-sm space-y-2">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Connecting Google Sheets</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                A CRM administrator sets up the Google Sheet. To save lead changes to the sheet, the Google account connected to the CRM needs <strong className="text-emerald-500">Editor</strong> access.
              </p>
            </div>
            <div className="p-5 bg-white dark:bg-[#111118] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded-2xl shadow-sm space-y-2">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Managing Sidebar Categories</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                The sidebar groups your leads into <strong>Outbound</strong>, <strong>Inbound</strong>, <strong>PR</strong>, and <strong>Government</strong>, plus <strong>Data Platform</strong> and <strong>Follow-Ups</strong>.
              </p>
            </div>
            <div className="p-5 bg-white dark:bg-[#111118] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded-2xl shadow-sm space-y-2">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Adding & Updating Leads</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                Click <strong className="text-emerald-500">+ Add Lead</strong> on the Outbound, Inbound or PR page, or <strong className="text-emerald-500">+ New Tender</strong> on the Government page, to add a row to your connected Google Sheet.
              </p>
            </div>
          </div>
        </div>
      ) : tab === "dashboard" && sheetData ? (
        <div className="space-y-6 relative">
          {/* Due Today Alert Box floating in the top right. It starts below the toolbar, whose buttons share
              this corner. The toolbar fits on one row at xl, but wraps on narrower screens, and its own buttons can wrap below md. */}
          {dueTodayLeads.length > 0 && showAlertPanel && (
            <div className="fixed top-52 md:top-36 xl:top-20 right-6 z-50 w-80 bg-red-50/95 dark:bg-[#1E0D10]/95 border border-red-200 dark:border-red-900/50 rounded-2xl border-l-4 border-l-red-500 p-4 shadow-2xl animate-fade-in transition-all flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                  </div>
                  <span className="text-xs font-semibold text-gray-900 dark:text-white flex items-center gap-1.5 font-sans">
                    <Bell className="w-3.5 h-3.5 text-red-500" />
                    Leads Due Today ({dueTodayLeads.length})
                  </span>
                </div>
                <button
                  onClick={() => setShowAlertPanel(false)}
                  className="p-1 hover:bg-gray-100 dark:hover:bg-white/5 rounded text-gray-400 dark:text-[#555566] hover:text-gray-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                {dueTodayLeads.map((lead, idx) => (
                  <div
                    key={idx}
                    className="p-2 bg-gray-50/50 dark:bg-[#161622] rounded-xl border border-black dark:border-black flex items-center justify-between text-[11px] font-sans"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-gray-900 dark:text-white truncate">
                        {lead["Company"] || lead["Campaign"] || "Unnamed Lead"}
                      </p>
                      <p className="text-[10px] text-gray-400 dark:text-[#888899] truncate">
                        {lead["Name"] ? `Contact: ${lead["Name"]}` : (lead["Stage"] ? `Stage: ${lead["Stage"]}` : "No contact details")}
                      </p>
                    </div>
                    {lead["Value"] && (
                      <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 ml-2 shrink-0 font-mono">
                        {lead["Value"]}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Dashboard Title & Actions */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <h1 className="font-sans text-2xl text-gray-900 dark:text-white font-bold tracking-tight">
                Timeline
              </h1>

              {sheetData && <DateRangeFilter value={dateFilter} onChange={setDateFilter} />}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              {!sheetData?.is_mock && (
                <>
                  {/* Unhidden vs All Leads Toggle */}
                  {sheetData && (sheetData.hidden_count || 0) > 0 && (
                    <button
                      onClick={() => setIncludeArchived(!includeArchived)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-sans font-semibold transition-all cursor-pointer border ${includeArchived
                          ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 shadow-xs"
                          : "bg-white dark:bg-[#111118] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300"
                        }`}
                      title={includeArchived ? "Switch back to viewing only unhidden active leads" : `Include ${sheetData.hidden_count} hidden/archived rows from Google Sheets`}
                    >
                      {includeArchived ? (
                        <>
                          <Eye className="w-3.5 h-3.5 text-amber-500" />
                          <span>All Leads ({filteredRows.length})</span>
                        </>
                      ) : (
                        <>
                          <EyeOff className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Active Leads Only ({filteredRows.length})</span>
                          <span className="text-[10px] text-gray-400 font-normal">
                            ({sheetData.hidden_count} hidden)
                          </span>
                        </>
                      )}
                    </button>
                  )}

                  {/* <button
                    onClick={handleAddLead}
                    className="px-3 py-1.5 bg-white dark:bg-[#111118] hover:bg-gray-55 dark:hover:bg-[#1C1C2D] text-gray-700 dark:text-white border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded-lg text-xs font-sans font-semibold transition-all cursor-pointer"
                  >
                    + Add Lead
                  </button> */}

                  {/* <button
                    onClick={handleRefresh}
                    disabled={refreshing}
                    className="p-1.5 bg-white dark:bg-[rgba(255,255,255,0.03)] hover:bg-gray-55 dark:hover:bg-[rgba(255,255,255,0.08)] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-700 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 text-xs font-sans"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin text-emerald-500 dark:text-emerald-400" : ""}`} />
                    Sync Now
                  </button> */}

                  <button
                    onClick={() => setShowAlertPanel(prev => !prev)}
                    className={`relative p-1.5 rounded-lg border transition-all cursor-pointer flex items-center justify-center ${showAlertPanel
                        ? "bg-red-50 border-red-200 text-red-600 dark:bg-red-950/30 dark:border-red-900/40 dark:text-red-400"
                        : "bg-white dark:bg-[rgba(255,255,255,0.03)] hover:bg-gray-50 dark:hover:bg-[rgba(255,255,255,0.08)] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-700 dark:text-white"
                      }`}
                    title="Toggle Due Today Alerts"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    {dueTodayLeads.length > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 text-[9px] font-bold text-white shadow-sm">
                        {dueTodayLeads.length}
                      </span>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Lead Overview: combined across Inbound + Outbound + PR + Government */}
          <DashboardSection title="Lead Overview">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {dashboardOverviewKpis.map((kpi, index) => (
                <MetricCard
                  key={kpi.label}
                  label={kpi.label}
                  value={String(kpi.value)}
                  subtext={kpi.subtext}
                  index={index}
                />
              ))}
            </div>
          </DashboardSection>

          {/* Estimated Revenue: combined across Inbound + Outbound + PR + Government */}
          {dashboardRevenueSheetData && (
            <DashboardSection title="Estimated Revenue">
              <RevenueAnalysisWidget sheetData={dashboardRevenueSheetData} />
            </DashboardSection>
          )}

          {/* Lead Source Breakdown: Inbound (Internal Leads) / Outbound (Active Leads) / PR (PR Leads) / Govt (Tenders) */}
          <DashboardSection title="Lead Source Breakdown">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: "Outbound", tab: "active_leads", count: sourceBreakdown.outbound, dot: "#3B82F6", bar: "#3B82F6", border: "border-blue-200/70 dark:border-blue-900/30", bg: "bg-[#EFF6FF] dark:bg-blue-950/20" },
                { label: "Inbound", tab: "internal_leads", count: sourceBreakdown.inbound, dot: "#10B981", bar: "#10B981", border: "border-emerald-200/70 dark:border-emerald-900/30", bg: "bg-[#F0FDF4] dark:bg-emerald-950/20" },
                { label: "PR", tab: "pr_leads", count: sourceBreakdown.pr, dot: "#D946EF", bar: "#D946EF", border: "border-fuchsia-200/70 dark:border-fuchsia-900/30", bg: "bg-[#FDF4FF] dark:bg-fuchsia-950/20" },
                { label: "Government", tab: "tenders", count: sourceBreakdown.govt, dot: "#F97316", bar: "#F97316", border: "border-orange-200/70 dark:border-orange-900/30", bg: "bg-[#FFF7ED] dark:bg-orange-950/20" },
              ].map((card) => {
                const sourceTotal = sourceBreakdown.inbound + sourceBreakdown.outbound + sourceBreakdown.pr + sourceBreakdown.govt;
                const pct = sourceTotal > 0 ? (card.count / sourceTotal) * 100 : 0;
                return (
                  <Link
                    key={card.label}
                    href={`/dashboard?tab=${card.tab}`}
                    className={`py-2.5 px-3.5 rounded-2xl border ${card.border} ${card.bg} flex flex-col justify-between shadow-xs transition-all min-h-[68px] cursor-pointer hover:shadow-md hover:-translate-y-0.5`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: card.dot }} />
                        <span className="text-xs font-bold text-gray-900 dark:text-gray-100 truncate">{card.label}</span>
                      </div>
                      {/* <span className="text-xs font-mono text-gray-400 dark:text-[#777788] shrink-0">({card.count.toLocaleString("en-IN")})</span> */}
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="text-sm sm:text-base font-bold text-gray-900 dark:text-white font-sans tracking-tight truncate shrink-0">
                        {card.count.toLocaleString("en-IN")} Leads
                      </span>
                      <div className="flex items-center gap-2 flex-1 max-w-[130px]">
                        <div className="w-full bg-gray-200/80 dark:bg-white/10 h-1.5 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{ width: `${pct}%`, backgroundColor: card.bar }}
                          />
                        </div>
                        <span className="text-[10px] text-gray-400 dark:text-[#888899] font-mono shrink-0">
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </DashboardSection>

          {/* Trends: Revenue & Lead by Channel over time */}
          <DashboardSection title="Trends">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <LeadsByChannelWidget data={leadsByChannelData} rangeMonths={leadsByChannelMonths} onRangeMonthsChange={setLeadsByChannelMonths} />
              <LeadsTrendWidget data={leadsTrendData} rangeMonths={leadsTrendMonths} onRangeMonthsChange={setLeadsTrendMonths} />
            </div>
          </DashboardSection>

          {/* Lead CRUD Modal */}
          <LeadFormModal
            isOpen={isLeadModalOpen}
            onClose={() => setIsLeadModalOpen(false)}
            headers={sheetData.headers}
            initialData={selectedLead}
            onSave={handleSaveLead}
            title={modalTitle}
            currentTab={tab}
            mandatoryColumns={summary?.mandatory_columns || []}
            defaultCogPoc={currentUser?.name}
          />
        </div>
      ) : (
        <div className="space-y-6 relative">
          {/* Due Today Alert Box floating in the top right */}
          {dueTodayLeads.length > 0 && showAlertPanel && (
            <div className="fixed top-52 md:top-36 xl:top-20 right-6 z-50 w-80 bg-red-50/95 dark:bg-[#1E0D10]/95 border border-red-200 dark:border-red-900/50 rounded-2xl border-l-4 border-l-red-500 p-4 shadow-2xl animate-fade-in transition-all flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                  </div>
                  <span className="text-xs font-semibold text-gray-900 dark:text-white flex items-center gap-1.5 font-sans">
                    <Bell className="w-3.5 h-3.5 text-red-500" />
                    Leads Due Today ({dueTodayLeads.length})
                  </span>
                </div>
                <button
                  onClick={() => setShowAlertPanel(false)}
                  className="p-1 hover:bg-gray-100 dark:hover:bg-white/5 rounded text-gray-400 dark:text-[#555566] hover:text-gray-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                {dueTodayLeads.map((lead, idx) => (
                  <div
                    key={idx}
                    className="p-2 bg-gray-50/50 dark:bg-[#161622] rounded-xl border border-black dark:border-black flex items-center justify-between text-[11px] font-sans"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-gray-900 dark:text-white truncate">
                        {lead["Company"] || lead["Campaign"] || "Unnamed Lead"}
                      </p>
                      <p className="text-[10px] text-gray-400 dark:text-[#888899] truncate">
                        {lead["Name"] ? `Contact: ${lead["Name"]}` : (lead["Stage"] ? `Stage: ${lead["Stage"]}` : "No contact details")}
                      </p>
                    </div>
                    {lead["Value"] && (
                      <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 ml-2 shrink-0 font-mono">
                        {lead["Value"]}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Dashboard Title & Actions */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <h1 className="font-sans text-2xl text-gray-900 dark:text-white font-bold tracking-tight">
                {tab === "tenders"
                  ? "Tender"
                  : tab === "internal_leads"
                    ? "Internal Leads"
                    : tab === "pr_leads"
                      ? "PR Leads"
                      : tab === "data"
                        ? "Data Platform"
                        : tab === "help"
                          ? "Help"
                          : "Active Leads"}
              </h1>

              {sheetData && (
                <DateRangeFilter
                  value={dateFilter}
                  onChange={setDateFilter}
                />
              )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              {!sheetData?.is_mock && (
                <>
                  {/* Unhidden vs All Leads Toggle */}
                  {sheetData && (sheetData.hidden_count || 0) > 0 && (
                    <button
                      onClick={() => setIncludeArchived(!includeArchived)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-sans font-semibold transition-all cursor-pointer border ${includeArchived
                          ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 shadow-xs"
                          : "bg-white dark:bg-[#111118] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300"
                        }`}
                      title={includeArchived ? "Switch back to viewing only unhidden active leads" : `Include ${sheetData.hidden_count} hidden/archived rows from Google Sheets`}
                    >
                      {includeArchived ? (
                        <>
                          <Eye className="w-3.5 h-3.5 text-amber-500" />
                          <span>All Leads ({filteredRows.length})</span>
                        </>
                      ) : (
                        <>
                          <EyeOff className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Active Leads Only ({filteredRows.length})</span>
                          <span className="text-[10px] text-gray-400 font-normal">
                            ({sheetData.hidden_count} hidden)
                          </span>
                        </>
                      )}
                    </button>
                  )}

                  <button
                    onClick={handleAddLead}
                    className="px-3 py-1.5 bg-white dark:bg-[#111118] hover:bg-gray-55 dark:hover:bg-[#1C1C2D] text-gray-700 dark:text-white border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded-lg text-xs font-sans font-semibold transition-all cursor-pointer"
                  >
                    + Add Lead
                  </button>


                  <button
                    onClick={() => {
                      if (requireTableSavesComplete()) handleRefresh();
                    }}
                    disabled={refreshing}
                    className="p-1.5 bg-white dark:bg-[rgba(255,255,255,0.03)] hover:bg-gray-55 dark:hover:bg-[rgba(255,255,255,0.08)] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-700 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 text-xs font-sans"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin text-emerald-500 dark:text-emerald-400" : ""}`} />
                    Sync Now
                  </button>

                  <button
                    onClick={() => setShowAlertPanel(prev => !prev)}
                    className={`relative p-1.5 rounded-lg border transition-all cursor-pointer flex items-center justify-center ${showAlertPanel
                        ? "bg-red-50 border-red-200 text-red-600 dark:bg-red-950/30 dark:border-red-900/40 dark:text-red-400"
                        : "bg-white dark:bg-[rgba(255,255,255,0.03)] hover:bg-gray-50 dark:hover:bg-[rgba(255,255,255,0.08)] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-700 dark:text-white"
                      }`}
                    title="Toggle Due Today Alerts"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    {dueTodayLeads.length > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 text-[9px] font-bold text-white shadow-sm">
                        {dueTodayLeads.length}
                      </span>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
          {/* Top lead counts and table filters */}
          {/* <div className={`grid grid-cols-1 sm:grid-cols-2 ${displayKpis.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-4"} gap-3.5`}> */}
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 ${displayKpis.length === 6
                ? "lg:grid-cols-6"
                : displayKpis.length === 5
                  ? "lg:grid-cols-5"
                  : "lg:grid-cols-4"
              } gap-3.5`}
          >
            {displayKpis.map((kpi, index) => {
              const isSelected = selectedKpiTab === kpi.label;
              return (
                <MetricCard
                  key={kpi.label}
                  label={kpi.label}
                  value={String(kpi.value)}
                  // delta={kpi.delta}
                  subtext={kpi.subtext}
                  index={index}
                  isSelected={isSelected}
                  onClick={() => {
                    setSelectedKpiTab(prev => prev === kpi.label ? "Total Leads" : kpi.label);
                  }}
                />
              );
            })}
          </div>

          {/* Row 2: Revenue Analysis & Pipeline Breakdown (One Straight Line) */}
          {filteredSheetData && (
            <div className="w-full">
              <RevenueAnalysisWidget sheetData={filteredSheetData} />
            </div>
          )}

          {/* Row 3: Campaign Performance Table (Full Width) */}
          <div className="w-full">
            {sheetData && (
              <CRMTable
                headers={sheetData.headers}
                rows={tableRows}
                visibleColumns={summary?.visible_columns || []}
                columnOrder={summary?.column_order || []}
                onSaveConfig={handleSaveTableConfig}
                searchTerm={searchTerm}
                onSearchChange={setSearchTerm}
                onEdit={!sheetData?.is_mock ? handleEditLead : undefined}
                onDelete={!sheetData?.is_mock ? handleDeleteLead : undefined}
                onSaveRowChanges={!sheetData?.is_mock ? handleSaveRowChanges : undefined}
                onSavingChange={handleTableSavingChange}
                isTenderDashboard={isTendersTab}
                currentTab={tab}
                activeKpiFilter={selectedKpiTab}
                onResetKpiFilter={() => setSelectedKpiTab("Total Leads")}
                onOpenAction={handleEditLead}
                currentUser={currentUser}
                requirementOptions={summary?.requirement_options}
                onAddRequirementOption={handleAddRequirementOption}
                prRequirementOptions={summary?.pr_requirement_options}
                onAddPrRequirementOption={handleAddPrRequirementOption}
                categoryOptions={summary?.category_options}
                onAddCategoryOption={handleAddCategoryOption}
                cogPocOptions={summary?.cog_poc_options}
                onAddCogPocOption={handleAddCogPocOption}
              />
            )}
          </div>

          {/* Row 3: Extra Graphs (If any) */}
          {extraGraphs.length > 0 && sheetData && (
            <div className="space-y-4 pt-6 border-t border-[rgba(255,255,255,0.06)]">
              <h3 className="text-xs font-semibold text-white tracking-wide uppercase font-mono text-[#888899]">More Visual Insights</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {extraGraphs.map((g) => (
                  <GraphWidget
                    key={g.id}
                    graph={g}
                    rows={filteredRows}
                    onDelete={handleDeleteGraph}
                    height={200}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Builder Modal */}
          {sheetData && (
            <GraphBuilder
              isOpen={isBuilderOpen}
              onClose={() => setIsBuilderOpen(false)}
              headers={sheetData.headers}
              rows={filteredRows}
              onSave={handleAddGraph}
            />
          )}

          {/* Lead CRUD Modal */}
          {sheetData && (
            <LeadFormModal
              isOpen={isLeadModalOpen}
              onClose={() => setIsLeadModalOpen(false)}
              headers={sheetData.headers}
              initialData={selectedLead}
              onSave={handleSaveLead}
              title={modalTitle}
              currentTab={tab}
              mandatoryColumns={summary?.mandatory_columns || []}
              defaultCogPoc={currentUser?.name}
            />
          )}
        </div>
      )}

      {/* Leads can be edited from several screens, so this window can't belong to any one of them.
          Otherwise, Edit does nothing on the others, and the window opens on the next screen that has it. */}
      <ActionConversationModal
        isInbound={isInternalLeadsTab}
        isOpen={isActionModalOpen}
        onClose={() => setIsActionModalOpen(false)}
        lead={selectedActionLead}
        onSaveLead={async (data) => { await saveLead(data, true); }}
        currentUser={currentUser}
      />
    </DashboardShell>
  );
}

