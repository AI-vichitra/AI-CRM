"use client";

import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  SlidersHorizontal,
  ArrowUpDown,
  Edit3,
  Trash2,
  Search,
  X,
  Phone,
  MessageCircle,
  Mail,
  Calendar as CalendarIcon,
  Plus,
  User,
  Clock,
  Check,
  AlertCircle,
} from "lucide-react";
import ColumnManager from "./ColumnManager";
import { api } from "../../lib/api";
import { OWNER_EMAIL_COLUMNS } from "../../lib/owner-email";
import { notesKey } from "../../lib/notes-key";
import { STAGE_OPTIONS, REQUIREMENT_OPTIONS, PR_REQUIREMENT_OPTIONS, COG_POC_OPTIONS, CATEGORY_BASE_OPTIONS } from "../../lib/lead-options";
import { Conversation } from "../../lib/types";
import { formatDate } from "../../lib/formatDate";

interface CRMTableProps {
  headers: string[];
  rows: Record<string, any>[];
  visibleColumns: string[];
  columnOrder: string[];
  onSaveConfig: (visible: string[], order: string[]) => Promise<void>;
  searchTerm?: string;
  onSearchChange?: (val: string) => void;
  onEdit?: (row: Record<string, any>) => void;
  onDelete?: (row: Record<string, any>) => void;
  // Saves every dirty field of one row in a single call - the Save Changes button calls this once
  // per dirty row, not once per field, so editing two fields of one row before saving is one write.
  // Resolves to the lead as saved, so an edit window opened right after shows the server's values.
  onSaveRowChanges?: (row: Record<string, any>, fields: Record<string, string>) => Promise<Record<string, any> | void>;
  // Lets the page gate its own actions (tab switch, date filter, Sync Now, beforeunload) on whether
  // this table currently has unsaved edits - the count is of dirty ROWS, matching the Save button.
  onDirtyCountChange?: (count: number) => void;
  // Changing this discards every unsaved edit.
  discardToken?: number;
  isTenderDashboard?: boolean;
  currentTab?: string;
  activeKpiFilter?: string;
  onResetKpiFilter?: () => void;
  onOpenAction?: (row: Record<string, any>) => void;
  currentUser?: { name?: string; email?: string } | null;
  // null (distinct from undefined only in that both mean "absent" here) and undefined both mean
  // "the config key doesn't exist" -- the presets are used. A present [] is an authoritative empty list.
  requirementOptions?: string[] | null;
  onAddRequirementOption?: (opt: string) => void | Promise<void>;
  prRequirementOptions?: string[] | null;
  onAddPrRequirementOption?: (opt: string) => void | Promise<void>;
  categoryOptions?: string[] | null;
  onAddCategoryOption?: (opt: string) => void | Promise<void>;
  cogPocOptions?: string[] | null;
  onAddCogPocOption?: (opt: string) => void | Promise<void>;
}

const getCampaignIcon = (name: string) => {
  const norm = name.toLowerCase().trim();
  if (norm.includes("roq")) {
    return (
      <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-white shrink-0 shadow-md">
        <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M4 17 L10 11 L14 15 L20 7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    );
  }
  if (norm.includes("website")) {
    return (
      <div className="w-8 h-8 rounded-full bg-pink-500 flex items-center justify-center text-white shrink-0 shadow-md">
        <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M12 2c5.523 0 10 4.477 10 10s-4.477 10-10 10S2 17.523 2 12 6.477 2 12 2z" />
          <circle cx="12" cy="12" r="4" />
        </svg>
      </div>
    );
  }
  if (norm.includes("demo")) {
    return (
      <div className="w-8 h-8 rounded-full bg-amber-500 flex items-center justify-center text-white shrink-0 shadow-md">
        <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M12 2a8 8 0 0 0-8 8c0 5.25 8 12 8 12s8-6.75 8-12a8 8 0 0 0-8-8z" />
          <circle cx="12" cy="10" r="3" />
        </svg>
      </div>
    );
  }
  return (
    <div className="w-8 h-8 rounded-full bg-emerald-500 flex items-center justify-center text-white shrink-0 shadow-md">
      <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
        <path d="M2 12h20" />
      </svg>
    </div>
  );
};

// Helper to parse dates like DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD
const parseDate = (dateVal: any): Date | null => {
  if (!dateVal) return null;
  const dateStr = String(dateVal).trim();
  if (!dateStr || dateStr === "—" || dateStr.toLowerCase() === "placeholder") return null;

  // Handle Excel/Sheets serial numbers (e.g. 46216)
  const numVal = Number(dateStr);
  if (!isNaN(numVal) && numVal >= 30000 && numVal <= 65000) {
    const utcDate = new Date((numVal - 25569) * 86400 * 1000);
    return new Date(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
  }

  const datePart = dateStr.split(/\s+/)[0];
  const parts = datePart.split(/[-/.]/);
  if (parts.length === 3) {
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);

    if (!isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      // YYYY-MM-DD
      if (parts[0].length === 4) {
        return new Date(p0, p1 - 1, p2);
      }
      // DD-MM-YYYY or DD/MM/YYYY
      if (parts[2].length === 4) {
        if (p0 <= 12 && p1 > 12) {
          return new Date(p2, p0 - 1, p1);
        }
        return new Date(p2, p1 - 1, p0);
      }
      // DD-MM-YY or DD/MM/YY
      if (parts[2].length === 2) {
        const yr = p2 < 50 ? 2000 + p2 : 1900 + p2;
        if (p0 <= 12 && p1 > 12) {
          return new Date(yr, p0 - 1, p1);
        }
        return new Date(yr, p1 - 1, p0);
      }
    }
  }
  const parsed = Date.parse(dateStr);
  return isNaN(parsed) ? null : new Date(parsed);
};

// Helper to retrieve or generate a unique Lead ID
const getLeadId = (row: Record<string, any>): string => {
  if (row["Lead ID"]) return String(row["Lead ID"]);
  const rowNum = row._row_num;
  if (!rowNum) return "—";
  return `COG-${1000 + Number(rowNum)}`;
};

// Helper to retrieve row source value
const getRowSource = (row: Record<string, any>): string => {
  for (const [k, v] of Object.entries(row)) {
    const kLower = k.toLowerCase().trim();
    if (
      kLower === "source" || 
      kLower === "sources" || 
      kLower.includes("source") || 
      kLower.includes("lead source") ||
      kLower === "lead type" ||
      kLower.includes("lead type")
    ) {
      const val = String(v || "").trim();
      if (val) return val;
    }
  }
  return "";
};

const getRowVal = (row: Record<string, any>, colName: string): any => {
  if (row[colName] !== undefined && row[colName] !== null && String(row[colName]).trim() !== "") {
    return row[colName];
  }
  if (colName === "Company" && row["Company Name"]) return row["Company Name"];
  if (colName === "Company Name" && row["Company"]) return row["Company"];
  if (colName === "Tender ID" && (row["Tender ID"] || row["Lead ID"])) return row["Tender ID"] || row["Lead ID"];
  if (colName === "Client" && (row["Client"] || row["Organization"] || row["Company"])) return row["Client"] || row["Organization"] || row["Company"];
  if (colName === "Date of Entry" && (row["Date of Entry"] || row["Publish Date"] || row["Date"])) return row["Date of Entry"] || row["Publish Date"] || row["Date"];
  if (colName === "Tender Name" && (row["Tender Name"] || row["Requirement"])) return row["Tender Name"] || row["Requirement"];
  if (colName === "Tender Value" && (row["Tender Value"] || row["Value"] || row["Revenue Estimations"])) return row["Tender Value"] || row["Value"] || row["Revenue Estimations"];
  if (colName === "Submission Date" && (row["Submission Date"] || row["Last Submission Date"] || row["Deadline"])) return row["Submission Date"] || row["Last Submission Date"] || row["Deadline"];
  if (colName === "Bid Opening Date" && (row["Bid Opening Date"] || row["Follow up date"])) return row["Bid Opening Date"] || row["Follow up date"];
  if (colName === "Status" || colName === "Lead") {
    if (row["Status"] && String(row["Status"]).trim()) return row["Status"];
    if (row["Lead"] && String(row["Lead"]).trim()) return row["Lead"];
    if (row["Lead Status"] && String(row["Lead Status"]).trim()) return row["Lead Status"];
  }
  if (colName === "Stage" || colName === "Lead Status") {
    if (row["Stage"] && String(row["Stage"]).trim()) return row["Stage"];
    if (row["Lead Status"] && String(row["Lead Status"]).trim()) return row["Lead Status"];
    if (row["Lead"] && String(row["Lead"]).trim()) return row["Lead"];
  }
  if (colName === "Source" || colName === "Lead Source") {
    if (row["Source"] && String(row["Source"]).trim()) return row["Source"];
    if (row["Lead Source"] && String(row["Lead Source"]).trim()) return row["Lead Source"];
    if (row["Lead Type"] && String(row["Lead Type"]).trim()) return row["Lead Type"];
    if (row["source"] && String(row["source"]).trim()) return row["source"];
  }
  const lower = colName.toLowerCase().trim();
  for (const [k, v] of Object.entries(row)) {
    if (k.toLowerCase().trim() === lower) return v;
  }
  return "";
};

