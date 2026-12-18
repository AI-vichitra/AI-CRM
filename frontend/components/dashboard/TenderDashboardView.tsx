"use client";

import React, { useState, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { SheetData, GraphConfig } from "../../lib/types";
import { formatDate } from "../../lib/formatDate";
import { GOVT_TENDER_STAGE_OPTIONS } from "../../lib/lead-options";
import { useAddNewOption, useFloatingPanel } from "./useAddNewOption";
// The merge of main (b1c2f04) dropped this import, so every stage or status change failed
import { withChanges } from "../../lib/shown-lead";
// Row 2 (Tender Bid Values by Organization / Stage Distribution) is hidden below, not deleted - this
// import and its one usage are both commented out together so it's easy to bring back.
// import TenderVisualsWidget from "./TenderVisualsWidget";
import { 
  FileText, 
  Plus, 
  Search, 
  Calendar, 
  Building2, 
  XCircle, 
  Clock, 
  AlertTriangle, 
  Edit3, 
  Trash2, 
  MapPin, 
  DollarSign, 
  Tag, 
  RefreshCw,
  Eye,
  X,
  Award,
  Layers,
  FileCheck,
  ExternalLink
} from "lucide-react";
import { toast } from "sonner";

// The base Government/Tender stage pipeline - kept here only for the Add/Edit Tender form and the
// stats/normalization below. The table's own Stage dropdown has admin-managed additions on top of
// this (see stageOptions/onAddStageOption), sourced from the same GOVT_TENDER_STAGE_OPTIONS constant
// the admin's Option Lists panel edits.
export const TENDER_STAGES = GOVT_TENDER_STAGE_OPTIONS;

export type TenderStage = string;

// The table's own Status dropdown (distinct from STATUS_CHOICES below, which is the Add/Edit Tender
// form's field and keeps its own "Active" default - unrelated to this per-row quick edit).
export const TENDER_STATUSES = ["Won", "Lost", "Not Eligible", "Submitted", "Internal Discussion"] as const;

const SUBMITTED_TENDER_STAGES = ["Submitted", "Technical Evaluation", "Financial Evaluation", "Won"];

export const TENDER_TYPES = ["Open", "Limited", "RFP", "RFQ"] as const;

// Same "+ Add New..." pattern as CategorySelect and the Cog POC/Requirement multi-selects (Inbound
// and Outbound's own add-new dropdowns in CRMTable): a popover with a text input, confirmed with a
// second click, rather than a native option that can't collect typed text. presetOptions/onAddOption
// are lifted to the table (see customStatusOptions below) so a status added from one row's "+ Add
// New..." becomes pickable in every row, without changing what any other row currently has selected.
function StatusSelect({
  value,
  disabled,
  presetOptions,
  onAddOption,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  presetOptions: string[];
  onAddOption: (opt: string) => void;
  onChange: (newValue: string) => void;
}) {
  const addNew = useAddNewOption(presetOptions, onAddOption, onChange);
  const { triggerRef, panelRef, panelPos, computePanelPos } = useFloatingPanel<HTMLSelectElement>(
    addNew.isAdding,
    addNew.close
  );

  const effectiveVal = value.trim();
  const matchedOpt = presetOptions.find((o) => o.toLowerCase() === effectiveVal.toLowerCase());
  const selectVal = matchedOpt || effectiveVal;
  const hasCustom = effectiveVal !== "" && !matchedOpt;

  const handleSelectChange = (val: string) => {
    if (val === "__add_new__") {
      computePanelPos();
      addNew.open();
      return;
    }
    onChange(val);
  };

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <select
        ref={triggerRef}
        disabled={disabled}
        value={selectVal}
        onChange={(e) => handleSelectChange(e.target.value)}
        className="w-full min-w-[120px] max-w-[155px] bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all"
      >
        <option value="">-- Status --</option>
        {presetOptions.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
        {hasCustom && <option value={effectiveVal}>{effectiveVal}</option>}
        <option value="__add_new__">+ Add New...</option>
      </select>

      {addNew.isAdding && panelPos && createPortal(
        <>
          <div className="fixed inset-0 z-[100]" onClick={addNew.close} />
          <div
            ref={panelRef}
            className="fixed w-56 bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-xl shadow-2xl z-[101] p-2.5"
            style={{ top: panelPos.top, left: panelPos.left }}
          >
            {addNew.confirmValue ? (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-gray-700 dark:text-gray-300">
                  Set status to <span className="font-semibold text-gray-900 dark:text-white">&ldquo;{addNew.confirmValue}&rdquo;</span>?
                </p>
                {addNew.error && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">Couldn't save the new status. Please try again.</p>
                )}
                <div className="flex items-center gap-1.5 justify-end">
                  <button
                    type="button"
                    onClick={addNew.close}
                    disabled={addNew.isSaving}
                    className="px-2 py-1 text-[10px] font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#1C1C2D] rounded-md cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={addNew.confirm}
                    disabled={addNew.isSaving}
                    className="px-2 py-1 text-[10px] font-bold bg-blue-600 text-white rounded-md cursor-pointer disabled:opacity-50"
                  >
                    {addNew.isSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <input
                  autoFocus
                  type="text"
                  value={addNew.input}
                  onChange={(e) => addNew.setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addNew.startConfirm();
                    }
                    if (e.key === "Escape") addNew.close();
                  }}
                  placeholder="New status..."
                  className="flex-1 px-2 py-1 text-xs bg-gray-50 dark:bg-[#0E0E14] border border-gray-200 dark:border-white/10 rounded-md outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={addNew.startConfirm}
                  className="px-2 py-1 text-[10px] font-bold bg-blue-600 text-white rounded-md cursor-pointer"
                >
                  Add
                </button>
              </div>
            )}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}

// Same "+ Add New..." pattern as StatusSelect above, with Stage copy. presetOptions/onAddOption are
// the admin-managed Govt Tender stage list (see stageOptions/onAddStageOption on
// TenderDashboardView), so a stage added from one row - or from the admin's Option Lists panel -
// becomes pickable in every row without changing what any other row currently has selected.
function StageSelect({
  value,
  disabled,
  presetOptions,
  onAddOption,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  presetOptions: string[];
  onAddOption?: (opt: string) => void | Promise<void>;
  onChange: (newValue: string) => void;
}) {
  const addNew = useAddNewOption(presetOptions, onAddOption, onChange);
  const { triggerRef, panelRef, panelPos, computePanelPos } = useFloatingPanel<HTMLSelectElement>(
    addNew.isAdding,
    addNew.close
  );

  const effectiveVal = value.trim();
  const matchedOpt = presetOptions.find((o) => o.toLowerCase() === effectiveVal.toLowerCase());
  const selectVal = matchedOpt || effectiveVal;
  const hasCustom = effectiveVal !== "" && !matchedOpt;

  const handleSelectChange = (val: string) => {
    if (val === "__add_new__") {
      computePanelPos();
      addNew.open();
      return;
    }
    onChange(val);
  };

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <select
        ref={triggerRef}
        disabled={disabled}
        value={selectVal}
        onChange={(e) => handleSelectChange(e.target.value)}
        className="w-full min-w-[130px] max-w-[175px] bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all"
      >
        {presetOptions.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
        {hasCustom && <option value={effectiveVal}>{effectiveVal}</option>}
        <option value="__add_new__">+ Add New...</option>
      </select>

      {addNew.isAdding && panelPos && createPortal(
        <>
          <div className="fixed inset-0 z-[100]" onClick={addNew.close} />
          <div
            ref={panelRef}
            className="fixed w-56 bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-xl shadow-2xl z-[101] p-2.5"
            style={{ top: panelPos.top, left: panelPos.left }}
          >
            {addNew.confirmValue ? (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-gray-700 dark:text-gray-300">
                  Set stage to <span className="font-semibold text-gray-900 dark:text-white">&ldquo;{addNew.confirmValue}&rdquo;</span>?
                </p>
                {addNew.error && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">Couldn't save the new stage. Please try again.</p>
                )}
                <div className="flex items-center gap-1.5 justify-end">
                  <button
                    type="button"
                    onClick={addNew.close}
                    disabled={addNew.isSaving}
                    className="px-2 py-1 text-[10px] font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#1C1C2D] rounded-md cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={addNew.confirm}
                    disabled={addNew.isSaving}
                    className="px-2 py-1 text-[10px] font-bold bg-blue-600 text-white rounded-md cursor-pointer disabled:opacity-50"
                  >
                    {addNew.isSaving ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <input
                  autoFocus
                  type="text"
                  value={addNew.input}
                  onChange={(e) => addNew.setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addNew.startConfirm();
                    }
                    if (e.key === "Escape") addNew.close();
                  }}
                  placeholder="New stage..."
                  className="flex-1 px-2 py-1 text-xs bg-gray-50 dark:bg-[#0E0E14] border border-gray-200 dark:border-white/10 rounded-md outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={addNew.startConfirm}
                  className="px-2 py-1 text-[10px] font-bold bg-blue-600 text-white rounded-md cursor-pointer"
                >
                  Add
                </button>
              </div>
            )}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}

export interface ProcessedTender extends Record<string, any> {
  _normStage: TenderStage;
  _subDate: Date | null;
  _daysRemaining: number | null;
  _isOverdue: boolean;
  _isDueSoon: boolean;
  _valNum: number;
  _isEligible: boolean;
}

interface TenderDashboardViewProps {
  sheetData: SheetData;
  onRefresh?: () => Promise<void>;
  onSaveLead?: (data: Record<string, any>) => Promise<Record<string, any> | undefined>;
  onDeleteLead?: (lead: Record<string, any>) => Promise<void>;
  refreshing?: boolean;
  // null/undefined => use GOVT_TENDER_STAGE_OPTIONS (no admin override saved yet); a present list,
  // even [], is authoritative - same convention as CRMTable's categoryOptions/onAddCategoryOption.
  stageOptions?: string[] | null;
  onAddStageOption?: (opt: string) => void | Promise<void>;
}

const parseDate = (val: any): Date | null => {
  if (!val) return null;
  const str = String(val).trim();
  if (!str || str === "—" || str.toLowerCase() === "placeholder") return null;

  // Handle Excel/Sheets serial numbers (e.g. 46216)
  const numVal = Number(str);
  if (!isNaN(numVal) && numVal >= 30000 && numVal <= 65000) {
    const utcDate = new Date((numVal - 25569) * 86400 * 1000);
    return new Date(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
  }

  const parts = str.split(/[-/.]/);
  if (parts.length === 3) {
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);
    if (!isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      if (parts[0].length === 4) return new Date(p0, p1 - 1, p2);
      if (parts[2].length === 4) return new Date(p2, p1 - 1, p0);
      if (parts[2].length === 2) return new Date(2000 + p2, p1 - 1, p0);
    }
  }
  const parsed = Date.parse(str);
  return isNaN(parsed) ? null : new Date(parsed);
};

// A Brief Link is text from the sheet. Only a web address becomes a link: a "javascript:" one would run
// in the CRM when clicked, with the signed-in person's access.
const webLink = (raw: unknown): string => {
  const text = String(raw ?? "").trim();
  return /^https?:\/\//i.test(text) ? text : "";
};

// Format Date as DD-MM-YY
const formatDateStr = (d: Date | null): string => {
  if (!d) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
};

// Format Date for HTML date inputs (YYYY-MM-DD)
const formatDateForInput = (val: any): string => {
  const d = parseDate(val);
  if (!d) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
};

const formatCurrency = (val: any): string => {
  if (!val && val !== 0) return "—";
  const clean = String(val).replace(/[^0-9.]/g, "");
  const num = parseFloat(clean);
  if (isNaN(num) || num === 0) return String(val).trim() || "—";
  if (num >= 10000000) {
    return `₹${(num / 10000000).toFixed(2)} Cr`;
  }
  if (num >= 100000) {
    return `₹${(num / 100000).toFixed(2)} L`;
  }
  return `₹${num.toLocaleString("en-IN")}`;
};

const normalizeTenderStage = (rawStage: string): TenderStage => {
  const s = (rawStage || "").trim().toLowerCase();
  if (s.includes("won")) return "Won";
  if (s.includes("lost") || s.includes("dropped") || s.includes("dead")) return "Lost";
  if (s.includes("submitted")) return "Submitted";
  if (s.includes("financial")) return "Financial Evaluation";
  if (s.includes("technical")) return "Technical Evaluation";
  if (s.includes("proposal") && (s.includes("prep") || s.includes("to be sent"))) return "Proposal Preparation";
  if (s.includes("approved")) return "Approved for Bidding";
  if (s.includes("bid decision")) return "Bid Decision Pending";
  if (s.includes("qualification")) return "Qualification Check";
  if (s.includes("review") || s.includes("conversation")) return "Under Review";
  if (s.includes("identified") || s.includes("lead")) return "Tender Identified";
  if (s.includes("proposal sent") || s.includes("portfolio sent")) return "Submitted";
  return "Tender Identified";
};

export default function TenderDashboardView({
  sheetData,
  onRefresh,
  onSaveLead,
  onDeleteLead,
  refreshing = false,
  stageOptions: stageOptionsProp,
  onAddStageOption,
}: TenderDashboardViewProps) {
  const [activeFilterTab, setActiveFilterTab] = useState<"all" | "eligible" | "submitted" | "urgent" | "won" | "lost">("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedStageFilter, setSelectedStageFilter] = useState<string>("All");
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>("All");
  const [includeArchivedTenders, setIncludeArchivedTenders] = useState(false);
  
  const [detailTender, setDetailTender] = useState<Record<string, any> | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingTender, setEditingTender] = useState<Record<string, any> | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | number | null>(null);
  // Statuses added via any row's "+ Add New...", on top of the 5 base options - shared across every
  // row's StatusSelect so adding one in row 1 makes it pickable in row 2, without touching row 2's
  // own selected value.
  const [customStatusOptions, setCustomStatusOptions] = useState<string[]>([]);
  const statusOptions = useMemo(
    () => [...TENDER_STATUSES, ...customStatusOptions],
    [customStatusOptions]
  );
  const handleAddStatusOption = useCallback((opt: string) => {
    setCustomStatusOptions((prev) =>
      prev.some((o) => o.toLowerCase() === opt.toLowerCase()) ? prev : [...prev, opt]
    );
  }, []);
  // Admin-managed, scoped to this tab only (see lib/lead-options.ts and the admin Option Lists
  // panel) - null/undefined (no override saved yet) falls back to the base pipeline, a present list
  // (even []) is authoritative, same convention as CRMTable's categoryOptionsMerged.
  const stageOptions = useMemo(
    () => (stageOptionsProp == null ? GOVT_TENDER_STAGE_OPTIONS : stageOptionsProp),
    [stageOptionsProp]
  );
  const handleAddStageOption = onAddStageOption;

  // Dynamic header matching from Google Sheet
  const headers = sheetData?.headers || [];
  
  const idCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "tender id" || hl.includes("tender id") || hl === "lead id" || hl.includes("ref");
  }) || "Tender ID";

  const clientCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "client" || hl.includes("client") || hl === "organization" || hl.includes("organization") || hl === "company";
  })
    // The "Govt Tender" sheet has no dedicated Organization/Client column — it stores
    // the issuing authority's name under "Tender Name" instead.
    || headers.find(h => h.toLowerCase().trim() === "tender name")
    || "Client";
  const orgCol = clientCol;

  const dateOfEntryCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "date of entry" || hl.includes("date of entry") || hl === "entry date" || hl === "publish date" || hl.includes("publish") || hl === "date";
  }) || "Date of Entry";
  const publishDateCol = dateOfEntryCol;

  const nameCol = headers.find(h => h.toLowerCase().trim() === "requirement")
    || headers.find(h => {
      const hl = h.toLowerCase().trim();
      // Only treat "Tender Name" as the description if it wasn't already claimed
      // above as the organization column (the "Govt Tender" sheet reuses it for that).
      return (hl === "tender name" || hl.includes("tender name") || hl.includes("project")) && h !== clientCol;
    })
    || "Tender Name";

  const linkCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "tender link" || hl.includes("tender link") || hl === "brief link" || hl.includes("brief link") || hl === "link" || hl.includes("link") || hl === "url";
  }) || "";

  const categoryCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "category" || hl.includes("category") || hl === "type of project" || hl.includes("domain") || hl.includes("scope");
  }) || "Category";

  const valueCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "tender value" || hl.includes("tender value") || hl === "revenue estimations" || hl === "value" || hl.includes("amount") || hl.includes("budget");
  }) || "Tender Value";

  const submissionDateCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "submission date" || hl.includes("submission date") || hl === "last submission date" || hl.includes("submission") || hl === "deadline" || hl.includes("due");
  }) || "Submission Date";

  const bidOpeningDateCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "bid opening date" || hl.includes("bid opening") || hl.includes("opening") || hl === "follow up date";
  }) || "Bid Opening Date";

  const statusCol = headers.find(h => {
    const hl = h.toLowerCase().trim();
    return hl === "status" || hl.includes("status") || hl === "lead status" || hl === "tender status";
  }) || "Status";
  // The "Govt Tender" tab used to have no Stage column, so its stage was shown from Status and saved
  // there - overwriting whichever of the two was edited last. The backend now adds this tab its own
  // Stage column the first time a stage is saved (see sheets_service._add_if_missing_for), so Stage
  // and Status are always two distinct columns and never alias each other.
  const stageCol = headers.find(h => h.toLowerCase().trim() === "stage" || h.toLowerCase().includes("stage")) || "Stage";
  const stateCol = headers.find(h => ["state", "location", "region", "city"].some(x => h.toLowerCase().includes(x))) || "State / Location";
  const typeCol = headers.find(h => ["tender type", "type", "lead type"].some(x => h.toLowerCase().includes(x))) || "Tender Type";
  const notesCol = headers.find(h => ["notes / remarks", "notes", "remarks", "last update", "follow-up"].some(x => h.toLowerCase().includes(x))) || "Notes / Remarks";

  // The single source of truth for "eligible": the KPI card and the table tab both read the one
  // _isEligible this computes (see processedTenders below), so their counts can't disagree. Blank
  // Status is undetermined, not rejected, so it counts as eligible.
  const isEligibleTender = useCallback((row: Record<string, any>) => {
    const statusVal = String(row[statusCol] || row["Status"] || row["Lead Status"] || "").trim().toLowerCase();
    return statusVal !== "not eligible";
  }, [statusCol]);

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  // Filter tenders from rows (strictly where Source is 'Tender' and unhidden by default)
  // Every row in the dedicated "Govt Tender" sheet is already a tender — no
  // Source === "Tender" filtering needed here (that only applied when this view
  // was fed the shared "Active Leads" sheet). Just respect the archived toggle.
  const tenderRows = useMemo(() => {
    if (!sheetData?.rows) return [];
    return sheetData.rows.filter(row => includeArchivedTenders || !row._is_hidden);
  }, [sheetData, includeArchivedTenders]);

  // Process tenders with normalized fields, parsed submission dates, and days remaining countdown
  const processedTenders = useMemo<ProcessedTender[]>(() => {
    return tenderRows.map(row => {
      // Stage has its own column now (see stageCol above) and must not be derived from Status - a
      // tender that was never given a stage just starts at the first pipeline step.
      const rawStage = String(row[stageCol] || "Tender Identified");
      const normStage = normalizeTenderStage(rawStage);
      
      const subDate = parseDate(row[submissionDateCol]);
      let daysRemaining: number | null = null;
      let isOverdue = false;
      let isDueSoon = false;

      if (subDate) {
        const compare = new Date(subDate);
        compare.setHours(0, 0, 0, 0);
        const diff = compare.getTime() - today.getTime();
        daysRemaining = Math.round(diff / (1000 * 60 * 60 * 24));
        if (daysRemaining < 0) {
          isOverdue = normStage !== "Won" && normStage !== "Lost" && normStage !== "Submitted";
        } else if (daysRemaining <= 3) {
          isDueSoon = normStage !== "Won" && normStage !== "Lost";
        }
      }

      const rawVal = row[valueCol] || "";
      const valNum = parseFloat(String(rawVal).replace(/[^0-9.]/g, "")) || 0;

      return {
        ...row,
        _normStage: normStage,
        _subDate: subDate,
        _daysRemaining: daysRemaining,
        _isOverdue: isOverdue,
        _isDueSoon: isDueSoon,
        _valNum: valNum,
        _isEligible: isEligibleTender(row),
      };
    });
  }, [tenderRows, stageCol, statusCol, submissionDateCol, valueCol, today, isEligibleTender]);

  const filteredTenders = useMemo(() => {
    return processedTenders.filter(t => {
      const q = searchTerm.toLowerCase().trim();
      const matchesSearch = !q || Object.entries(t).some(([k, val]) => {
        if (k.startsWith("_")) return false;
        return val && String(val).toLowerCase().includes(q);
      });

      const matchesStage = selectedStageFilter === "All" || t._normStage === selectedStageFilter || String(t[stageCol] || "").trim() === selectedStageFilter;
      
      const tenderTypeVal = String(t[typeCol] || "Open").toLowerCase();
      const matchesType = selectedTypeFilter === "All" || tenderTypeVal.includes(selectedTypeFilter.toLowerCase());

      let matchesTab = true;
      if (activeFilterTab === "eligible") {
        matchesTab = t._isEligible;
      } else if (activeFilterTab === "submitted") {
        matchesTab = SUBMITTED_TENDER_STAGES.includes(t._normStage);
      } else if (activeFilterTab === "urgent") {
        matchesTab = t._isDueSoon || t._isOverdue;
      } else if (activeFilterTab === "won") {
        matchesTab = t._normStage === "Won";
      } else if (activeFilterTab === "lost") {
        matchesTab = t._normStage === "Lost";
      }

  //     return matchesSearch && matchesStage && matchesType && matchesTab;
  //   });
  // }, [processedTenders, searchTerm, selectedStageFilter, selectedTypeFilter, activeFilterTab, stageCol, typeCol]);

  return matchesSearch && matchesStage && matchesType && matchesTab;
    }).sort((a, b) => {
      const dateA = parseDate(
        a[dateOfEntryCol] ||
        a["Date of Entry"] ||
        a["Publish Date"] ||
        a["Date"]
      );

      const dateB = parseDate(
        b[dateOfEntryCol] ||
        b["Date of Entry"] ||
        b["Publish Date"] ||
        b["Date"]
      );

      // Latest dates first
      if (dateA && dateB) {
        return dateB.getTime() - dateA.getTime();
      }

      // Missing dates go to the bottom
      if (dateA && !dateB) return -1;
      if (!dateA && dateB) return 1;

      return 0;
    });
}, [
  processedTenders,
  searchTerm,
  selectedStageFilter,
  selectedTypeFilter,
  activeFilterTab,
  stageCol,
  typeCol,
  dateOfEntryCol,
]);
  const stats = useMemo(() => {
    let identified = 0;
    let eligibleCount = 0;
    let eligibleVal = 0;
    let submitted = 0;
    let won = 0;
    let lost = 0;

    processedTenders.forEach(t => {
      identified++;
      const stage = t._normStage;
      if (stage === "Won") {
        won++;
      } else if (stage === "Lost") {
        lost++;
      }
      // Eligibility is a Status question, independent of Stage, so it's counted separately from
      // the won/lost tally above - see isEligibleTender.
      if (t._isEligible) {
        eligibleCount++;
        eligibleVal += t._valNum;
      }

      if (SUBMITTED_TENDER_STAGES.includes(stage)) {
        submitted++;
      }
    });

    const decided = won + lost;
    const winRate = decided > 0 ? Math.round((won / decided) * 100) : 0;

    return {
      identified,
      eligibleCount,
      eligibleVal,
      submitted,
      won,
      lost,
      winRate,
    };
  }, [processedTenders]);



  const handleUpdateStage = async (tender: Record<string, any>, newStage: string) => {
    if (!onSaveLead) return;
    const rowNum = tender["_row_num"];
    if (!rowNum) {
      toast.error("Invalid tender row index");
      return;
    }

    setUpdatingId(rowNum);
    try {
      const updated = withChanges(tender, { [stageCol]: newStage });
      const saved = await onSaveLead(updated);
      toast.success(`Tender stage updated to "${newStage}"`);
      if (detailTender && detailTender._row_num === rowNum) {
        setDetailTender({ ...(saved ?? updated), _normStage: newStage });
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to update stage");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleUpdateStatus = async (tender: Record<string, any>, newStatus: string) => {
    if (!onSaveLead) return;
    const rowNum = tender["_row_num"];
    if (!rowNum) {
      toast.error("Invalid tender row index");
      return;
    }

    setUpdatingId(rowNum);
    try {
      const updated = withChanges(tender, { [statusCol]: newStatus });
      const saved = await onSaveLead(updated);
      toast.success(`Tender status updated to "${newStatus}"`);
      if (detailTender && detailTender._row_num === rowNum) {
        setDetailTender(saved ?? updated);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to update status");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSaveTenderDetails = async (formData: Record<string, any>) => {
    if (!onSaveLead) return;
    try {
      // Only a new tender needs these. On an edit, they'd save values the user didn't change. A tab without
      // these columns doesn't get them, as the server adds a column for a value that has none.
      const newTenderFields = formData._row_num ? {} : Object.fromEntries(Object.entries({
        Source: formData["Source"] || "Tender",
        [typeCol]: formData[typeCol] || formData["Tender Type"] || "Open",
      }).filter(([name]) => headers.includes(name)));
      const saved = await onSaveLead({ ...formData, ...newTenderFields });
      toast.success("Tender saved successfully");
      setIsEditModalOpen(false);
      setIsAddModalOpen(false);
      setEditingTender(null);
      if (detailTender && formData._row_num === detailTender._row_num) {
        setDetailTender(saved ?? formData);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to save tender");
    }
  };

  const handleDeleteTenderClick = async (tender: Record<string, any>) => {
    if (!onDeleteLead) return;
    const name = tender[nameCol] || tender[orgCol] || "this tender";
    const ok = window.confirm(`Permanently delete tender record "${name}" from your CRM and Google Sheet?`);
    if (!ok) return;

    try {
      await onDeleteLead(tender);
      setDetailTender(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete tender");
    }
  };

  return (
    <div className="space-y-6 animate-fade-in font-sans">
      {/* Title & Top Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-500 shadow-xs">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight flex items-center gap-2">
              Tender Management
              <span className="text-xs px-2.5 py-0.5 rounded-full font-mono bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800/40 font-semibold">
                {stats.identified} Tenders
              </span>
            </h1>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Track government bids, RFPs, qualification milestones, submission deadlines, and evaluation outcomes.
            </p>
          </div>

          {/* Every other tab has a Timeline date-range pill here. Tenders are long-cycle and low-volume,
              so this tab is deliberately never date-filtered - this static label says so, in that same
              spot, instead of leaving the absence looking like an oversight. Label only: no filtering logic,
              not a button (no hover/cursor-pointer, nothing opens on click). */}
          <div
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 text-gray-500 dark:text-[#888899] text-xs font-sans font-semibold rounded-lg cursor-default select-none shrink-0"
            title="Tenders aren't date-filtered - this tab always shows every tender, all time."
          >
            <Calendar className="w-3.5 h-3.5 text-gray-400 dark:text-[#888899]" />
            <span>All time</span>
          </div>
        </div>

        {/* Global Toolbar Controls */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {sheetData?.rows?.some(r => r._is_hidden) && (
            <button
              onClick={() => setIncludeArchivedTenders(!includeArchivedTenders)}
              className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer border ${
                includeArchivedTenders
                  ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30"
                  : "bg-white dark:bg-[#161622] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300"
              }`}
              title={includeArchivedTenders ? "Switch back to active unhidden bids only" : "Include archived/hidden tenders from Google Sheet"}
            >
              <Eye className="w-3.5 h-3.5 text-amber-500" />
              <span>{includeArchivedTenders ? "All Tenders" : "Active Bids Only"}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-white/10">
                {tenderRows.length}
              </span>
            </button>
          )}

          {onRefresh && (
            <button
              onClick={onRefresh}
              disabled={refreshing}
              className="p-2 bg-white dark:bg-[#161622] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300 rounded-xl transition-all cursor-pointer shadow-xs"
              title="Refresh tender data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin text-amber-500" : ""}`} />
            </button>
          )}

          <button
            onClick={() => setIsAddModalOpen(true)}
            className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            + New Tender
          </button>
        </div>
      </div>

      {/* Row 1: Executive KPI Cards (5 Tender Metrics) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        {/* KPI 1: Total Tenders Identified */}
        <div 
          onClick={() => setActiveFilterTab("all")}
          className={`p-4 rounded-2xl border transition-all cursor-pointer shadow-sm flex flex-col justify-between ${
            activeFilterTab === "all"
              ? "border-amber-500 bg-amber-50/40 dark:bg-amber-950/20 ring-1 ring-amber-500/50"
              : "border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] hover:border-gray-300"
          }`}
        >
          <div className="flex items-center justify-between text-gray-500 dark:text-[#888899]">
            <span className="text-[10px] font-mono uppercase tracking-wider font-semibold">Total Identified</span>
            <Layers className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2.5">
            <span className="text-2xl font-bold font-mono text-gray-900 dark:text-white tracking-tight">
              {stats.identified}
            </span>
            <p className="text-[11px] text-gray-400 dark:text-[#777788] mt-0.5">
              Registered opportunities
            </p>
          </div>
        </div>

        {/* KPI 2: Eligible Tenders (by Status, not Stage - see isEligibleTender) */}
        <div
          onClick={() => setActiveFilterTab("eligible")}
          className={`p-4 rounded-2xl border transition-all cursor-pointer shadow-sm flex flex-col justify-between ${
            activeFilterTab === "eligible"
              ? "border-blue-500 bg-blue-50/40 dark:bg-blue-950/20 ring-1 ring-blue-500/50"
              : "border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] hover:border-gray-300"
          }`}
        >
          <div className="flex items-center justify-between text-gray-500 dark:text-[#888899]">
            <span className="text-[10px] font-mono uppercase tracking-wider font-semibold">Eligible Tenders</span>
            <Clock className="w-4 h-4 text-blue-500" />
          </div>
          <div className="mt-2.5">
            <span className="text-2xl font-bold font-mono text-blue-600 dark:text-blue-400 tracking-tight">
              {stats.eligibleCount}
            </span>
            <p className="text-[11px] text-gray-400 dark:text-[#777788] mt-0.5 truncate" title={`Eligible Value: ${formatCurrency(stats.eligibleVal)}`}>
              Val: {formatCurrency(stats.eligibleVal)}
            </p>
          </div>
        </div>

        {/* KPI 3: Submitted Tenders */}
        <div 
          onClick={() => setActiveFilterTab("submitted")}
          className={`p-4 rounded-2xl border transition-all cursor-pointer shadow-sm flex flex-col justify-between ${
            activeFilterTab === "submitted"
              ? "border-purple-500 bg-purple-50/40 dark:bg-purple-950/20 ring-1 ring-purple-500/50"
              : "border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] hover:border-gray-300"
          }`}
        >
          <div className="flex items-center justify-between text-gray-500 dark:text-[#888899]">
            <span className="text-[10px] font-mono uppercase tracking-wider font-semibold">Submitted</span>
            <FileCheck className="w-4 h-4 text-purple-500" />
          </div>
          <div className="mt-2.5">
            <span className="text-2xl font-bold font-mono text-purple-600 dark:text-purple-400 tracking-tight">
              {stats.submitted}
            </span>
            <p className="text-[11px] text-gray-400 dark:text-[#777788] mt-0.5">
              Bids under evaluation
            </p>
          </div>
        </div>

        {/* KPI 4: Won Tenders */}
        <div 
          onClick={() => setActiveFilterTab("won")}
          className={`p-4 rounded-2xl border transition-all cursor-pointer shadow-sm flex flex-col justify-between ${
            activeFilterTab === "won"
              ? "border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20 ring-1 ring-emerald-500/50"
              : "border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] hover:border-gray-300"
          }`}
        >
          <div className="flex items-center justify-between text-gray-500 dark:text-[#888899]">
            <span className="text-[10px] font-mono uppercase tracking-wider font-semibold">Won Tenders</span>
            <Award className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2.5">
            <span className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 tracking-tight">
              {stats.won}
            </span>
            <p className="text-[11px] text-gray-400 dark:text-[#777788] mt-0.5 font-mono">
              Win Rate: {stats.winRate}%
            </p>
          </div>
        </div>

        {/* KPI 5: Lost Tenders */}
        <div 
          onClick={() => setActiveFilterTab("lost")}
          className={`p-4 rounded-2xl border transition-all cursor-pointer shadow-sm flex flex-col justify-between ${
            activeFilterTab === "lost"
              ? "border-rose-500 bg-rose-50/40 dark:bg-rose-950/20 ring-1 ring-rose-500/50"
              : "border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] hover:border-gray-300"
          }`}
        >
          <div className="flex items-center justify-between text-gray-500 dark:text-[#888899]">
            <span className="text-[10px] font-mono uppercase tracking-wider font-semibold">Lost Tenders</span>
            <XCircle className="w-4 h-4 text-rose-500" />
          </div>
          <div className="mt-2.5">
            <span className="text-2xl font-bold font-mono text-rose-600 dark:text-rose-400 tracking-tight">
              {stats.lost}
            </span>
            <p className="text-[11px] text-gray-400 dark:text-[#777788] mt-0.5">
              Outbid or disqualified
            </p>
          </div>
        </div>
      </div>

      {/* Row 2: 100% Real Sheet Data Visuals (Tender Bid Values & Stage Breakdown) - hidden per request,
          not deleted. Re-enable by restoring this call and the import at the top of the file. */}
      {/* <TenderVisualsWidget
        tenders={processedTenders}
        orgCol={orgCol}
        nameCol={nameCol}
      /> */}

      {/* Row 3: Master Tenders Table with Urgency, Search, and Filtering */}
      <div className="rounded-2xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111118] p-5 shadow-sm space-y-4">
        {/* Table Filter Tabs & Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 bg-gray-100 dark:bg-[#161622] p-1 rounded-xl border border-gray-200 dark:border-white/10 flex-wrap">
            <button
              onClick={() => { setActiveFilterTab("all"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                activeFilterTab === "all" && selectedStageFilter === "All"
                  ? "bg-white dark:bg-[#1E1E2D] text-gray-900 dark:text-white shadow-xs"
                  : "text-gray-500 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              All Tenders ({stats.identified})
            </button>
            <button
              onClick={() => { setActiveFilterTab("eligible"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                activeFilterTab === "eligible"
                  ? "bg-white dark:bg-[#1E1E2D] text-blue-600 dark:text-blue-400 shadow-xs"
                  : "text-gray-500 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Eligible ({stats.eligibleCount})
            </button>
            <button
              onClick={() => { setActiveFilterTab("submitted"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                activeFilterTab === "submitted"
                  ? "bg-white dark:bg-[#1E1E2D] text-purple-600 dark:text-purple-400 shadow-xs"
                  : "text-gray-500 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Submitted ({stats.submitted})
            </button>
            <button
              onClick={() => { setActiveFilterTab("urgent"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                activeFilterTab === "urgent"
                  ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 shadow-xs"
                  : "text-amber-600 hover:text-amber-700"
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              Due Soon / Alerts
            </button>
            <button
              onClick={() => { setActiveFilterTab("won"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                activeFilterTab === "won"
                  ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 shadow-xs"
                  : "text-emerald-600 hover:text-emerald-700"
              }`}
            >
              Won ({stats.won})
            </button>
            <button
              onClick={() => { setActiveFilterTab("lost"); setSelectedStageFilter("All"); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                activeFilterTab === "lost"
                  ? "bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 shadow-xs"
                  : "text-rose-500 hover:text-rose-600"
              }`}
            >
              Lost ({stats.lost})
            </button>
          </div>

          {/* Search & Type Selectors */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Tender Type Selector */}
            <select
              value={selectedTypeFilter}
              onChange={(e) => setSelectedTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white font-sans outline-none cursor-pointer"
            >
              <option value="All">All Types</option>
              {TENDER_TYPES.map(t => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>

            {/* Search Input */}
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-[#888899]" />
              <input
                type="text"
                placeholder="Search tenders, authority, location..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-4 py-1.5 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white placeholder-gray-400 outline-none focus:border-amber-500 transition-all font-sans"
              />
            </div>
          </div>
        </div>

        {/* Master Tenders Table */}
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-white/10">
          <table className="w-full border-collapse text-left text-xs font-sans">
            <thead>
              <tr className="border-b border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#161622]/40 text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-[#888899]">
                <th className="py-3 px-4 whitespace-nowrap">Tender ID</th>
                <th className="py-3 px-4 whitespace-nowrap">Client</th>
                <th className="py-3 px-4 whitespace-nowrap">Date of Entry</th>
                <th className="py-3 px-4 whitespace-nowrap">Tender Name</th>
                <th className="py-3 px-4 whitespace-nowrap">Category</th>
                <th className="py-3 px-4 whitespace-nowrap">Tender Value</th>
                <th className="py-3 px-4 whitespace-nowrap">Submission Date</th>
                <th className="py-3 px-4 whitespace-nowrap">Bid Opening Date</th>
                <th className="py-3 px-4 whitespace-nowrap">Stage</th>
                <th className="py-3 px-4 whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-white/5">
              {filteredTenders.length > 0 ? (
                filteredTenders.map((tender, idx) => {
                  const rowNum = tender["_row_num"] || tender[idCol];
                  // The sheet has no Tender ID column — show the row number rather
                  // than fabricating an ID that looks like a real reference number.
                  const tenderId = tender[idCol] ? String(tender[idCol]) : "—";
                  const client = String(tender[clientCol] || tender["Client"] || tender["Organization"] || tender["Company"] || "—");
                  const dateOfEntry = tender[dateOfEntryCol] || tender["Date of Entry"] || tender["Publish Date"] || tender["Date"] || "—";
                  // Just nameCol (Requirement, usually) - "Tender Name" is its own CRM column (Client, see
                  // clientCol), so it must not leak in here as a fallback when Requirement is blank.
                  const tenderName = String(tender[nameCol] || "").trim() || "—";
                  const tenderLink = webLink(tender[linkCol]);
                  const category = String(tender[categoryCol] || tender["Category"] || tender["Type of Project"] || "—");
                  const rawVal = tender[valueCol];
                  const submissionDate = tender[submissionDateCol] || tender["Submission Date"] || tender["Last Submission Date"] || tender["Deadline"] || "—";
                  const bidOpeningDate = tender[bidOpeningDateCol] || tender["Bid Opening Date"] || tender["Follow up date"] || "—";
                  // The raw value, not tender._normStage (which coerces free text into one of the
                  // fixed pipeline stages for stats/filtering) - so a custom stage someone typed in
                  // keeps showing as itself here, the same way Status's raw value does.
                  const stage = String(tender[stageCol] || "Tender Identified");
                  const statusVal = String(tender[statusCol] || tender["Status"] || tender["Lead Status"] || "").trim();
                  const daysRemaining = tender._daysRemaining;
                  const isOverdue = tender._isOverdue;
                  const isDueSoon = tender._isDueSoon;
                  const location = String(tender[stateCol] || "");

                  return (
                    <tr
                      key={idx}
                      className={`hover:bg-gray-50/80 dark:hover:bg-white/[0.02] transition-colors ${
                        isOverdue
                          ? "bg-rose-50/20 dark:bg-rose-950/10 border-l-2 border-l-rose-500"
                          : isDueSoon
                          ? "bg-amber-50/20 dark:bg-amber-950/10 border-l-2 border-l-amber-500"
                          : ""
                      }`}
                    >
                      {/* 1. Tender ID */}
                      <td className="py-3 px-4 font-semibold text-gray-900 dark:text-white whitespace-nowrap">
                        {tenderId}
                      </td>

                      {/* 2. Client */}
                      <td className="py-3 px-4 text-gray-700 dark:text-gray-300 max-w-[170px] truncate font-medium" title={client}>
                        {client}
                      </td>

                      {/* 3. Date of Entry */}
                      <td className="py-3 px-4 font-mono text-gray-700 dark:text-gray-300 whitespace-nowrap">
                        {formatDate(dateOfEntry)}
                      </td>

                      {/* 4. Tender Name */}
                      <td className="py-3 px-4 font-bold text-gray-900 dark:text-white max-w-[240px]">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setDetailTender(tender)}
                            className="hover:text-amber-500 transition-colors text-left font-bold cursor-pointer truncate"
                            title="Open Tender Detail Page"
                          >
                            {tenderName}
                          </button>
                          {tenderLink && (
                            <a
                              href={tenderLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-gray-400 hover:text-amber-500 transition-colors shrink-0"
                              title="Open tender source link"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        {location && (
                          <span className="text-[10px] text-gray-400 font-normal flex items-center gap-1 mt-0.5">
                            <MapPin className="w-2.5 h-2.5" />
                            {location}
                          </span>
                        )}
                      </td>

                      {/* 5. Category */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        {category && category !== "—" ? (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-white/5">
                            {category}
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>

                      {/* 6. Tender Value */}
                      <td className="py-3 px-4 font-mono font-bold text-gray-900 dark:text-white whitespace-nowrap">
                        {formatCurrency(rawVal)}
                      </td>

                      {/* 7. Submission Date */}
                      <td className="py-3 px-4 font-mono text-gray-700 dark:text-gray-300 whitespace-nowrap">
                        <div>{formatDate(submissionDate)}</div>
                        {daysRemaining !== null && (
                          daysRemaining < 0 ? (
                            <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 mt-0.5">
                              <AlertTriangle className="w-2 h-2" />
                              Expired
                            </span>
                          ) : daysRemaining <= 3 ? (
                            <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 mt-0.5">
                              <Clock className="w-2 h-2" />
                              {daysRemaining === 0 ? "Due Today" : `${daysRemaining}d left`}
                            </span>
                          ) : null
                        )}
                      </td>

                      {/* 8. Bid Opening Date */}
                      <td className="py-3 px-4 font-mono text-gray-700 dark:text-gray-300 whitespace-nowrap">
                        {formatDate(bidOpeningDate)}
                      </td>

                      {/* 9. Stage */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StageSelect
                          disabled={updatingId === rowNum}
                          value={stage}
                          presetOptions={stageOptions}
                          onAddOption={handleAddStageOption}
                          onChange={(newStage) => handleUpdateStage(tender, newStage)}
                        />
                      </td>

                      {/* 10. Status */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusSelect
                          disabled={updatingId === rowNum}
                          value={statusVal || ""}
                          presetOptions={statusOptions}
                          onAddOption={handleAddStatusOption}
                          onChange={(newStatus) => handleUpdateStatus(tender, newStatus)}
                        />
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-gray-400 dark:text-[#555566] text-xs">
                    No tenders match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ========================================================= */}
      {/* TENDER DETAIL PAGE / MODAL (MANDATORY FIELDS UPON OPENING) */}
      {/* ========================================================= */}
      {detailTender && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in font-sans">
          <div className="bg-white dark:bg-[#111118] border border-gray-200 dark:border-white/10 rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 dark:border-white/5 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-500">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-gray-900 dark:text-white flex items-center gap-2">
                    {detailTender[nameCol] || "Tender Record"}
                    <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300">
                      {detailTender[idCol] || "—"}
                    </span>
                  </h3>
                  <p className="text-xs text-gray-400 dark:text-[#888899] mt-0.5 flex items-center gap-2">
                    Authority: <strong className="text-gray-700 dark:text-gray-200 font-semibold">{detailTender[orgCol] || "Unassigned"}</strong>
                    {webLink(detailTender[linkCol]) && (
                      <a
                        href={webLink(detailTender[linkCol])}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 hover:underline"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Source
                      </a>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const t = detailTender;
                    setDetailTender(null);
                    setEditingTender(t);
                    setIsEditModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-white/5 dark:hover:bg-white/10 text-gray-700 dark:text-gray-300 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Edit
                </button>
                <button
                  onClick={() => setDetailTender(null)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-white/5 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Interactive Stage Stepper */}
              <div className="p-4 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-2">
                <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 font-bold block">
                  Current Tender Stage
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  {TENDER_STAGES.map((stg) => {
                    const isCurrent = detailTender._normStage === stg;
                    return (
                      <button
                        key={stg}
                        onClick={() => handleUpdateStage(detailTender, stg)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-mono transition-all cursor-pointer ${
                          isCurrent
                            ? "bg-amber-600 text-white font-bold shadow-xs ring-2 ring-amber-500/40"
                            : "bg-white dark:bg-[#1E1E2D] border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
                        }`}
                      >
                        {stg}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mandatory Detailed Tender Specifications Grid */}
              <div>
                <h4 className="text-xs font-bold font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] mb-3">
                  Tender Specifications
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                  {/* 1. Client */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Building2 className="w-3 h-3 text-amber-500" />
                      Client
                    </span>
                    <p className="text-xs font-semibold text-gray-900 dark:text-white truncate" title={detailTender[clientCol] || detailTender[orgCol]}>
                      {detailTender[clientCol] || detailTender[orgCol] || <span className="text-gray-400 italic font-normal">Unspecified</span>}
                    </p>
                  </div>

                  {/* 2. Tender Value */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <DollarSign className="w-3 h-3 text-emerald-500" />
                      Tender Value
                    </span>
                    <p className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400">
                      {formatCurrency(detailTender[valueCol])}
                    </p>
                  </div>

                  {/* 3. Category */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Layers className="w-3 h-3 text-blue-500" />
                      Category
                    </span>
                    <p className="text-xs font-semibold text-gray-900 dark:text-white">
                      {detailTender[categoryCol] || <span className="text-gray-400 italic font-normal">—</span>}
                    </p>
                  </div>

                  {/* 4. Date of Entry */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Calendar className="w-3 h-3 text-gray-400" />
                      Date of Entry
                    </span>
                    <p className="text-xs font-mono font-semibold text-gray-900 dark:text-white">
                      {formatDate(detailTender[dateOfEntryCol] || detailTender[publishDateCol])}
                    </p>
                  </div>

                  {/* 5. Submission Date */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Clock className="w-3 h-3 text-rose-500" />
                      Submission Date
                    </span>
                    <p className="text-xs font-mono font-semibold text-rose-600 dark:text-rose-400">
                      {formatDate(detailTender[submissionDateCol])}
                    </p>
                  </div>

                  {/* 6. Bid Opening Date */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Calendar className="w-3 h-3 text-purple-500" />
                      Bid Opening Date
                    </span>
                    <p className="text-xs font-mono font-semibold text-purple-600 dark:text-purple-400">
                      {formatDate(detailTender[bidOpeningDateCol])}
                    </p>
                  </div>

                  {/* 7. Status */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Tag className="w-3 h-3 text-indigo-500" />
                      Status
                    </span>
                    <p className="text-xs font-semibold text-gray-900 dark:text-white">
                      {detailTender[statusCol] || detailTender["Status"] || <span className="text-gray-400 italic font-normal">—</span>}
                    </p>
                  </div>

                  {/* 8. State / Location */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <MapPin className="w-3 h-3 text-amber-500" />
                      State / Location
                    </span>
                    <p className="text-xs font-semibold text-gray-900 dark:text-white">
                      {detailTender[stateCol] || <span className="text-gray-400 italic font-normal">Not specified</span>}
                    </p>
                  </div>

                  {/* 9. Tender Type */}
                  <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/5 space-y-1">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 flex items-center gap-1 font-semibold">
                      <Tag className="w-3 h-3 text-blue-500" />
                      Tender Type
                    </span>
                    <p className="text-xs font-bold font-mono text-blue-600 dark:text-blue-400">
                      {detailTender[typeCol] || "Open"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Notes & Remarks Box */}
              <div className="space-y-1.5">
                <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 font-bold block">
                  Notes / Remarks & Corrigendum Details
                </span>
                <div className="p-4 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/30 text-xs text-amber-900 dark:text-amber-200 leading-relaxed font-sans min-h-[80px]">
                  {detailTender[notesCol] || (
                    <span className="text-gray-400 italic">No notes or corrigendum recorded for this tender.</span>
                  )}
                </div>
              </div>

              {/* All Synced Google Sheet Columns for Reference */}
              <div className="pt-4 border-t border-gray-100 dark:border-white/5 space-y-2">
                <span className="text-[10px] font-mono uppercase tracking-wider text-gray-400 font-bold block">
                  All Record Fields (From Connected Sheet)
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {headers.filter(h => h !== "_row_num").map(h => {
                    const v = detailTender[h];
                    if (!v) return null;
                    return (
                      <div key={h} className="p-2 rounded-lg bg-gray-50/50 dark:bg-white/[0.02] border border-gray-100 dark:border-white/5">
                        <span className="text-[9px] font-mono uppercase text-gray-400 block truncate">{h}</span>
                        <span className="text-[11px] font-semibold text-gray-800 dark:text-gray-200 truncate block">{String(v)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-100 dark:border-white/5 flex items-center justify-between bg-gray-50/50 dark:bg-[#14141C]">
              {onDeleteLead && (
                <button
                  onClick={() => handleDeleteTenderClick(detailTender)}
                  className="px-3.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 border border-rose-200 dark:border-rose-800/40 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Tender
                </button>
              )}
              <button
                onClick={() => setDetailTender(null)}
                className="px-4 py-1.5 rounded-xl border border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/5 text-xs font-semibold transition-all cursor-pointer ml-auto"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* ADD / EDIT TENDER MODAL                                   */}
      {/* ========================================================= */}
      {(isAddModalOpen || isEditModalOpen) && (
        <TenderFormModal
          isOpen={isAddModalOpen || isEditModalOpen}
          initialData={editingTender}
          title={isAddModalOpen ? "Register New Tender" : "Edit Tender Record"}
          onClose={() => {
            setIsAddModalOpen(false);
            setIsEditModalOpen(false);
            setEditingTender(null);
          }}
          onSave={handleSaveTenderDetails}
          columns={headers}
          fieldNames={{
            id: idCol,
            name: nameCol,
            client: clientCol,
            org: clientCol,
            dateOfEntry: dateOfEntryCol,
            publishDate: dateOfEntryCol,
            submissionDate: submissionDateCol,
            bidOpeningDate: bidOpeningDateCol,
            stage: stageCol,
            status: statusCol,
            state: stateCol,
            value: valueCol,
            type: typeCol,
            category: categoryCol,
            notes: notesCol,
          }}
        />
      )}
    </div>
  );
}

// A lead's own value might not be one of a dropdown's choices. Without it, the dropdown would show the first
// choice, and the user would replace a value they can't see.
function OwnValueOption({ value, choices }: { value: string | undefined; choices: readonly string[] }) {
  return value && !choices.includes(value) ? <option value={value}>{value}</option> : null;
}

const STATUS_CHOICES = ["Active", "Hot", "Warm", "Cold", "Pending", "Won", "Lost"];

function TenderFormModal({
  isOpen,
  initialData,
  title,
  onClose,
  onSave,
  columns,
  fieldNames,
}: {
  isOpen: boolean;
  initialData: Record<string, any> | null;
  title: string;
  onClose: () => void;
  onSave: (data: Record<string, any>) => Promise<void>;
  /** The tab's columns. A new tender only starts with values for these. */
  columns: string[];
  fieldNames: Record<string, string>;
}) {
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    if (initialData) {
      setFormData({
        ...initialData,
        [fieldNames.dateOfEntry || fieldNames.publishDate]: formatDateForInput(initialData[fieldNames.dateOfEntry || fieldNames.publishDate]),
        [fieldNames.submissionDate]: formatDateForInput(initialData[fieldNames.submissionDate]),
        [fieldNames.bidOpeningDate]: formatDateForInput(initialData[fieldNames.bidOpeningDate]),
      });
    } else {
      // The server adds a column for a value that has none, so a default the user didn't choose mustn't add one.
      const defaults = {
        [fieldNames.stage]: "Tender Identified",
        [fieldNames.status]: "Active",
        [fieldNames.type]: "Open",
        [fieldNames.dateOfEntry || fieldNames.publishDate]: formatDateForInput(new Date()),
      };
      setFormData(Object.fromEntries(Object.entries(defaults).filter(([name]) => columns.includes(name))));
    }
  // fieldNames is a new object on every parent render, so it can't be a dependency: a re-render during a
  // failed save would refill the form and lose what was typed.
  }, [initialData, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const data = { ...formData };
      if (initialData) {
        // The date inputs can't show text like "TBD", so they show a blank. Don't save that over the text.
        [fieldNames.dateOfEntry || fieldNames.publishDate, fieldNames.submissionDate, fieldNames.bidOpeningDate]
          .filter((field) => formData[field] === formatDateForInput(initialData[field]))
          .forEach((field) => { data[field] = initialData[field]; });
      }
      await onSave(data);
    } finally {
      setSaving(false);
    }
  };

  const handleChange = (field: string, val: any) => {
    setFormData(prev => ({ ...prev, [field]: val }));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in font-sans">
      <div className="bg-white dark:bg-[#111118] border border-gray-200 dark:border-white/10 rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-gray-100 dark:border-white/5 flex items-center justify-between">
          <h3 className="font-bold text-base text-gray-900 dark:text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-amber-500" />
            {title}
          </h3>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* 1. Tender ID */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Tender ID / Reference Number
              </label>
              <input
                type="text"
                placeholder="e.g. GEM/2026/B/12345 or Auto-assigned"
                value={formData[fieldNames.id] || ""}
                onChange={(e) => handleChange(fieldNames.id, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 font-mono"
              />
            </div>

            {/* 2. Client */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Client / Organization Authority *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. NCERT, UNICEF, IIM Jammu..."
                value={formData[fieldNames.client || fieldNames.org] || ""}
                onChange={(e) => {
                  handleChange(fieldNames.client || fieldNames.org, e.target.value);
                  if (fieldNames.org && fieldNames.org !== fieldNames.client) {
                    handleChange(fieldNames.org, e.target.value);
                  }
                }}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* 3. Date of Entry */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Date of Entry
              </label>
              <input
                type="date"
                value={formData[fieldNames.dateOfEntry || fieldNames.publishDate] || ""}
                onChange={(e) => handleChange(fieldNames.dateOfEntry || fieldNames.publishDate, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* 4. Tender Name */}
            <div className="space-y-1.5 md:col-span-2">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Tender Name / Requirement Scope *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Website Revamp & SEO, AI Content Agency..."
                value={formData[fieldNames.name] || ""}
                onChange={(e) => handleChange(fieldNames.name, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* 5. Category */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Category
              </label>
              <input
                type="text"
                placeholder="e.g. Creative, Website, Media, Consulting"
                value={formData[fieldNames.category] || ""}
                onChange={(e) => handleChange(fieldNames.category, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* 6. Tender Value */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Tender Value (₹ INR)
              </label>
              <input
                type="text"
                placeholder="e.g. 25,00,000"
                value={formData[fieldNames.value] || ""}
                onChange={(e) => handleChange(fieldNames.value, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 font-mono"
              />
            </div>

            {/* 7. Submission Date */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Submission Date *
              </label>
              <input
                required
                type="date"
                value={formData[fieldNames.submissionDate] || ""}
                onChange={(e) => handleChange(fieldNames.submissionDate, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 font-mono font-semibold"
              />
            </div>

            {/* 8. Bid Opening Date */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Bid Opening Date
              </label>
              <input
                type="date"
                value={formData[fieldNames.bidOpeningDate] || ""}
                onChange={(e) => handleChange(fieldNames.bidOpeningDate, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* 9. Stage */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Stage (Dropdown) *
              </label>
              <select
                value={formData[fieldNames.stage] || "Tender Identified"}
                onChange={(e) => handleChange(fieldNames.stage, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 cursor-pointer font-mono"
              >
                {TENDER_STAGES.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
                <OwnValueOption value={formData[fieldNames.stage]} choices={TENDER_STAGES} />
              </select>
            </div>

            {/* 10. Status */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Status (Dropdown)
              </label>
              <select
                value={formData[fieldNames.status] || "Active"}
                onChange={(e) => handleChange(fieldNames.status, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 cursor-pointer font-mono"
              >
                <option value="Active">Active</option>
                <option value="Hot">Hot</option>
                <option value="Warm">Warm</option>
                <option value="Cold">Cold</option>
                <option value="Pending">Pending</option>
                <option value="Won">Won</option>
                <option value="Lost">Lost</option>
                <OwnValueOption value={formData[fieldNames.status]} choices={STATUS_CHOICES} />
              </select>
            </div>

            {/* State / Location */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                State / Location
              </label>
              <input
                type="text"
                placeholder="e.g. New Delhi, Mumbai, Pan-India"
                value={formData[fieldNames.state] || ""}
                onChange={(e) => handleChange(fieldNames.state, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500"
              />
            </div>

            {/* Tender Type Dropdown */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Tender Type (Dropdown) *
              </label>
              <select
                value={formData[fieldNames.type] || "Open"}
                onChange={(e) => handleChange(fieldNames.type, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 cursor-pointer font-mono"
              >
                {TENDER_TYPES.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
                <OwnValueOption value={formData[fieldNames.type]} choices={TENDER_TYPES} />
              </select>
            </div>

            {/* Notes / Remarks */}
            <div className="space-y-1.5 md:col-span-2">
              <label className="text-[10px] font-mono uppercase tracking-wider text-gray-500 dark:text-[#888899] font-bold">
                Notes / Remarks & Corrigendum Details
              </label>
              <textarea
                rows={3}
                placeholder="Enter eligibility criteria, pre-bid meeting updates, EMD details, or technical notes..."
                value={formData[fieldNames.notes] || ""}
                onChange={(e) => handleChange(fieldNames.notes, e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-gray-50 dark:bg-[#161622] border border-gray-200 dark:border-white/10 rounded-xl text-gray-900 dark:text-white outline-none focus:border-amber-500 leading-relaxed"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="pt-4 border-t border-gray-100 dark:border-white/5 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5 text-xs font-semibold rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl transition-all shadow-sm cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving Tender..." : "Save Tender"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
