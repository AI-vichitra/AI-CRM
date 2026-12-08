"use client";

// Shared by every "+ Add New..." dropdown in the CRM (CategorySelect and RequirementMultiSelect in
// CRMTable, StatusSelect in TenderDashboardView, ...) so their add-new flow and floating panel can't
// drift apart between tables.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function useAddNewOption(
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

// Portaled out of a table's clipping overflow containers (overflow-x-auto forces overflow-y to clip
// too, and a card wrapper above that clips again) and positioned from the trigger's own screen
// coordinates. Kept as one hook, not copied, so every add-new popover stays in step.
export function useFloatingPanel<TTrigger extends HTMLElement = HTMLElement>(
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