const getRowStatus = (row: Record<string, any>): string => {
  if (row["Status"] && String(row["Status"]).trim()) return String(row["Status"]).trim();
  if (row["Lead"] && String(row["Lead"]).trim()) return String(row["Lead"]).trim();
  if (row["Lead Status"] && String(row["Lead Status"]).trim()) return String(row["Lead Status"]).trim();
  for (const [k, v] of Object.entries(row)) {
    const kLower = k.toLowerCase().trim();
    if (kLower === "status" || kLower === "lead") {
      const val = String(v || "").trim();
      if (val) return val;
    }
  }
  return "";
};

export default function CRMTable({
  headers,
  rows,
  visibleColumns,
  columnOrder,
  onSaveConfig,
  searchTerm,
  onSearchChange,
  onEdit,
  onDelete,
  onSaveRowChanges,
  onDirtyCountChange,
  discardToken,
  isTenderDashboard,
  currentTab,
  activeKpiFilter,
  onResetKpiFilter,
  onOpenAction,
  currentUser,
  requirementOptions,
  onAddRequirementOption,
  prRequirementOptions,
  onAddPrRequirementOption,
  categoryOptions,
  onAddCategoryOption,
  cogPocOptions,
  onAddCogPocOption,
}: CRMTableProps) {
  const [localSearchTerm, setLocalSearchTerm] = useState("");
  const [isManagerOpen, setIsManagerOpen] = useState(false);

  // Dropdown edits (Stage, Status, Category, Requirement, Cog POC) are local-only until Save Changes
  // is clicked - nothing is written to the sheet on every click. Keyed by field, not row index, so a
  // re-sort or filter change can never misapply an edit to the wrong row: every sheet tab numbers its
  // own rows, so a row number alone can match leads on several tabs - both are needed in the key.
  const [dirty, setDirty] = useState<Record<string, { row: Record<string, any>; col: string; value: string }>>({});
  // Keyed by row, not field: a save is one call per row (see onSaveRowChanges), so success/failure is
  // row-grained too.
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [isSavingAll, setIsSavingAll] = useState(false);
  // Fields whose save is running. Until it lands, the row still holds the old value, so choosing that
  // value again is a real change, not a return to what's saved.
  const savingKeys = useRef(new Set<string>());

  const getFieldKey = (row: Record<string, any>, col: string) => `${row._sheet_tab}_${row._row_num}_${col}`;
  const getRowKey = (row: Record<string, any>) => `${row._sheet_tab}_${row._row_num}`;

  const handleDropdownChange = (row: Record<string, any>, col: string, newValue: string) => {
    const key = getFieldKey(row, col);
    const original = String(getRowVal(row, col) ?? "");
    setDirty(prev => {
      const next = { ...prev };
      if (newValue === original && !savingKeys.current.has(key)) {
        // Back to what's actually saved - nothing left to save for this field.
        delete next[key];
      } else {
        next[key] = { row, col, value: newValue };
      }
      return next;
    });
    // A fresh edit is a fresh attempt - an earlier failed save of this row no longer describes it.
    setRowErrors(prev => {
      const rowKey = getRowKey(row);
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
  };

  const getEffectiveVal = (row: Record<string, any>, col: string) => {
    const key = getFieldKey(row, col);
    if (dirty[key] !== undefined) return dirty[key].value;
    return String(getRowVal(row, col) ?? "");
  };

  // Groups dirty fields by row, since Save writes one row (all of its dirty fields together) per call.
  const dirtyByRow = React.useMemo(() => {
    const map = new Map<string, { row: Record<string, any>; fields: Record<string, string> }>();
    Object.values(dirty).forEach(({ row, col, value }) => {
      const key = getRowKey(row);
      const entry = map.get(key) || { row, fields: {} as Record<string, string> };
      entry.fields[col] = value;
      map.set(key, entry);
    });
    return map;
  }, [dirty]);
  const dirtyRowCount = dirtyByRow.size;

  useEffect(() => {
    onDirtyCountChange?.(dirtyRowCount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyRowCount]);

  // Leaving for a screen without this table drops its edits, and the page must not keep waiting on them.
  const onDirtyCountChangeRef = useRef(onDirtyCountChange);
  useEffect(() => {
    onDirtyCountChangeRef.current = onDirtyCountChange;
  });
  useEffect(() => () => onDirtyCountChangeRef.current?.(0), []);

  // The page bumps this after the user confirms an action (Sync Now, date range, leaving) that discards edits.
  const [seenDiscardToken, setSeenDiscardToken] = useState(discardToken);
  if (discardToken !== seenDiscardToken) {
    setSeenDiscardToken(discardToken);
    setDirty({});
    setRowErrors({});
  }

  // Warns on a hard close/reload - the three other guards (tab switch, date filter, Sync Now) are the
  // page's job, since those actions start outside this table.
  useEffect(() => {
    if (dirtyRowCount === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirtyRowCount]);

  const handleSaveAll = async () => {
    if (!onSaveRowChanges || dirtyByRow.size === 0 || isSavingAll) return;
    setIsSavingAll(true);
    const entries = Array.from(dirtyByRow.entries());
    entries.forEach(([, { row, fields }]) =>
      Object.keys(fields).forEach((col) => savingKeys.current.add(getFieldKey(row, col)))
    );
    const results = await Promise.allSettled(
      entries.map(([, { row, fields }]) => onSaveRowChanges(row, fields))
    );
    savingKeys.current.clear();

    setRowErrors(prev => {
      const next = { ...prev };
      entries.forEach(([rowKey], i) => {
        const result = results[i];
        if (result.status === "fulfilled") delete next[rowKey];
        else next[rowKey] = (result.reason as Error)?.message || "Couldn't save this row.";
      });
      return next;
    });
    // Only the rows that saved clear - a failed row keeps its dirty fields and indicator so it can be retried.
    // A field changed again while the save was running keeps its newer, unsaved value.
    setDirty(prev => {
      const next = { ...prev };
      entries.forEach(([, { row, fields }], i) => {
        if (results[i].status !== "fulfilled") return;
        Object.entries(fields).forEach(([col, sent]) => {
          const key = getFieldKey(row, col);
          if (next[key]?.value === sent) delete next[key];
        });
      });
      return next;
    });
    setIsSavingAll(false);

    const failedCount = results.filter((r) => r.status === "rejected").length;
    const succeededCount = entries.length - failedCount;
    if (failedCount === 0) {
      toast.success(`Saved ${succeededCount} ${succeededCount === 1 ? "lead" : "leads"}`);
    } else if (succeededCount === 0) {
      toast.error(`Couldn't save ${failedCount} ${failedCount === 1 ? "lead" : "leads"} - still pending`);
    } else {
      toast.error(`Saved ${succeededCount}, but ${failedCount} ${failedCount === 1 ? "lead" : "leads"} failed - still pending`);
    }
  };

  const handleDiscardAll = () => {
    // Leads first, matching the Save Changes count; fields only as detail.
    const leads = dirtyByRow.size;
    const fields = Object.keys(dirty).length;
    const detail = fields === leads ? "" : ` (${fields} fields)`;
    if (!window.confirm(`Discard changes to ${leads} ${leads === 1 ? "lead" : "leads"}${detail}?`)) return;
    setDirty({});
    setRowErrors({});
  };

  // A lead with pending table edits opens in the edit window only once they're saved or discarded.
  // Otherwise the window would show the saved values and could save over the pending ones.
  const [blockedOpen, setBlockedOpen] = useState<{ row: Record<string, any>; open: (row: Record<string, any>) => void } | null>(null);
  const [blockedSaving, setBlockedSaving] = useState(false);
  const [blockedError, setBlockedError] = useState<string | null>(null);

  const openEditWindow = (row: Record<string, any>, open: (row: Record<string, any>) => void) => {
    if (!dirtyByRow.has(getRowKey(row))) {
      open(row);
      return;
    }
    setBlockedError(null);
    setBlockedOpen({ row, open });
  };

  const forgetRowEdits = (rowKey: string, sent?: Record<string, string>) => {
    setDirty(prev => Object.fromEntries(Object.entries(prev).filter(([, d]) =>
      getRowKey(d.row) !== rowKey || (sent !== undefined && sent[d.col] !== d.value)
    )));
    setRowErrors(prev => {
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
  };

  const saveBlockedAndOpen = async () => {
    if (!blockedOpen || !onSaveRowChanges) return;
    const { row, open } = blockedOpen;
    const rowKey = getRowKey(row);
    const entry = dirtyByRow.get(rowKey);
    if (entry) {
      setBlockedSaving(true);
      try {
        const saved = await onSaveRowChanges(entry.row, entry.fields);
        forgetRowEdits(rowKey, entry.fields);
        setBlockedOpen(null);
        open(saved || row);
      } catch (err) {
        const message = (err as Error)?.message || "Couldn't save these changes.";
        setBlockedError(message);
        setRowErrors(prev => ({ ...prev, [rowKey]: message }));
      } finally {
        setBlockedSaving(false);
      }
      return;
    }
    setBlockedOpen(null);
    open(row);
  };

  const discardBlockedAndOpen = () => {
    if (!blockedOpen) return;
    forgetRowEdits(getRowKey(blockedOpen.row));
    setBlockedOpen(null);
    blockedOpen.open(blockedOpen.row);
  };

  const isNumericColumn = (colName: string) => {
    const norm = colName.toLowerCase();
    if (norm === "lead id") return false;
    return ["visitors", "contacts", "companies", "leads", "value", "amount", "revenue", "no."].some(x => norm.includes(x));
  };
  const isDateColumn = (colName: string) => {
    const norm = colName.toLowerCase().trim();
    return norm === "date" || norm.includes("date") || norm === "deadline" || norm === "due";
  };
  // Only Date and Cog POC keep the sort control; every other column header is a static label.
  const isSortableColumn = (colName: string) => {
    const norm = colName.toLowerCase().trim();
    return norm === "date" || norm === "cog poc";
  };

  // A present list (even []) is authoritative -- it's what the admin's picker in Settings shows,
  // and an admin who deleted every preset must see none of them come back. Only a genuinely absent
  // list (undefined/null, meaning the config key itself doesn't exist) falls back to the full preset.
  const requirementOptionsMerged = React.useMemo(
    () => (requirementOptions == null ? REQUIREMENT_OPTIONS : requirementOptions),
    [requirementOptions]
  );

  const prRequirementOptionsMerged = React.useMemo(
    () => (prRequirementOptions == null ? PR_REQUIREMENT_OPTIONS : prRequirementOptions),
    [prRequirementOptions]
  );

  // "Category" is a display label only - the sheet column is still "Type of Project", confirmed to
  // already hold the Project/Retainer distinction (see LeadFormModal's Retainer/Project toggle).
  const categoryOptionsMerged = React.useMemo(
    () => (categoryOptions == null ? CATEGORY_BASE_OPTIONS : categoryOptions),
    [categoryOptions]
  );

  const cogPocOptionsMerged = React.useMemo(
    () => (cogPocOptions == null ? COG_POC_OPTIONS : cogPocOptions),
    [cogPocOptions]
  );
  const [sortColumn, setSortColumn] = useState<string | null>("Date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  useEffect(() => {
    setSortColumn("Date");
    setSortDirection("desc");
  }, [currentTab]);

  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);

  // "Type of Project" holds the Project/Retainer distinction. "Lead Type" is an alias for Source
  // (see getRowVal/getRowSource), not a category field, so it must not win this lookup by sheet order.
  const typeColumn = headers.find(h => h.trim().toLowerCase() === "type of project")
    || headers.find(h => h.toLowerCase().includes("type") || h.toLowerCase().includes("channel"));
  const uniqueTypes = typeColumn 
    ? Array.from(new Set(rows.map(r => String(r[typeColumn] || "").trim()).filter(Boolean)))
    : [];
  const [selectedType, setSelectedType] = useState("All");

  const statusColumn = headers.find(h => h.toLowerCase() === "status") || headers.find(h => h.toLowerCase().includes("status")) || "";
  const uniqueStatuses = statusColumn 
    ? Array.from(new Set(rows.map(r => String(r[statusColumn] || "").trim()).filter(Boolean)))
    : [];
  const [selectedStatus, setSelectedStatus] = useState("All");
  const [selectedSource, setSelectedSource] = useState("All");

  const [isTypeDropdownOpen, setIsTypeDropdownOpen] = useState(false);
  const [isStatusDropdownOpen, setIsStatusDropdownOpen] = useState(false);
  const [selectedDetailsRow, setSelectedDetailsRow] = useState<Record<string, any> | null>(null);

  const activeSearch = searchTerm !== undefined ? searchTerm : localSearchTerm;

  useEffect(() => {
    setCurrentPage(1);
  }, [activeSearch, sortColumn, sortDirection, selectedType, selectedStatus, selectedSource]);

  const displayCols = (columnOrder.length > 0 ? columnOrder : [...headers]).filter(
    (col) => col !== "Lead ID" && col.toLowerCase() !== "lead id"
  );
  const activeColsRaw = displayCols.filter((col) => {
    if (visibleColumns.length === 0) return headers.includes(col);
    // Show if it's explicitly visible, or if it's a new column not yet present in columnOrder config
    return (visibleColumns.includes(col) || (headers.includes(col) && !columnOrder.includes(col))) && headers.includes(col);
  });

  headers.forEach((h) => {
    if (h !== "Lead ID" && h.toLowerCase() !== "lead id" && !displayCols.includes(h)) {
      displayCols.push(h);
      activeColsRaw.push(h);
    }
  });

  const cleanedCols = activeColsRaw.filter((col) => col !== "Lead ID" && col.toLowerCase() !== "lead id");
  let activeCols = cleanedCols.includes("Date")
    ? ["Date", ...cleanedCols.filter((col) => col !== "Date")]
    : cleanedCols;
  
  // Check if we are on Active Leads tab (default tab in dashboard), Internal Leads tab, or PR Leads tab
  const isActiveLeadsTab = !isTenderDashboard && (currentTab === "active_leads" || currentTab === "dashboard" || !currentTab);
  const isInternalLeadsTab = currentTab === "internal_leads";
  const isPrLeadsTab = currentTab === "pr_leads";

  if (isActiveLeadsTab || isInternalLeadsTab || isPrLeadsTab) {
    // Strictly display ONLY the requested columns in this exact order with Date first:
    // Date, Company Name, Requirement, Source, Stage, Status, Category (Type of Project), Cog POC
    activeCols = ["Date", "Company", "Requirement", "Source", "Stage", "Status", "Type of Project", "Cog POC"];
  } else if (isTenderDashboard) {
    // For Tender Dashboard (Government tab), strictly display the 10 requested columns
    activeCols = [
      "Tender ID",
      "Client",
      "Date of Entry",
      "Tender Name",
      "Category",
      "Tender Value",
      "Submission Date",
      "Bid Opening Date",
      "Stage",
      "Status",
    ];
  }

  const handleSort = (col: string) => {
    const activeCol = sortColumn || (activeCols.find(isDateColumn) || null);
    const activeDir = sortColumn ? sortDirection : "desc";

    if (activeCol === col) {
      setSortColumn(col);
      setSortDirection(activeDir === "asc" ? "desc" : "asc");
    } else {
      setSortColumn(col);
      setSortDirection(isDateColumn(col) ? "desc" : "asc");
    }
  };

  const filteredRows = rows.filter((row) => {
    const matchesSearch = Object.values(row).some((val) =>
      String(val).toLowerCase().includes(activeSearch.toLowerCase())
    );

    let matchesType = true;
    if (typeColumn && selectedType !== "All") {
      matchesType = String(row[typeColumn] || "").trim() === selectedType;
    }

    let matchesStatus = true;
    if (selectedStatus !== "All") {
      const rowSt = getRowStatus(row).toLowerCase().trim();
      const targetSt = selectedStatus.toLowerCase().trim();
      matchesStatus = rowSt === targetSt || rowSt.includes(targetSt);
    }

    let matchesSource = true;
    if (selectedSource !== "All") {
      const rowSrc = getRowSource(row).toLowerCase().trim();
      const targetSrc = selectedSource.toLowerCase().trim();
      matchesSource = rowSrc === targetSrc || rowSrc.includes(targetSrc);
    }

    return matchesSearch && matchesType && matchesStatus && matchesSource;
  });

  const sortedRows = [...filteredRows];
  const effectiveSortCol = sortColumn || (activeCols.find(isDateColumn) || null);
  const effectiveSortDir = sortColumn ? sortDirection : "desc";

  if (effectiveSortCol) {
    sortedRows.sort((a, b) => {
      let valA = getRowVal(a, effectiveSortCol) ?? "";
      let valB = getRowVal(b, effectiveSortCol) ?? "";

      if (isDateColumn(effectiveSortCol)) {
        const dateA = parseDate(valA);
        const dateB = parseDate(valB);

        if (dateA && dateB) {
          const diff = dateA.getTime() - dateB.getTime();
          return effectiveSortDir === "asc" ? diff : -diff;
        }
        if (dateA && !dateB) return -1;
        if (!dateA && dateB) return 1;
        return 0;
      }

      const numA = parseFloat(String(valA).replace(/[^0-9.-]/g, ""));
      const numB = parseFloat(String(valB).replace(/[^0-9.-]/g, ""));
      
      if (!isNaN(numA) && !isNaN(numB)) {
        return effectiveSortDir === "asc" ? numA - numB : numB - numA;
      }
      
      return effectiveSortDir === "asc" 
        ? String(valA).localeCompare(String(valB)) 
        : String(valB).localeCompare(String(valA));
    });
  }

  const indexOfLastRow = currentPage * rowsPerPage;
  const indexOfFirstRow = indexOfLastRow - rowsPerPage;
  const currentRows = sortedRows.slice(indexOfFirstRow, indexOfLastRow);
  const totalPages = Math.ceil(sortedRows.length / rowsPerPage);

  return (
    <div className="rounded-2xl border border-gray-200 dark:border-[rgba(255,255,255,0.06)] bg-white dark:bg-[#111118] overflow-hidden shadow-xl transition-colors duration-150">
      {/* Table Action Bar */}
      <div className="px-5 py-4 border-b border-gray-100 dark:border-[rgba(255,255,255,0.05)] flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Left: Section Title */}
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          <h3 className="text-xl font-bold text-gray-900 dark:text-white font-sans tracking-tight">
            Campaign Performance
          </h3>
          {activeKpiFilter && activeKpiFilter !== "Total Leads" && (
            <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <span>Showing: <strong>{activeKpiFilter}</strong> ({rows.length} {rows.length === 1 ? "lead" : "leads"})</span>
              {onResetKpiFilter && (
                <button
                  type="button"
                  onClick={onResetKpiFilter}
                  className="ml-1 p-0.5 hover:bg-emerald-200/60 dark:hover:bg-emerald-800/60 rounded-full cursor-pointer transition-colors inline-flex items-center justify-center"
                  title="Clear filter and show all leads"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
          {(selectedSource !== "All" || selectedStatus !== "All" || selectedType !== "All") && (
            <button
              type="button"
              onClick={() => {
                setSelectedSource("All");
                setSelectedStatus("All");
                setSelectedType("All");
              }}
              className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-md bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition-colors cursor-pointer border border-rose-200 dark:border-rose-900/40"
            >
              Reset All Filters
            </button>
          )}
        </div>

        {/* Right: Controls & Filters */}
        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          {/* Batched save for dropdown edits (Stage/Status/Category/Requirement/Cog POC) */}
          {dirtyRowCount > 0 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSaveAll}
                disabled={isSavingAll || !onSaveRowChanges}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-sans font-semibold rounded-lg transition-colors cursor-pointer shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isSavingAll ? "Saving..." : `Save Changes (${dirtyRowCount})`}
              </button>
              <button
                type="button"
                onClick={handleDiscardAll}
                disabled={isSavingAll}
                className="px-3 py-1.5 bg-white dark:bg-[#161622] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] text-gray-600 dark:text-gray-300 text-xs font-sans font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Discard
              </button>
            </div>
          )}

          {/* Type Filter */}
          {typeColumn && (
            <div className="relative">
              <button
                onClick={() => {
                  setIsTypeDropdownOpen(!isTypeDropdownOpen);
                  setIsStatusDropdownOpen(false);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-[#161622] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] text-gray-700 dark:text-white text-xs font-sans rounded-lg transition-colors cursor-pointer"
              >
                <span className="text-gray-400 dark:text-[#888899]">Category:</span>
                <span className="font-medium text-gray-900 dark:text-white">{selectedType}</span>
                <svg className={`w-3 h-3 text-gray-400 dark:text-[#888899] transition-transform duration-200 ${isTypeDropdownOpen ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {isTypeDropdownOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setIsTypeDropdownOpen(false)} />
                  <div className="absolute right-0 mt-1.5 w-40 bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-xl shadow-2xl z-20 py-1 overflow-hidden">
                    <button
                      onClick={() => {
                        setSelectedType("All");
                        setIsTypeDropdownOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs font-sans hover:bg-gray-50 dark:hover:bg-[#1C1C2D] transition-colors cursor-pointer ${
                        selectedType === "All" ? "text-blue-600 dark:text-blue-400 font-semibold bg-gray-50/50 dark:bg-[#1C1C2D]/50" : "text-gray-700 dark:text-gray-300"
                      }`}
                    >
                      All
                    </button>
                    {uniqueTypes.map(t => (
                      <button
                        key={t}
                        onClick={() => {
                          setSelectedType(t);
                          setIsTypeDropdownOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 text-xs font-sans hover:bg-gray-50 dark:hover:bg-[#1C1C2D] transition-colors cursor-pointer ${
                          selectedType === t ? "text-blue-600 dark:text-blue-400 font-semibold bg-gray-50/50 dark:bg-[#1C1C2D]/50" : "text-gray-700 dark:text-gray-300"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Status Filter */}
          {statusColumn && (
            <div className="relative">
              <button
                onClick={() => {
                  setIsStatusDropdownOpen(!isStatusDropdownOpen);
                  setIsTypeDropdownOpen(false);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-[#161622] hover:bg-gray-50 dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] text-gray-700 dark:text-white text-xs font-sans rounded-lg transition-colors cursor-pointer"
              >
                <span className="text-gray-400 dark:text-[#888899]">Status:</span>
                <span className="font-medium text-gray-900 dark:text-white">{selectedStatus}</span>
                <svg className={`w-3 h-3 text-gray-400 dark:text-[#888899] transition-transform duration-200 ${isStatusDropdownOpen ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {isStatusDropdownOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setIsStatusDropdownOpen(false)} />
                  <div className="absolute right-0 mt-1.5 w-40 bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-xl shadow-2xl z-20 py-1 overflow-hidden">
                    <button
                      onClick={() => {
                        setSelectedStatus("All");
                        setIsStatusDropdownOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs font-sans hover:bg-gray-50 dark:hover:bg-[#1C1C2D] transition-colors cursor-pointer ${
                        selectedStatus === "All" ? "text-blue-600 dark:text-blue-400 font-semibold bg-gray-50/50 dark:bg-[#1C1C2D]/50" : "text-gray-700 dark:text-gray-300"
                      }`}
                    >
                      All
                    </button>
                    {uniqueStatuses.map(s => (
                      <button
                        key={s}
                        onClick={() => {
                          setSelectedStatus(s);
                          setIsStatusDropdownOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 text-xs font-sans hover:bg-gray-50 dark:hover:bg-[#1C1C2D] transition-colors cursor-pointer ${
                          selectedStatus === s ? "text-blue-600 dark:text-blue-400 font-semibold bg-gray-50/50 dark:bg-[#1C1C2D]/50" : "text-gray-700 dark:text-gray-300"
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Search bar inside Table */}
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 dark:text-[#888899]" />
            <input
              type="text"
              placeholder="Search by company or stage..."
              value={activeSearch}
              onChange={(e) => {
                if (onSearchChange) {
                  onSearchChange(e.target.value);
                } else {
                  setLocalSearchTerm(e.target.value);
                }
              }}
              className="w-full pl-9 pr-4 py-1.5 text-xs bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] hover:border-gray-350 dark:hover:border-[rgba(255,255,255,0.15)] focus:border-blue-500 rounded-lg text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-[#555566] transition-all outline-none font-sans"
            />
          </div>

          {/* Configure Columns Trigger (hidden where the columns are fixed, because saved choices can't change them) */}
          {!isActiveLeadsTab && !isInternalLeadsTab && !isPrLeadsTab && (
            <button
              onClick={() => setIsManagerOpen(true)}
              className="p-1.5 bg-white hover:bg-gray-50 dark:bg-[#161622] dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] text-gray-500 dark:text-[#888899] hover:text-gray-900 dark:hover:text-white rounded-lg transition-colors cursor-pointer"
              title="Configure Columns"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Grid Table Container */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#161622]/40 text-[10px] font-sans font-semibold uppercase tracking-wider text-gray-500 dark:text-[#888899]">
              {activeCols.map((col, idx) => {
                const isRight = isNumericColumn(col) && col.toLowerCase() !== "no.";
                const colLabel = col === "Company" ? "Company Name" : col === "Type of Project" ? "Category" : col;
                const isSorted = (effectiveSortCol === col);
                const sortable = isSortableColumn(col);
                return (
                  <th
                    key={`${col}-${idx}`}
                    className={`py-3 px-4 select-none transition-colors ${
                      sortable ? "cursor-pointer hover:bg-gray-150/50 dark:hover:bg-[rgba(255,255,255,0.03)] hover:text-gray-950 dark:hover:text-white" : ""
                    } ${
                      isRight ? "text-right" : "text-left"
                    } ${isSorted ? "text-gray-950 dark:text-white" : ""}`}
                    onClick={sortable ? () => handleSort(col) : undefined}
                  >
                    <div className={`flex items-center gap-1 whitespace-nowrap ${isRight ? "justify-end" : "justify-start"}`}>
                      {colLabel}
                      {sortable && (
                        <ArrowUpDown className={`w-3 h-3 ${isSorted ? "text-emerald-500" : "text-[#555566]"}`} />
                      )}
                    </div>
                  </th>
                );
              })}
              {(onEdit || onDelete) && (
                <th className="py-3 px-4 font-semibold text-center select-none text-[10px] tracking-wider text-gray-500 dark:text-[#888899] w-24">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {currentRows.length > 0 ? (
              currentRows.map((row, rowIdx) => {
                const rowClass = "bg-white dark:bg-[#111118] hover:bg-gray-50/80 dark:hover:bg-[rgba(255,255,255,0.03)]";
                return (
                  <tr 
                    key={rowIdx}
                    className={`border-b border-gray-200/60 dark:border-white/5 last:border-0 transition-colors duration-150 text-xs font-sans text-gray-900 dark:text-gray-100 row-fade-in ${rowClass}`}
                    style={{ animationDelay: `${rowIdx * 30}ms` }}
                  >
                  {activeCols.map((col, idx) => {
                    const cellVal = String(getRowVal(row, col) ?? "");
                    const isNo = col.toLowerCase() === "no.";
                    const isCampaign = col.toLowerCase() === "campaign";
                    const isValue = ["value", "amount", "revenue", "estimations", "deal size"].some(x => col.toLowerCase().includes(x));

                    if (isCampaign) {
                      const parts = cellVal.split("\n");
                      const mainTitle = parts[0];
                      const subtitle = parts[1] || "";
                      return (
                        <td key={`${col}-${idx}`} className="py-3 px-4 text-left">
                          <div className="flex items-center gap-3">
                            {getCampaignIcon(mainTitle)}
                            <div className="flex flex-col">
                              <span className="font-semibold text-gray-900 dark:text-white text-xs">{mainTitle}</span>
                              {subtitle && <span className="text-[10px] text-gray-400 dark:text-[#555566] mt-0.5">{subtitle}</span>}
                            </div>
                          </div>
                        </td>
                      );
                    }

                    const isRight = isNumericColumn(col) && col.toLowerCase() !== "no.";
                    const isDirtyCell = getFieldKey(row, col) in dirty;
                    const rowError = rowErrors[getRowKey(row)];

                    const renderCellContent = () => {
                      if (col.toLowerCase().includes("company")) {
                        return (
                          <div className="flex items-center gap-2 min-w-[180px] max-w-[230px]">
                            <button
                              onClick={() => setSelectedDetailsRow(row)}
                              title={cellVal}
                              className="block w-full truncate font-bold text-gray-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors text-left cursor-pointer"
                            >
                              {cellVal}
                            </button>
                          </div>
                        );
                      }
                      if (isValue) {
                        const cleanVal = cellVal.replace(/[₹$,\s]/g, "");
                        const numericVal = parseFloat(cleanVal);
                        const formatted = !isNaN(numericVal) 
                          ? `₹${numericVal.toLocaleString("en-IN")}`
                          : cellVal;
                        return (
                          <span className="font-semibold text-emerald-600 dark:text-[#3cd395] font-mono">
                            {formatted || "—"}
                          </span>
                        );
                      }
                      
                      const colLower = col.toLowerCase().trim();
                      const isStatus = colLower === "status" || colLower.includes("status");
                      const isStage = colLower === "stage" || colLower.includes("stage");
                      const isType = colLower.includes("type");
                      const isSource = colLower.includes("source");
                      const isDate = colLower.includes("date") || colLower.includes("deadline") || colLower.includes("due");
                      const isRequirement = colLower === "requirement";
                      const isCategory = colLower === "type of project";
                      const isCogPoc = colLower === "cog poc";

                      if (isRequirement) {
                        const effectiveVal = getEffectiveVal(row, col);
                        return (
                          <RequirementMultiSelect
                            value={effectiveVal}
                            // PR Leads has its own list, and "+ Add New" there saves to it only.
                            presetOptions={isPrLeadsTab ? prRequirementOptionsMerged : requirementOptionsMerged}
                            onChange={(newVal) => handleDropdownChange(row, col, newVal)}
                            onAddOption={isPrLeadsTab ? onAddPrRequirementOption : onAddRequirementOption}
                          />
                        );
                      }

                      if (isDate && cellVal.trim() !== "") {
                        return (
                          <span className="font-mono text-gray-700 dark:text-[#dedee5]">
                            {formatDate(cellVal)}
                          </span>
                        );
                      }

                      if (isSource && cellVal.trim() !== "" && cellVal.length <= 25) {
                        return (
                          <span
                            title={cellVal}
                            className="inline-flex items-center max-w-[100px] px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide uppercase bg-white/80 dark:bg-black/40 border border-black/15 dark:border-white/20 shadow-xs truncate"
                          >
                            {cellVal}
                          </span>
                        );
                      }

                      if (isStage) {
                        const effectiveVal = getEffectiveVal(row, col).trim();
                        const matchedOpt = STAGE_OPTIONS.find(o => o.toLowerCase() === effectiveVal.toLowerCase());
                        const selectVal = matchedOpt || effectiveVal;
                        const hasCustom = effectiveVal !== "" && !matchedOpt;

                        return (
                          <select
                            value={selectVal}
                            onChange={(e) => handleDropdownChange(row, col, e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            title={selectVal}
                            className="w-full min-w-[130px] max-w-[155px] truncate bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all"
                          >
                            <option value="">-- Select Stage --</option>
                            {STAGE_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            {hasCustom && (
                              <option value={effectiveVal}>{effectiveVal}</option>
                            )}
                          </select>
                        );
                      }

                      if (isStatus) {
                        const effectiveVal = getEffectiveVal(row, col).trim();
                        const statusOptions = [
                          "Hot",
                          "Warm",
                          "Cold",
                        ];
                        const matchedOpt = statusOptions.find(o => o.toLowerCase() === effectiveVal.toLowerCase());
                        const selectVal = matchedOpt || effectiveVal;
                        const hasCustom = effectiveVal !== "" && !matchedOpt;

                        return (
                          <select
                            value={selectVal}
                            onChange={(e) => handleDropdownChange(row, col, e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full min-w-[120px] max-w-[155px] bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all"
                          >
                            <option value="">-- Select Status --</option>
                            {statusOptions.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            {hasCustom && (
                              <option value={effectiveVal}>{effectiveVal}</option>
                            )}
                          </select>
                        );
                      }
                      
                      if (isCategory) {
                        const effectiveVal = getEffectiveVal(row, col);
                        return (
                          <CategorySelect
                            value={effectiveVal}
                            presetOptions={categoryOptionsMerged}
                            onChange={(newVal) => handleDropdownChange(row, col, newVal)}
                            onAddOption={onAddCategoryOption}
                          />
                        );
                      }

                      if (isCogPoc) {
                        const effectiveVal = getEffectiveVal(row, col);
                        return (
                          <RequirementMultiSelect
                            value={effectiveVal}
                            presetOptions={cogPocOptionsMerged}
                            onChange={(newVal) => handleDropdownChange(row, col, newVal)}
                            onAddOption={onAddCogPocOption}
                            noun="COG POC"
                            // The sheet's existing convention for this column is " + ", not a comma -
                            // read both so values saved before this UI existed still parse correctly.
                            splitPattern={/\s*\+\s*|\s*,\s*/}
                            joinSeparator=" + "
                          />
                        );
                      }

                      if (isType && cellVal.trim() !== "" && cellVal.length <= 20) {
                        const valLower = cellVal.toLowerCase().trim();
                        let badgeClass = "bg-purple-50 text-purple-700 border border-purple-100 dark:bg-purple-500/10 dark:text-purple-400 dark:border-purple-500/20";
                        if (valLower.includes("inbound")) {
                          badgeClass = "bg-indigo-50 text-indigo-700 border border-indigo-100 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/20";
                        }
                        return (
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold leading-none ${badgeClass}`}>
                            {cellVal}
                          </span>
                        );
                      }

                      if (cellVal.length > 25) {
                        return (
                          <span className="block truncate max-w-[220px] text-gray-700 dark:text-[#dedee5] cursor-help" title={cellVal}>
                            {cellVal}
                          </span>
                        );
                      }
                      
                      return cellVal;
                    };

                    return (
                      <td
                        key={`${col}-${idx}`}
                        className={`py-3 px-4 text-xs ${
                          isNo ? "text-gray-400 dark:text-[#555566] font-mono" : "text-gray-800 dark:text-[#dedee5]"
                        } ${
                          isRight ? "text-right" : "text-left"
                        } ${
                          isDirtyCell ? "bg-amber-50 dark:bg-amber-500/10 border-l-2 border-amber-400 dark:border-amber-500" : ""
                        }`}
                        title={isDirtyCell ? "Unsaved change" : undefined}
                      >
                        {/* The control stays the first child either way: wrapping it only when dirty would remount it,
                            dropping focus and closing an open multi-select after its first change. */}
                        {renderCellContent()}
                        {isDirtyCell && rowError && (
                          <span className="mt-1 flex items-center gap-1 text-[10px] text-rose-600 dark:text-rose-400 font-sans font-normal">
                            <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                            <span className="truncate" title={rowError}>{rowError}</span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                  {(onEdit || onDelete) && (
                    <td className="py-3 px-4 text-center">
                      <div className="flex items-center justify-center gap-2">
                        {onEdit && (
                          <button
                            onClick={() => openEditWindow(row, onEdit)}
                            className="p-1 bg-emerald-50 hover:bg-emerald-100 border border-emerald-250 dark:bg-emerald-500/10 dark:border-emerald-500/20 text-emerald-600 hover:text-emerald-500 dark:text-emerald-400 rounded transition-colors cursor-pointer"
                            title="Edit Lead"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {onDelete && (
                          <button
                            onClick={() => onDelete(row)}
                            className="p-1 bg-red-50 hover:bg-red-100 border border-red-250 dark:bg-red-500/10 dark:border-red-500/20 text-rose-600 hover:text-rose-500 dark:text-rose-450 rounded transition-colors cursor-pointer"
                            title="Delete Lead"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={(activeCols.length + ((onEdit || onDelete) ? 1 : 0)) || 1} className="py-12 text-center text-[#555566] text-sm font-sans">
                  No records match your query
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Footer statistics & Pagination controls */}
      <div className="p-4 bg-gray-50/50 dark:bg-[rgba(255,255,255,0.01)] border-t border-gray-100 dark:border-[rgba(255,255,255,0.05)] flex flex-col sm:flex-row items-center justify-between gap-4 text-[11px] text-gray-500 dark:text-[#888899] font-sans">
        <div className="flex items-center gap-4">
          <span>
            Showing {sortedRows.length > 0 ? indexOfFirstRow + 1 : 0} to{" "}
            {Math.min(indexOfLastRow, sortedRows.length)} of {sortedRows.length}{" "}
            entries
          </span>
          {/* <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[10px] uppercase tracking-wider text-gray-400 dark:text-[#555566]">Per Page:</span>
            <select
              value={rowsPerPage}
              onChange={(e) => {
                setRowsPerPage(Number(e.target.value));
                setCurrentPage(1);
              }}
              className="px-1.5 py-0.5 bg-gray-100 dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] rounded text-gray-900 dark:text-white font-sans outline-none cursor-pointer text-[10px]"
            >
              {[5, 8, 12, 20, 50].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div> */}
        </div>

        {totalPages > 1 && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
              disabled={currentPage === 1}
              className="px-2 py-1 rounded bg-gray-100 hover:bg-gray-250 dark:bg-[#161622] dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-900 dark:text-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors text-[10px]"
            >
              Prev
            </button>
            
            {Array.from({ length: totalPages }).map((_, idx) => {
              const pNum = idx + 1;
              if (
                totalPages > 6 &&
                pNum !== 1 &&
                pNum !== totalPages &&
                Math.abs(pNum - currentPage) > 1
              ) {
                if (pNum === 2 && currentPage > 3) {
                  return <span key="ellipsis-start" className="px-1 text-[#555566]">...</span>;
                }
                if (pNum === totalPages - 1 && currentPage < totalPages - 2) {
                  return <span key="ellipsis-end" className="px-1 text-[#555566]">...</span>;
                }
                return null;
              }

              return (
                <button
                  key={pNum}
                  onClick={() => setCurrentPage(pNum)}
                  className={`px-2.5 py-1 rounded border text-[10px] cursor-pointer transition-colors ${
                    currentPage === pNum
                      ? "bg-[#1E3A8A] border-[#1E3A8A] text-white font-bold"
                      : "bg-gray-100 hover:bg-gray-200 dark:bg-[#161622] dark:hover:bg-[#1C1C2D] border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-800 dark:text-white"
                  }`}
                >
                  {pNum}
                </button>
              );
            })}

            <button
              onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
              disabled={currentPage === totalPages}
              className="px-2 py-1 rounded bg-gray-100 hover:bg-gray-250 dark:bg-[#161622] dark:hover:bg-[#1C1C2D] border border-gray-200 dark:border-[rgba(255,255,255,0.06)] text-gray-900 dark:text-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors text-[10px]"
            >
              Next
            </button>
          </div>
        )}
      </div>

      {/* Column Manager Drawer */}
      <ColumnManager
        isOpen={isManagerOpen}
        onClose={() => setIsManagerOpen(false)}
        allHeaders={headers}
        visibleColumns={visibleColumns}
        columnOrder={columnOrder}
        onSave={onSaveConfig}
      />

      {/* Lead Details Modal */}
      {selectedDetailsRow && (
        <LeadDetailsModal
          lead={selectedDetailsRow}
          onClose={() => setSelectedDetailsRow(null)}
          onOpenAction={onOpenAction && ((lead) => openEditWindow(lead, onOpenAction))}
          currentUser={currentUser}
          currentTab={currentTab}
        />
      )}

      {blockedOpen && createPortal(
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pending-edits-title"
            className="w-full max-w-sm bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-2xl shadow-2xl p-5 font-sans"
          >
            {(() => {
              const count = Object.keys(dirtyByRow.get(getRowKey(blockedOpen.row))?.fields || {}).length;
              const name = String(getRowVal(blockedOpen.row, "Company") || "This lead");
              return (
                <>
                  <h4 id="pending-edits-title" className="text-sm font-bold text-gray-900 dark:text-white">
                    {name} has {count} pending {count === 1 ? "change" : "changes"}
                  </h4>
                  <p className="mt-1.5 text-xs text-gray-600 dark:text-gray-300">
                    Save or discard {count === 1 ? "it" : "them"} before opening the edit window, so the window shows what&apos;s saved.
                  </p>
                </>
              );
            })()}
            {blockedError && (
              <p className="mt-2 flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                <AlertCircle className="w-3 h-3 shrink-0" />
                {blockedError}
              </p>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setBlockedOpen(null)}
                disabled={blockedSaving}
                className="px-3 py-1.5 text-xs font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-[#1C1C2D] rounded-lg cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={discardBlockedAndOpen}
                disabled={blockedSaving}
                className="px-3 py-1.5 text-xs font-semibold border border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-[#1C1C2D] rounded-lg cursor-pointer disabled:opacity-50"
              >
                Discard and open
              </button>
              <button
                type="button"
                onClick={saveBlockedAndOpen}
                disabled={blockedSaving || !onSaveRowChanges}
                className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg cursor-pointer disabled:opacity-60"
              >
                {blockedSaving ? "Saving..." : "Save and open"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function LeadDetailsModal({
  lead,
  onClose,
  onOpenAction,
  currentUser,
  currentTab,
}: {
  lead: Record<string, any>;
  onClose: () => void;
  onOpenAction?: (row: Record<string, any>) => void;
  currentUser?: { name?: string; email?: string } | null;
  currentTab?: string;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(false);

  const companyName = getRowVal(lead, "Company") || getRowVal(lead, "Company Name") || "Lead Details";
  const sNo = lead["S. No."] || lead["S. No. "] || lead["No."] || "";
  const rowSource = lead["Lead Source"] || lead["Lead Type"] || getRowSource(lead) || "—";
  const rowStatus = getRowStatus(lead);
  const rawDate = getRowVal(lead, "Date") || "";
  const dateVal = formatDate(rawDate);
  const pocName = lead["POC Name"] || lead["Name"] || "—";
  const contactNo = lead["Contact No."] || lead["Phone"] || "—";
  const emailVal = lead["Email Id"] || lead["Email"] || "—";
  const requirement = getRowVal(lead, "Requirement") || "—";
  const stageVal = getRowVal(lead, "Stage") || "—";
  const cogPoc = getRowVal(lead, "Cog POC") || "—";
  const remarks = lead["Remarks /Updates"] || lead["Last Update"] || "—";
  const messageFromProspect = lead["Message from Prospect"] || "";
  const followUpDateVal = lead["Follow up date"] || lead["Follow-up Date"] || lead["follow up date"] || "";
  const deadlineDateVal = lead["Deadline"] || lead["deadline"] || lead["Due Date"] || lead["Due"] || "";
  const revenueEst =
    lead["Revenue Estimation (In INR) (Oct 26 - Mar 27)"] ||
    lead["Revenue Estimations"] ||
    lead["Revenue Estimation"] ||
    "—";
  const retainerCost =
    lead["Retainer Cost"] ||
    lead["Retainer cost"] ||
    "—";

  useEffect(() => {
    let active = true;
    const leadId = notesKey(lead);
    if (leadId) {
      setLoadingConversations(true);
      api
        .getConversations(leadId, undefined, leadId)
        .then((res) => {
          if (active) setConversations(res || []);
        })
        .catch((err) => {
          console.error("Failed to load conversations in details modal:", err);
        })
        .finally(() => {
          if (active) setLoadingConversations(false);
        });
    }
    return () => {
      active = false;
    };
  }, [lead, companyName]);

  const coreKeys = new Set([
    "Company",
    "Company Name",
    "Lead ID",
    "Source",
    "Lead Source",
    "Sources",
    "Status",
    "Date",
    "POC Name",
    "Name",
    "Contact No.",
    "Phone",
    "Email Id",
    "Email",
    "Requirement",
    "Stage",
    "Cog POC",
    "Remarks /Updates",
    "Last Update",
    "Revenue Estimation (In INR) (Oct 26 - Mar 27)",
    "Revenue Estimations",
    "Revenue Estimation",
    "Retainer Cost",
    "Retainer cost",
    "S. No.",
    "S. No. ",
    "No.",
  ]);
  // The Cog owner's email is never shown.
  OWNER_EMAIL_COLUMNS.forEach((name) => coreKeys.add(name));
  if (messageFromProspect) {
    coreKeys.add("Message from Prospect");
  }
  coreKeys.add("Deadline");
  coreKeys.add("deadline");
  coreKeys.add("Due Date");
  coreKeys.add("Due");
  coreKeys.add("Follow up date");
  coreKeys.add("Follow Up Date");
  coreKeys.add("Follow-up Date");
  coreKeys.add("Follow-up 1");
  coreKeys.add("Follow-up 2");
  coreKeys.add("Intro Call");
  coreKeys.add("Linkedin Ad Link");

  const extraFields = Object.entries(lead).filter(([k, v]) => {
    if (k.startsWith("_")) return false;
    if (coreKeys.has(k)) return false;
    return String(v || "").trim() !== "";
  });

  return (
    <>
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity" onClick={onClose} />
      <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl bg-white dark:bg-[#111118] border border-gray-200 dark:border-white/10 rounded-2xl shadow-2xl z-50 overflow-hidden flex flex-col max-h-[88vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-gray-200 dark:border-white/10 flex items-center justify-between bg-gray-50/50 dark:bg-[#161622]/50">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-500 flex items-center justify-center font-bold text-sm">
              {companyName.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white font-sans">
                  {companyName}
                </h3>
                {sNo && (
                  <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 dark:bg-white/5 dark:text-gray-300 border border-gray-200 dark:border-white/10">
                    S. No. {sNo}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-semibold text-gray-500 dark:text-[#888899]">
                Source / Type: {rowSource}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onOpenAction && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAction(lead);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-gray-900 hover:bg-gray-800 dark:bg-white dark:hover:bg-gray-200 text-white dark:text-gray-900 transition-all cursor-pointer shadow-xs"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Action / Edit Lead</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-white bg-gray-100 hover:bg-gray-200 dark:bg-[#1C1C2D] dark:hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Quick Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-3.5 rounded-xl bg-gray-50 dark:bg-[#161622]/60 border border-gray-100 dark:border-white/5">
            <div>
              <span className="text-[10px] font-mono uppercase text-gray-400 dark:text-[#888899]">Date</span>
              <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5 font-mono" title={rawDate}>
                {dateVal}
              </p>
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase text-gray-400 dark:text-[#888899]">Source / Type</span>
              <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5">
                {rowSource}
              </p>
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase text-gray-400 dark:text-[#888899]">Status</span>
              <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5">
                {rowStatus || "—"}
              </p>
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase text-gray-400 dark:text-[#888899]">Stage</span>
              <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5">
                {stageVal}
              </p>
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase text-gray-400 dark:text-[#888899]">Cog POC</span>
              <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5">
                {cogPoc}
              </p>
            </div>
          </div>

          {/* Key Dates: Follow-up & Deadline */}
          {(followUpDateVal || deadlineDateVal) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-purple-50/40 dark:bg-purple-950/20 border border-purple-200/50 dark:border-purple-800/30">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400 shrink-0">
                  <CalendarIcon className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-[10px] font-mono uppercase text-purple-700 dark:text-purple-300 font-semibold block">
                    Follow-up Date
                  </span>
                  <p className="text-xs font-bold text-gray-900 dark:text-white font-mono mt-0.5">
                    {followUpDateVal ? formatDate(followUpDateVal) : "—"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 shrink-0">
                  <Clock className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-[10px] font-mono uppercase text-red-700 dark:text-red-400 font-semibold block">
                    Deadline Date
                  </span>
                  <p className="text-xs font-bold text-gray-900 dark:text-white font-mono mt-0.5">
                    {deadlineDateVal ? formatDate(deadlineDateVal) : "—"}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Contact Information */}
          <div>
            <h4 className="text-xs font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono mb-2.5">
              Contact Details
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl border border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/[0.02]">
                <span className="text-[10px] text-gray-400 font-mono uppercase">POC Name</span>
                <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5">{pocName}</p>
              </div>
              <div className="p-3 rounded-xl border border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/[0.02]">
                <span className="text-[10px] text-gray-400 font-mono uppercase">Contact No.</span>
                <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5 font-mono">{contactNo}</p>
              </div>
              <div className="p-3 rounded-xl border border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/[0.02]">
                <span className="text-[10px] text-gray-400 font-mono uppercase">Email Id</span>
                <p className="text-xs font-semibold text-gray-900 dark:text-white mt-0.5 break-all">{emailVal}</p>
              </div>
            </div>
          </div>

          {/* Revenue Estimation & Retainer Cost */}
          <div>
            <h4 className="text-xs font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono mb-2.5">
              Commercials & Revenue Estimation
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl border border-emerald-200/60 dark:border-emerald-500/20 bg-emerald-50/40 dark:bg-emerald-500/[0.04]">
                <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-mono uppercase font-semibold">
                  Revenue Estimation
                </span>
                <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-1 font-mono">
                  {revenueEst !== "—" && !String(revenueEst).startsWith("₹") ? `₹${revenueEst}` : revenueEst}
                </p>
              </div>
              <div className="p-3.5 rounded-xl border border-indigo-200/60 dark:border-indigo-500/20 bg-indigo-50/40 dark:bg-indigo-500/[0.04]">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-indigo-700 dark:text-indigo-400 font-mono uppercase font-semibold">
                    Retainer Cost
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300 uppercase tracking-wide">
                    Monthly
                  </span>
                </div>
                <p className="text-sm font-bold text-indigo-700 dark:text-indigo-300 mt-1 font-mono">
                  {(() => {
                    if (retainerCost === "—" || !retainerCost) return "—";
                    const str = String(retainerCost).trim();
                    if (/^\d{4}[-/.]\d{1,2}/.test(str)) return str;
                    return str.startsWith("₹") ? str : `₹${str}`;
                  })()}
                </p>
              </div>
            </div>
          </div>

          {/* Requirement & Remarks */}
          <div className="space-y-3">
            <div>
              <span className="text-[10px] font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono">
                Requirement
              </span>
              <p className="mt-1 p-3 text-xs text-gray-800 dark:text-gray-200 bg-gray-50/60 dark:bg-white/[0.02] border border-gray-100 dark:border-white/5 rounded-xl leading-relaxed whitespace-pre-wrap">
                {requirement}
              </p>
            </div>
            {messageFromProspect && (
              <div>
                <span className="text-[10px] font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono">
                  Message from Prospect
                </span>
                <p className="mt-1 p-3 text-xs text-gray-800 dark:text-gray-200 bg-gray-50/60 dark:bg-white/[0.02] border border-gray-100 dark:border-white/5 rounded-xl leading-relaxed whitespace-pre-wrap">
                  {messageFromProspect}
                </p>
              </div>
            )}
            <div>
              <span className="text-[10px] font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono">
                Remarks / Updates
              </span>
              <p className="mt-1 p-3 text-xs text-gray-800 dark:text-gray-200 bg-gray-50/60 dark:bg-white/[0.02] border border-gray-100 dark:border-white/5 rounded-xl leading-relaxed whitespace-pre-wrap">
                {remarks}
              </p>
            </div>
          </div>

          {/* Conversation Trail / Touchpoint History */}
          <div className="space-y-3 pt-2 border-t border-gray-100 dark:border-white/5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-500" />
                <h4 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider font-mono">
                  Conversation Trail / Touchpoints ({conversations.length})
                </h4>
              </div>
              {onOpenAction && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAction(lead);
                  }}
                  className="text-xs text-blue-600 dark:text-blue-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Log Touchpoint</span>
                </button>
              )}
            </div>

            {loadingConversations ? (
              <div className="p-4 text-center text-xs text-gray-400 font-mono bg-gray-50/50 dark:bg-white/[0.01] rounded-xl border border-gray-100 dark:border-white/5">
                Loading conversation trail...
              </div>
            ) : conversations.length === 0 ? (
              <div className="p-4 text-center rounded-xl border border-dashed border-gray-200 dark:border-white/10 bg-gray-50/30 dark:bg-white/[0.01]">
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  No touchpoints recorded yet for this lead.
                </p>
                {onOpenAction && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAction(lead);
                    }}
                    className="mt-2 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + Record Call or WhatsApp Note
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                {conversations.map((c) => {
                  let Icon = MessageCircle;
                  if (c.conversation_type === "Call") Icon = Phone;
                  else if (c.conversation_type === "Email") Icon = Mail;
                  else if (c.conversation_type === "Meeting") Icon = CalendarIcon;

                  return (
                    <div
                      key={c.id}
                      className="p-3 rounded-xl border border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-white/[0.02] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 font-bold text-[11px] px-2 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 font-mono">
                            <Icon className="w-3 h-3" />
                            {c.conversation_type}
                          </span>
                          <span className="font-mono text-gray-500 dark:text-gray-400 text-[11px]">
                            {c.date}
                          </span>
                        </div>
                        <span className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center gap-1 font-sans">
                          <User className="w-3 h-3 text-gray-400 shrink-0" />
                          Added by <span className="font-semibold text-gray-700 dark:text-gray-300">{c.author || cogPoc || "Cog Team"}</span>
                        </span>
                      </div>
                      <p className="text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap leading-relaxed">
                        {c.message}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Additional Details */}
          {extraFields.length > 0 && (
            <div>
              <h4 className="text-xs font-bold text-gray-400 dark:text-[#888899] uppercase tracking-wider font-mono mb-2.5">
                Additional Sheet Info
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {extraFields.map(([key, val]) => (
                  <div key={key} className="p-2.5 rounded-xl border border-gray-100 dark:border-white/5 bg-gray-50/40 dark:bg-white/[0.01]">
                    <span className="text-[10px] font-mono text-gray-400 uppercase">{key}</span>
                    <p className="text-xs text-gray-800 dark:text-gray-200 mt-0.5 break-words whitespace-pre-wrap">{String(val)}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// Shared by CategorySelect and RequirementMultiSelect's "+ Add New" flow: type a value, confirm it
// writes an org-wide option list, and only treat it as selected once that save actually succeeds.
function useAddNewOption(
  presetOptions: string[],
  onAddOption: ((opt: string) => void | Promise<void>) | undefined,
  onAdded: (opt: string) => void
) {
  const [isAdding, setIsAdding] = useState(false);
  const [input, setInput] = useState("");
  // Set once the trimmed input is validated and non-duplicate: this is what the confirm step adds.
  const [confirmValue, setConfirmValue] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(false);

  const open = () => {
    setInput("");
    setConfirmValue(null);
    setError(false);
    setIsAdding(true);
  };

  const close = () => {
    setIsAdding(false);
    setInput("");
    setConfirmValue(null);
    setError(false);
    setIsSaving(false);
  };

  const startConfirm = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    // Already a known option (preset or custom) - select it rather than adding a near-duplicate.
    const existing = presetOptions.find((o) => o.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      onAdded(existing);
      close();
      return;
    }
    setError(false);
    setConfirmValue(trimmed);
  };

  const confirm = async () => {
    if (!confirmValue) return;
    setIsSaving(true);
    setError(false);
    try {
      if (onAddOption) await onAddOption(confirmValue);
      // Only now, once the org-wide config save has actually succeeded, does the cell adopt it.
      onAdded(confirmValue);
      close();
    } catch {
      setError(true);
      setIsSaving(false);
    }
  };

  return { isAdding, open, close, input, setInput, confirmValue, isSaving, error, startConfirm, confirm };
}

// Shared by CategorySelect's add-new popover and RequirementMultiSelect's whole panel - both are
// portaled out of the table's clipping overflow containers (overflow-x-auto forces overflow-y to
// clip too, and the card wrapper above that clips again) and positioned from the trigger's own
// screen coordinates. Kept as one hook, not copied, so the two can't drift apart.
function useFloatingPanel<TTrigger extends HTMLElement = HTMLElement>(
  isOpen: boolean,
  onEscape: () => void
) {
  const triggerRef = useRef<TTrigger>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const PANEL_WIDTH = 224; // w-56
  const GAP = 4;

  // Flips above the trigger when there isn't room below, and clamps horizontally so the fixed
  // width panel can't run off the right edge. Reuses the panel's last measured size as the best
  // guess before it has rendered at all (e.g. the very first open), then the layout effect below
  // corrects it against the real size once it has.
  const computePanelPos = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const panelRect = panelRef.current?.getBoundingClientRect();
    const panelHeight = panelRect?.height ?? 0;
    const panelWidth = panelRect?.width ?? PANEL_WIDTH;

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const openAbove = panelHeight > 0 && spaceBelow < panelHeight + GAP && spaceAbove > spaceBelow;
    const top = openAbove ? rect.top - panelHeight - GAP : rect.bottom + GAP;

    let left = rect.left;
    if (left + panelWidth > window.innerWidth) {
      left = Math.max(window.innerWidth - panelWidth - GAP, GAP);
    }

    setPanelPos({ top, left });
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleReposition = () => computePanelPos();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onEscape();
    };
    // capture: true because "scroll" doesn't bubble - this is the only way a window listener
    // sees a scroll that happened inside the table's own overflow-x-auto container.
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("keydown", handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Runs after the panel has actually mounted at its real size, so the below/above choice made
  // from the (possibly stale or zero) estimate in computePanelPos's first call gets corrected
  // before paint instead of visibly jumping.
  useLayoutEffect(() => {
    if (!isOpen) return;
    computePanelPos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // The panel's height can keep changing while it's open (an options list growing an "Add New"
  // input, then a confirm step, then an error line), and each of those can flip which side of the
  // trigger it should open on. A ResizeObserver catches every one of those content changes
  // directly, instead of having to list each state flag that happens to affect height.
  useEffect(() => {
    if (!isOpen) return;
    const panelEl = panelRef.current;
    if (!panelEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => computePanelPos());
    observer.observe(panelEl);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  return { triggerRef, panelRef, panelPos, computePanelPos };
}

// A native <select> so Category reads identically to Stage/Status at rest. "+ Add New..." can't
// collect text inside a native option, so picking it opens a small inline popover instead of the
// select itself - same input+button pattern as RequirementMultiSelect's add flow below.
function CategorySelect({
  value,
  presetOptions,
  onChange,
  onAddOption,
}: {
  value: string;
  presetOptions: string[];
  onChange: (newValue: string) => void;
  onAddOption?: (opt: string) => void | Promise<void>;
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
        value={selectVal}
        onChange={(e) => handleSelectChange(e.target.value)}
        className="w-full min-w-[130px] max-w-[175px] bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all"
      >
        <option value="">- Select Category -</option>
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
                  Add <span className="font-semibold text-gray-900 dark:text-white">&ldquo;{addNew.confirmValue}&rdquo;</span> as a new category? This changes the option list for everyone.
                </p>
                {addNew.error && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400">Couldn't save the new category. Please try again.</p>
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
                    {addNew.isSaving ? "Adding..." : "Add"}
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
                  placeholder="New category..."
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

// A Requirement cell can carry more than one value. Selections are read from and written back to
// the same comma-separated Requirement column other code already reads (see getRowVal).
function RequirementMultiSelect({
  value,
  presetOptions,
  onChange,
  onAddOption,
  noun = "requirement",
  splitPattern = /\s*,\s*/,
  joinSeparator = ", ",
}: {
  value: string;
  presetOptions: string[];
  onChange: (newValue: string) => void;
  onAddOption?: (opt: string) => void | Promise<void>;
  // Cog POC reuses this same component: its cells are "A + B", not "A, B", so the parsing and
  // the write-back format are both pluggable instead of hardcoded to commas.
  noun?: string;
  splitPattern?: RegExp;
  joinSeparator?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);

  const selected = value
    ? value.split(splitPattern).map((s) => s.trim()).filter(Boolean)
    : [];
  // A value saved before the option list existed, or added since by someone else, isn't lost -
  // it's kept selected and shown alongside the presets instead of being dropped.
  const customSelected = selected.filter(
    (s) => !presetOptions.some((o) => o.toLowerCase() === s.toLowerCase())
  );

  const commit = (nextSelected: string[]) => onChange(nextSelected.join(joinSeparator));

  const toggle = (opt: string) => {
    const has = selected.some((s) => s.toLowerCase() === opt.toLowerCase());
    commit(has ? selected.filter((s) => s.toLowerCase() !== opt.toLowerCase()) : [...selected, opt]);
  };

  const addNew = useAddNewOption(presetOptions, onAddOption, (opt) => {
    if (!selected.some((s) => s.toLowerCase() === opt.toLowerCase())) commit([...selected, opt]);
  });

  const closeAll = () => {
    setIsOpen(false);
    addNew.close();
  };

  const { triggerRef, panelRef, panelPos, computePanelPos } = useFloatingPanel<HTMLButtonElement>(
    isOpen,
    closeAll
  );

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (!isOpen) computePanelPos();
          setIsOpen((prev) => !prev);
        }}
        className="w-full min-w-[140px] max-w-[190px] flex items-center bg-white dark:bg-[#161622] text-gray-800 dark:text-gray-200 border border-gray-250 dark:border-white/10 rounded-lg pl-2.5 pr-6 py-1 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-xs hover:border-gray-400 dark:hover:border-white/20 transition-all text-left min-h-[26px] relative"
      >
        <span className="block truncate">
          {selected.length > 0 ? (
            selected.join(joinSeparator)
          ) : (
            <span className="text-gray-400 dark:text-[#555566]">-- Select --</span>
          )}
        </span>
        <svg
          className="w-3 h-3 text-gray-400 dark:text-[#888899] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="2.5"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen && panelPos && createPortal(
        <>
          <div className="fixed inset-0 z-[100]" onClick={closeAll} />
          <div
            ref={panelRef}
            className="fixed w-56 bg-white dark:bg-[#161622] border border-gray-200 dark:border-[rgba(255,255,255,0.08)] rounded-xl shadow-2xl z-[101] py-1.5 px-1.5 max-h-72 overflow-y-auto"
            style={{ top: panelPos.top, left: panelPos.left }}
          >
            {presetOptions.map((opt) => {
              const isSelected = selected.some((s) => s.toLowerCase() === opt.toLowerCase());
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => toggle(opt)}
                  className={`w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-lg text-xs font-sans transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 font-semibold"
                      : "text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-[#1C1C2D]"
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                      isSelected ? "bg-blue-600 border-blue-600" : "border-gray-300 dark:border-white/20"
                    }`}
                  >
                    {isSelected && <Check className="w-2.5 h-2.5 text-white stroke-[3]" />}
                  </span>
                  {opt}
                </button>
              );
            })}

            {customSelected.length > 0 && (
              <div className="border-t border-gray-100 dark:border-white/5 mt-1 pt-1">
                {customSelected.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => toggle(opt)}
                    className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-lg text-xs font-sans bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 font-semibold cursor-pointer"
                  >
                    <span className="w-3.5 h-3.5 rounded border border-blue-600 bg-blue-600 flex items-center justify-center shrink-0">
                      <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
                    </span>
                    {opt}
                  </button>
                ))}
              </div>
            )}

            <div className="border-t border-gray-100 dark:border-white/5 mt-1 pt-1">
              {addNew.isAdding ? (
                addNew.confirmValue ? (
                  <div className="flex flex-col gap-2 px-1 py-1">
                    <p className="text-xs text-gray-700 dark:text-gray-300">
                      Add <span className="font-semibold text-gray-900 dark:text-white">&ldquo;{addNew.confirmValue}&rdquo;</span> as a new {noun}? This changes the option list for everyone.
                    </p>
                    {addNew.error && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400">Couldn't save the new {noun}. Please try again.</p>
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
                        {addNew.isSaving ? "Adding..." : "Add"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 px-1">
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
                        if (e.key === "Escape") {
                          // Cancel just the add-form, not the whole panel - stop it reaching the
                          // window-level Escape handler that closes the panel itself.
                          e.stopPropagation();
                          addNew.close();
                        }
                      }}
                      placeholder={`New ${noun}...`}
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
                )
              ) : (
                <button
                  type="button"
                  onClick={addNew.open}
                  className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-lg text-xs font-sans text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 cursor-pointer font-semibold"
                >
                  <Plus className="w-3 h-3" />
                  Add New
                </button>
              )}
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
