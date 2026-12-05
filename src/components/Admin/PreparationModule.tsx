"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  Edit3,
  History,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Settings2,
  ShieldAlert,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import {
  ALL_PREPARATION_UNITS,
  PreparationAuditLog,
  PreparationCategory,
  PreparationItem,
  PreparationPermissions,
  PreparationRegister,
  PreparationRegisterEntry,
  PreparationUnit,
  calculatePrepClosing,
  canConvertPrepUnit,
  convertPrepQty,
  isEntryComplete,
} from "@/types/preparation";

interface PreparationModuleProps {
  selectedDate: string;
  onDateChange: (date: string) => void;
}

type PrepSubView = "register" | "history" | "master" | "audit";

export default function PreparationModule({
  selectedDate,
  onDateChange,
}: PreparationModuleProps) {
  const [subView, setSubView] = useState<PrepSubView>("register");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [closingDay, setClosingDay] = useState(false);

  const [register, setRegister] = useState<PreparationRegister | null>(null);
  const [categories, setCategories] = useState<PreparationCategory[]>([]);
  const [items, setItems] = useState<PreparationItem[]>([]);
  const [entries, setEntries] = useState<PreparationRegisterEntry[]>([]);
  const [previousClosedDate, setPreviousClosedDate] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<PreparationPermissions>({
    canView: true,
    canEditDraft: false,
    canEnterOpening: false,
    canCloseDay: false,
    canCorrectClosed: false,
    canManageItems: false,
    canConfigureUnits: false,
    canViewAudit: false,
    canPrintExport: true,
  });

  // Editable header & draft state
  const [shift, setShift] = useState("Morning");
  const [headChef, setHeadChef] = useState("");
  const [draftEntries, setDraftEntries] = useState<Record<string, PreparationRegisterEntry>>({});
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  // Feedback banners
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modals
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [correctionTarget, setCorrectionTarget] = useState<PreparationRegisterEntry | null>(null);
  const [corrForm, setCorrForm] = useState({
    opening_qty: "",
    prepared_qty: "",
    used_qty: "",
    wastage_qty: "",
    prepared_by: "",
    checked_by: "",
    reason: "",
    allowNegative: false,
  });

  // History & Analytics state
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFilters, setHistoryFilters] = useState({
    fromDate: "",
    toDate: "",
    categoryId: "",
    itemId: "",
  });
  const [historyData, setHistoryData] = useState<{
    registers: PreparationRegister[];
    entries: PreparationRegisterEntry[];
    analytics: {
      unitTotals: { unit: string; prepared: number; used: number; wastage: number; closing: number }[];
      itemStats: {
        item_id: string;
        item_name: string;
        category_id: string;
        unit: string;
        total_prepared: number;
        total_used: number;
        total_wastage: number;
        latest_closing: number | null;
        latest_date: string | null;
        days_recorded: number;
      }[];
      dailyActivity: {
        date: string;
        status: string;
        shift: string;
        head_chef: string;
        completed_items: number;
        total_items: number;
        byUnit: Record<string, { prepared: number; used: number; wastage: number; closing: number }>;
      }[];
    } | null;
    auditLogs: PreparationAuditLog[];
  }>({
    registers: [],
    entries: [],
    analytics: null,
    auditLogs: [],
  });

  // Master Management Modal State (Items & Categories completely separate)
  const [showMasterModal, setShowMasterModal] = useState(false);
  const [editingMasterItem, setEditingMasterItem] = useState<PreparationItem | null>(null);
  const [masterForm, setMasterForm] = useState({
    name: "",
    category_id: "prep_cat_sauce",
    default_unit: "g" as PreparationUnit,
    allowed_units: ["g", "kg"] as PreparationUnit[],
    conversion_factor: "",
    conversion_from_unit: "" as PreparationUnit | "",
    conversion_to_unit: "" as PreparationUnit | "",
    display_order: "1",
    notes: "",
  });

  const [showPrepCategoryModal, setShowPrepCategoryModal] = useState(false);
  const [editingPrepCategory, setEditingPrepCategory] = useState<PreparationCategory | null>(null);
  const [prepCatForm, setPrepCatForm] = useState({
    code: "",
    name: "",
    display_order: "1",
  });

  const [deleteTarget, setDeleteTarget] = useState<{
    type: "item" | "category";
    id: string;
    name: string;
  } | null>(null);

  const fetchRegister = useCallback(async (date: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/preparation?date=${encodeURIComponent(date)}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to load preparation register");

      setRegister(data.register);
      setCategories(data.categories || []);
      setItems(data.items || []);
      setEntries(data.entries || []);
      setPreviousClosedDate(data.previousClosedDate || null);
      if (data.permissions) setPermissions(data.permissions);

      setShift(data.register?.shift || "Morning");
      setHeadChef(data.register?.head_chef || "");

      const map: Record<string, PreparationRegisterEntry> = {};
      for (const e of data.entries || []) {
        map[e.item_id] = e;
      }
      setDraftEntries(map);
      setHasUnsavedChanges(false);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to load preparation register");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRegister(selectedDate);
  }, [selectedDate, fetchRegister]);

  const fetchHistoryAndAudit = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const params = new URLSearchParams();
      if (historyFilters.fromDate) params.set("fromDate", historyFilters.fromDate);
      if (historyFilters.toDate) params.set("toDate", historyFilters.toDate);
      if (historyFilters.categoryId) params.set("categoryId", historyFilters.categoryId);
      if (historyFilters.itemId) params.set("itemId", historyFilters.itemId);

      const res = await fetch(`/api/admin/preparation/history?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (data.success) {
        setHistoryData({
          registers: data.registers || [],
          entries: data.entries || [],
          analytics: data.analytics || null,
          auditLogs: data.auditLogs || [],
        });
      }
    } catch (err) {
      console.error("Failed to fetch preparation history:", err);
    } finally {
      setHistoryLoading(false);
    }
  }, [historyFilters]);

  useEffect(() => {
    if (subView === "history" || subView === "audit") {
      fetchHistoryAndAudit();
    }
  }, [subView, fetchHistoryAndAudit]);

  const isClosed = register?.status === "CLOSED" || register?.status === "CORRECTED";
  const canEdit = !isClosed && permissions.canEditDraft;

  const itemsMap = useMemo(() => {
    const m = new Map<string, PreparationItem>();
    for (const i of items) m.set(i.id, i);
    return m;
  }, [items]);

  const updateEntryField = (
    itemId: string,
    field: keyof PreparationRegisterEntry,
    rawVal: string | number | boolean | null
  ) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setDraftEntries((prev) => {
      const curr = prev[itemId];
      if (!curr) return prev;
      const next = { ...curr };

      if (
        field === "opening_qty" ||
        field === "prepared_qty" ||
        field === "used_qty" ||
        field === "wastage_qty"
      ) {
        if (rawVal === "" || rawVal === null) {
          next[field] = null;
        } else {
          const num = Number(rawVal);
          if (isNaN(num) || num < 0) return prev;
          next[field] = num;
        }
        next.closing_qty = calculatePrepClosing(
          next.opening_qty,
          next.prepared_qty,
          next.used_qty,
          next.wastage_qty
        );
        next.is_completed = isEntryComplete(next);
      } else if (field === "prepared_by" || field === "checked_by") {
        next[field] = String(rawVal ?? "");
      } else if (field === "unit") {
        const newUnit = rawVal as PreparationUnit;
        const itemDef = itemsMap.get(itemId);
        const hasBalance =
          (next.opening_qty !== null && next.opening_qty > 0) ||
          (next.closing_qty !== null && next.closing_qty > 0);
        if (newUnit !== next.unit) {
          if (!canConvertPrepUnit(next.unit, newUnit, itemDef)) {
            if (hasBalance) {
              setErrorMsg(
                `Cannot convert "${next.item_name}" from ${next.unit} to ${newUnit} without an explicit conversion factor.`
              );
              return prev;
            }
          } else {
            if (next.opening_qty !== null) {
              next.opening_qty = convertPrepQty(next.opening_qty, next.unit, newUnit, itemDef);
            }
            if (next.prepared_qty !== null) {
              next.prepared_qty = convertPrepQty(next.prepared_qty, next.unit, newUnit, itemDef);
            }
            if (next.used_qty !== null) {
              next.used_qty = convertPrepQty(next.used_qty, next.unit, newUnit, itemDef);
            }
            if (next.wastage_qty !== null) {
              next.wastage_qty = convertPrepQty(next.wastage_qty, next.unit, newUnit, itemDef);
            }
            next.closing_qty = calculatePrepClosing(
              next.opening_qty,
              next.prepared_qty,
              next.used_qty,
              next.wastage_qty
            );
          }
          next.unit = newUnit;
        }
      }

      return { ...prev, [itemId]: next };
    });
    setHasUnsavedChanges(true);
  };

  const confirmZeroRow = (itemId: string) => {
    setDraftEntries((prev) => {
      const curr = prev[itemId];
      if (!curr) return prev;
      const opening = curr.opening_qty ?? 0;
      const prepared = curr.prepared_qty ?? 0;
      const used = curr.used_qty ?? 0;
      const wastage = curr.wastage_qty ?? 0;
      const closing = calculatePrepClosing(opening, prepared, used, wastage);
      return {
        ...prev,
        [itemId]: {
          ...curr,
          opening_qty: opening,
          prepared_qty: prepared,
          used_qty: used,
          wastage_qty: wastage,
          closing_qty: closing,
          is_confirmed_zero: true,
          is_completed: true,
        },
      };
    });
    setHasUnsavedChanges(true);
  };

  // Grouping by Section A (Sauce) & Section B (Food)
  const sauceEntries = useMemo(
    () =>
      entries
        .filter((e) => e.category_id === "prep_cat_sauce")
        .map((e) => draftEntries[e.item_id] || e),
    [entries, draftEntries]
  );

  const foodEntries = useMemo(
    () =>
      entries
        .filter((e) => e.category_id === "prep_cat_food")
        .map((e) => draftEntries[e.item_id] || e),
    [entries, draftEntries]
  );

  // Daily Completion Indicators
  const sauceCompleted = sauceEntries.filter((e) => isEntryComplete(e)).length;
  const foodCompleted = foodEntries.filter((e) => isEntryComplete(e)).length;
  const totalCompleted = sauceCompleted + foodCompleted;
  const totalCount = sauceEntries.length + foodEntries.length;

  const buildPatchPayload = () =>
    Object.values(draftEntries).map((e) => ({
      item_id: e.item_id,
      unit: e.unit,
      opening_qty: e.opening_qty,
      prepared_qty: e.prepared_qty,
      used_qty: e.used_qty,
      wastage_qty: e.wastage_qty,
      prepared_by: e.prepared_by,
      checked_by: e.checked_by,
      is_confirmed_zero: e.is_confirmed_zero,
      notes: e.notes,
    }));

  const handleSaveDraft = async () => {
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch("/api/admin/preparation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: selectedDate,
          shift,
          head_chef: headChef,
          entries: buildPatchPayload(),
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to save draft");
      setRegister(data.register);
      setEntries(data.entries);
      const map: Record<string, PreparationRegisterEntry> = {};
      for (const e of data.entries) map[e.item_id] = e;
      setDraftEntries(map);
      setHasUnsavedChanges(false);
      setSuccessMsg("Preparation draft saved successfully.");
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save draft");
    } finally {
      setSaving(false);
    }
  };

  const handleCloseDay = async () => {
    setClosingDay(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch("/api/admin/preparation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLOSE",
          date: selectedDate,
          shift,
          head_chef: headChef,
          entries: buildPatchPayload(),
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to close preparation register");
      setShowCloseConfirm(false);
      await fetchRegister(selectedDate);
      setSuccessMsg(
        `Preparation register closed! ${data.carryForwardStatus?.carriedCount || 23} balances carried forward to ${data.carryForwardStatus?.nextDate}.`
      );
    } catch (err: any) {
      setShowCloseConfirm(false);
      setErrorMsg(err.message || "Failed to close preparation register");
    } finally {
      setClosingDay(false);
    }
  };

  const handleReconcileConflict = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/preparation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "RECONCILE_CONFLICT", date: selectedDate }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to reconcile conflicts");
      await fetchRegister(selectedDate);
      setSuccessMsg(`Reconciled ${data.reconciledCount} opening balance(s) from previous closed register.`);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to reconcile conflicts");
    } finally {
      setSaving(false);
    }
  };

  const openCorrectionModal = (entry: PreparationRegisterEntry) => {
    setCorrectionTarget(entry);
    setCorrForm({
      opening_qty: entry.opening_qty !== null ? String(entry.opening_qty) : "",
      prepared_qty: entry.prepared_qty !== null ? String(entry.prepared_qty) : "",
      used_qty: entry.used_qty !== null ? String(entry.used_qty) : "",
      wastage_qty: entry.wastage_qty !== null ? String(entry.wastage_qty) : "",
      prepared_by: entry.prepared_by || "",
      checked_by: entry.checked_by || "",
      reason: "",
      allowNegative: false,
    });
  };

  const handleSubmitCorrection = async () => {
    if (!correctionTarget) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/preparation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CORRECT",
          date: selectedDate,
          item_id: correctionTarget.item_id,
          opening_qty: corrForm.opening_qty === "" ? null : Number(corrForm.opening_qty),
          prepared_qty: corrForm.prepared_qty === "" ? null : Number(corrForm.prepared_qty),
          used_qty: corrForm.used_qty === "" ? null : Number(corrForm.used_qty),
          wastage_qty: corrForm.wastage_qty === "" ? null : Number(corrForm.wastage_qty),
          prepared_by: corrForm.prepared_by,
          checked_by: corrForm.checked_by,
          reason: corrForm.reason,
          allowNegative: corrForm.allowNegative,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Correction failed");
      setCorrectionTarget(null);
      await fetchRegister(selectedDate);
      const conflictNote =
        data.downstreamConflicts?.length > 0
          ? ` Flagged ${data.downstreamConflicts.length} subsequent date(s) for reconciliation.`
          : "";
      setSuccessMsg(`Authorized correction recorded in audit trail.${conflictNote}`);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to apply correction");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMasterItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const method = editingMasterItem ? "PUT" : "POST";
      const bodyPayload: any = {
        ...masterForm,
        display_order: Number(masterForm.display_order) || 1,
        conversion_factor: masterForm.conversion_factor ? Number(masterForm.conversion_factor) : null,
        conversion_from_unit: masterForm.conversion_from_unit || null,
        conversion_to_unit: masterForm.conversion_to_unit || null,
      };
      if (editingMasterItem) bodyPayload.id = editingMasterItem.id;

      const res = await fetch("/api/admin/preparation/items", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to save preparation item");

      setShowMasterModal(false);
      setEditingMasterItem(null);
      await fetchRegister(selectedDate);
      setSuccessMsg(editingMasterItem ? "Preparation item updated." : "New preparation item added.");
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save item");
    } finally {
      setSaving(false);
    }
  };

  const toggleMasterItemActive = async (item: PreparationItem) => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/preparation/items", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, is_active: !item.is_active }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      await fetchRegister(selectedDate);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to update item status");
    } finally {
      setSaving(false);
    }
  };

  const handleSavePrepCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const method = editingPrepCategory ? "PUT" : "POST";
      const bodyPayload: any = {
        code: prepCatForm.code.trim(),
        name: prepCatForm.name.trim(),
        display_order: Number(prepCatForm.display_order) || 1,
      };
      if (editingPrepCategory) bodyPayload.id = editingPrepCategory.id;

      const res = await fetch("/api/admin/preparation/categories", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to save preparation category");

      setShowPrepCategoryModal(false);
      setEditingPrepCategory(null);
      await fetchRegister(selectedDate);
      setSuccessMsg(
        editingPrepCategory ? "Preparation category updated." : "New preparation category added."
      );
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save preparation category");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const endpoint =
        deleteTarget.type === "category"
          ? `/api/admin/preparation/categories?id=${encodeURIComponent(deleteTarget.id)}`
          : `/api/admin/preparation/items?id=${encodeURIComponent(deleteTarget.id)}`;
      const res = await fetch(endpoint, { method: "DELETE" });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Delete failed");
      const deletedName = deleteTarget.name;
      const deletedType = deleteTarget.type;
      setDeleteTarget(null);
      await fetchRegister(selectedDate);
      setSuccessMsg(
        `${deletedType === "category" ? "Category" : "Preparation item"} "${deletedName}" deleted.`
      );
    } catch (err: any) {
      setDeleteTarget(null);
      setErrorMsg(err.message || "Delete failed");
    } finally {
      setSaving(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const renderSectionTable = (
    title: string,
    sectionLabel: string,
    col2Header: string,
    rows: PreparationRegisterEntry[]
  ) => (
    <div className="bg-white rounded-2xl border border-[#CA340A]/12 shadow-sm overflow-hidden">
      <div className="px-5 py-3.5 bg-[#2C1710] text-[#FFF9F5] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="px-2 py-0.5 rounded-md bg-[#CA340A] text-white text-[11px] font-black">
            {sectionLabel}
          </span>
          <h3 className="text-sm sm:text-base font-bold tracking-tight">{title}</h3>
        </div>
        <span className="text-xs font-semibold text-[#FFF9F5]/80">
          {rows.filter((r) => isEntryComplete(r)).length} / {rows.length} completed
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse min-w-[1020px]">
          <thead className="sticky top-0 z-10">
            <tr className="bg-[#FFF9F5] border-b border-[#CA340A]/15 text-[#2C1710] font-bold uppercase text-[10px] tracking-wider">
              <th className="py-3 px-3 w-12 text-center">No.</th>
              <th className="py-3 px-3 min-w-[190px]">{col2Header}</th>
              <th className="py-3 px-2 w-24 text-center">Unit</th>
              <th className="py-3 px-2 w-24 text-center">Opening</th>
              <th className="py-3 px-2 w-24 text-center">Prepared</th>
              <th className="py-3 px-2 w-24 text-center">Used</th>
              <th className="py-3 px-2 w-24 text-center">Wastage</th>
              <th className="py-3 px-2 w-24 text-center bg-amber-50/80 text-[#2C1710]">
                Closing
              </th>
              <th className="py-3 px-2 w-32 text-center">Prepared by</th>
              <th className="py-3 px-2 w-32 text-center">Checked by</th>
              {((isClosed && permissions.canCorrectClosed) || (!isClosed && permissions.canManageItems)) && (
                <th className="py-3 px-2 w-16 text-center print:hidden">Action</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {rows.map((row, idx) => {
              const itemDef = itemsMap.get(row.item_id);
              const baseUnits = itemDef?.allowed_units?.length
                ? itemDef.allowed_units
                : [row.unit];
              const allowedUnits = Array.from(
                new Set<PreparationUnit>([
                  ...baseUnits,
                  ...ALL_PREPARATION_UNITS.map((u) => u.value),
                ])
              );
              const unitLabel = (u: PreparationUnit) =>
                ALL_PREPARATION_UNITS.find((x) => x.value === u)?.label || u;
              const complete = isEntryComplete(row);
              const isNegative = row.closing_qty !== null && row.closing_qty < 0;

              return (
                <tr
                  key={row.item_id}
                  className={`transition ${
                    isNegative
                      ? "bg-red-50/70"
                      : complete
                      ? "bg-emerald-50/20 hover:bg-emerald-50/35"
                      : "bg-amber-50/15 hover:bg-zinc-50/70"
                  }`}
                >
                  {/* 1. No. */}
                  <td className="py-2.5 px-3 text-center font-mono font-bold text-zinc-500">
                    {idx + 1}
                  </td>

                  {/* 2. Item Name */}
                  <td className="py-2.5 px-3">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-zinc-900">{row.item_name}</span>
                      {!complete && !isClosed && (
                        <button
                          type="button"
                          onClick={() => confirmZeroRow(row.item_id)}
                          title="Confirm 0 for unentered fields"
                          className="print:hidden px-1.5 py-0.5 rounded text-[9px] font-bold bg-zinc-100 hover:bg-zinc-200 text-zinc-600 cursor-pointer"
                        >
                          0-Confirm
                        </button>
                      )}
                    </div>
                  </td>

                  {/* 3. Unit */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <select
                        value={row.unit}
                        onChange={(e) =>
                          updateEntryField(row.item_id, "unit", e.target.value as PreparationUnit)
                        }
                        className="px-2 py-1 rounded-lg border border-zinc-200 bg-white text-[11px] font-bold text-[#2C1710] focus:outline-hidden focus:border-[#CA340A]"
                      >
                        {allowedUnits.map((u) => (
                          <option key={u} value={u}>
                            {unitLabel(u)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 font-mono text-[11px] font-semibold">
                        {unitLabel(row.unit)}
                      </span>
                    )}
                  </td>

                  {/* 4. Opening */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <div className="relative flex items-center justify-center">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="—"
                          value={row.opening_qty === null ? "" : row.opening_qty}
                          onChange={(e) =>
                            updateEntryField(row.item_id, "opening_qty", e.target.value)
                          }
                          className="w-20 px-2 py-1 text-center rounded-lg border border-zinc-200 bg-white font-mono text-xs font-semibold text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                        />
                        {row.opening_source === "CARRY_FORWARD" && (
                          <span
                            title="Carried forward from previous closed day"
                            className="print:hidden ml-1 text-[9px] font-black text-emerald-700 bg-emerald-100 px-1 rounded"
                          >
                            CF
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="font-mono font-semibold text-zinc-800">
                        {row.opening_qty ?? "—"}
                      </span>
                    )}
                  </td>

                  {/* 5. Prepared */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="—"
                        value={row.prepared_qty === null ? "" : row.prepared_qty}
                        onChange={(e) =>
                          updateEntryField(row.item_id, "prepared_qty", e.target.value)
                        }
                        className="w-20 px-2 py-1 text-center rounded-lg border border-zinc-200 bg-white font-mono text-xs font-semibold text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                      />
                    ) : (
                      <span className="font-mono font-semibold text-zinc-800">
                        {row.prepared_qty ?? "—"}
                      </span>
                    )}
                  </td>

                  {/* 6. Used */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="—"
                        value={row.used_qty === null ? "" : row.used_qty}
                        onChange={(e) => updateEntryField(row.item_id, "used_qty", e.target.value)}
                        className="w-20 px-2 py-1 text-center rounded-lg border border-zinc-200 bg-white font-mono text-xs font-semibold text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                      />
                    ) : (
                      <span className="font-mono font-semibold text-zinc-800">
                        {row.used_qty ?? "—"}
                      </span>
                    )}
                  </td>

                  {/* 7. Wastage */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="—"
                        value={row.wastage_qty === null ? "" : row.wastage_qty}
                        onChange={(e) =>
                          updateEntryField(row.item_id, "wastage_qty", e.target.value)
                        }
                        className="w-20 px-2 py-1 text-center rounded-lg border border-zinc-200 bg-white font-mono text-xs font-semibold text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                      />
                    ) : (
                      <span className="font-mono font-semibold text-zinc-800">
                        {row.wastage_qty ?? "—"}
                      </span>
                    )}
                  </td>

                  {/* 8. Closing (Read-Only Calculated & Highlighted) */}
                  <td
                    className={`py-2.5 px-2 text-center font-mono font-black ${
                      isNegative
                        ? "bg-red-100 text-red-700"
                        : "bg-amber-50/70 text-[#2C1710]"
                    }`}
                  >
                    {row.closing_qty !== null ? `${row.closing_qty}` : "—"}
                  </td>

                  {/* 9. Prepared by */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <input
                        type="text"
                        placeholder="Name"
                        value={row.prepared_by || ""}
                        onChange={(e) =>
                          updateEntryField(row.item_id, "prepared_by", e.target.value)
                        }
                        className="w-28 px-2 py-1 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                      />
                    ) : (
                      <span className="text-zinc-700 font-medium">{row.prepared_by || "—"}</span>
                    )}
                  </td>

                  {/* 10. Checked by */}
                  <td className="py-2.5 px-2 text-center">
                    {canEdit ? (
                      <input
                        type="text"
                        placeholder="Name"
                        value={row.checked_by || ""}
                        onChange={(e) =>
                          updateEntryField(row.item_id, "checked_by", e.target.value)
                        }
                        className="w-28 px-2 py-1 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-900 focus:outline-hidden focus:border-[#CA340A]"
                      />
                    ) : (
                      <span className="text-zinc-700 font-medium">{row.checked_by || "—"}</span>
                    )}
                  </td>

                  {isClosed && permissions.canCorrectClosed && (
                    <td className="py-2.5 px-2 text-center print:hidden">
                      <button
                        type="button"
                        onClick={() => openCorrectionModal(row)}
                        className="p-1.5 rounded-lg bg-amber-100 text-amber-900 hover:bg-amber-200 transition cursor-pointer"
                        title="Authorized Historical Correction"
                      >
                        <Edit3 size={13} />
                      </button>
                    </td>
                  )}

                  {!isClosed && permissions.canManageItems && (
                    <td className="py-2.5 px-2 text-center print:hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({
                            type: "item",
                            id: row.item_id,
                            name: row.item_name,
                          })
                        }
                        className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 transition cursor-pointer"
                        title="Delete Preparation Item"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Print-only stylesheet for landscape physical register output */}
      <style jsx global>{`
        @media print {
          @page {
            size: A4 landscape;
            margin: 10mm;
          }
          body * {
            visibility: hidden;
          }
          #prep-print-root,
          #prep-print-root * {
            visibility: visible;
          }
          #prep-print-root {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
          }
        }
      `}</style>

      {/* TOP PREPARATION HEADER */}
      <div className="bg-white rounded-2xl border border-[#CA340A]/12 p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-[#2C1710] text-[#FFF9F5]">
              <UtensilsCrossed size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-extrabold text-[#2C1710]">
                  Daily Preparation Register
                </h2>
                {register && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase ${
                      register.status === "CLOSED"
                        ? "bg-emerald-100 text-emerald-800"
                        : register.status === "CORRECTED"
                        ? "bg-purple-100 text-purple-800"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {register.status}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-500 mt-0.5">
                Independent Sauce Preparation (11 items) & Food Preparation (12 items) daily register
              </p>
            </div>
          </div>

          {/* Sub-navigation inside Preparation */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setSubView("register")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                subView === "register"
                  ? "bg-[#2C1710] text-[#FFF9F5]"
                  : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
              }`}
            >
              <ClipboardCheck size={14} />
              <span>Daily Register</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView("history")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                subView === "history"
                  ? "bg-[#2C1710] text-[#FFF9F5]"
                  : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
              }`}
            >
              <History size={14} />
              <span>History & Analytics</span>
            </button>
            {permissions.canManageItems && (
              <button
                type="button"
                onClick={() => setSubView("master")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                  subView === "master"
                    ? "bg-[#2C1710] text-[#FFF9F5]"
                    : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
                }`}
              >
                <Settings2 size={14} />
                <span>Master & Units</span>
              </button>
            )}
            {permissions.canViewAudit && (
              <button
                type="button"
                onClick={() => setSubView("audit")}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                  subView === "audit"
                    ? "bg-[#2C1710] text-[#FFF9F5]"
                    : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
                }`}
              >
                <ShieldAlert size={14} />
                <span>Audit Trail</span>
              </button>
            )}
          </div>
        </div>

        {/* Register Metadata Controls */}
        {subView === "register" && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-zinc-100">
              <div className="bg-[#FFF9F5] rounded-xl px-3 py-2 border border-[#CA340A]/10">
                <span className="text-[10px] font-bold uppercase text-zinc-500 block">Date</span>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <Calendar size={13} className="text-[#CA340A]" />
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => onDateChange(e.target.value)}
                    className="bg-transparent text-xs font-bold text-[#2C1710] focus:outline-hidden w-full"
                  />
                </div>
              </div>

              <div className="bg-[#FFF9F5] rounded-xl px-3 py-2 border border-[#CA340A]/10">
                <span className="text-[10px] font-bold uppercase text-zinc-500 block">Day</span>
                <span className="text-xs font-extrabold text-[#2C1710] mt-1 block">
                  {register?.day_name || "—"}
                </span>
              </div>

              <div className="bg-[#FFF9F5] rounded-xl px-3 py-2 border border-[#CA340A]/10">
                <span className="text-[10px] font-bold uppercase text-zinc-500 block">Shift</span>
                <select
                  disabled={!canEdit}
                  value={shift}
                  onChange={(e) => {
                    setShift(e.target.value);
                    setHasUnsavedChanges(true);
                  }}
                  className="bg-transparent text-xs font-bold text-[#2C1710] mt-0.5 w-full focus:outline-hidden"
                >
                  <option value="Morning">Morning</option>
                  <option value="Afternoon">Afternoon</option>
                  <option value="Evening">Evening</option>
                  <option value="Full Day">Full Day</option>
                </select>
              </div>

              <div className="bg-[#FFF9F5] rounded-xl px-3 py-2 border border-[#CA340A]/10">
                <span className="text-[10px] font-bold uppercase text-zinc-500 block">
                  Head Chef
                </span>
                <input
                  type="text"
                  disabled={!canEdit}
                  placeholder="Enter Head Chef"
                  value={headChef}
                  onChange={(e) => {
                    setHeadChef(e.target.value);
                    setHasUnsavedChanges(true);
                  }}
                  className="bg-transparent text-xs font-bold text-[#2C1710] mt-0.5 w-full focus:outline-hidden"
                />
              </div>

              <div className="bg-[#FFF9F5] rounded-xl px-3 py-2 border border-[#CA340A]/10">
                <span className="text-[10px] font-bold uppercase text-zinc-500 block">
                  Sauce / Food Progress
                </span>
                <span className="text-xs font-extrabold text-[#2C1710] mt-1 block">
                  S: {sauceCompleted}/{sauceEntries.length} · F: {foodCompleted}/{foodEntries.length}
                </span>
              </div>

              <div className="bg-[#2C1710] text-[#FFF9F5] rounded-xl px-3 py-2">
                <span className="text-[10px] font-bold uppercase text-[#FFF9F5]/70 block">
                  Overall Completion
                </span>
                <span className="text-sm font-black mt-0.5 block">
                  {totalCompleted} / {totalCount} Items
                </span>
              </div>
            </div>

            {/* Previous Carry-Forward & Last Saved Info */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
              <div className="flex items-center gap-3 flex-wrap">
                {previousClosedDate ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                    <CheckCircle2 size={13} />
                    Opening balances carried forward from closed register ({previousClosedDate})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                    <Clock size={13} />
                    No prior closed register found — enter initial opening balances manually
                  </span>
                )}
                {register?.last_saved_at && (
                  <span>
                    Last saved: {new Date(register.last_saved_at).toLocaleTimeString()}
                  </span>
                )}
              </div>
              {register?.closed_by && (
                <span className="font-semibold text-emerald-800 inline-flex items-center gap-1">
                  <Lock size={12} />
                  Closed by {register.closed_by} on{" "}
                  {register.closed_at ? new Date(register.closed_at).toLocaleString() : ""}
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {/* ALERTS */}
      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} />
            <span>{errorMsg}</span>
          </div>
          <button onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} />
            <span>{successMsg}</span>
          </div>
          <button onClick={() => setSuccessMsg(null)} className="cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      {/* OPENING BALANCE CONFLICT BANNER */}
      {subView === "register" && register?.has_conflict && register.conflict_details?.length ? (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-xs">
              <AlertTriangle size={16} className="text-amber-600" />
              <span>
                Opening Balance Conflict Detected ({register.conflict_details.length} item(s) differ
                from previous closed register)
              </span>
            </div>
            {(permissions.canCorrectClosed || permissions.canEditDraft) && (
              <button
                type="button"
                onClick={handleReconcileConflict}
                disabled={saving}
                className="px-3 py-1.5 rounded-xl bg-amber-700 text-white text-xs font-bold hover:bg-amber-800 transition cursor-pointer"
              >
                Reconcile Opening Balances
              </button>
            )}
          </div>
          <div className="text-[11px] text-amber-900 grid sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {register.conflict_details.map((c) => (
              <div key={c.item_id} className="bg-white/70 px-2.5 py-1 rounded-lg border border-amber-200">
                <strong>{c.item_name}:</strong> Current {c.current_opening ?? "—"} {c.unit} → Expected{" "}
                {c.expected_opening} {c.unit}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* SUBVIEW 1: DAILY REGISTER (SECTIONS A & B + ACTION BAR) */}
      {subView === "register" && (
        <>
          {loading ? (
            <div className="bg-white rounded-2xl p-10 text-center text-xs text-zinc-500 border border-zinc-100">
              <RefreshCw className="animate-spin mx-auto mb-2 text-[#CA340A]" size={20} />
              Loading Preparation Register...
            </div>
          ) : (
            <div id="prep-print-root" className="space-y-6">
              {/* Print-only Header */}
              <div className="hidden print:block border-b-2 border-[#2C1710] pb-2 mb-3">
                <div className="flex justify-between items-center">
                  <h1 className="text-lg font-black text-[#2C1710]">
                    SPIRAL CAFE — DAILY PREPARATION REGISTER
                  </h1>
                  <span className="text-xs font-bold">
                    Date: {register?.date} ({register?.day_name}) | Shift: {shift} | Head Chef:{" "}
                    {headChef || "___________"} | Status: {register?.status}
                  </span>
                </div>
              </div>

              {/* Dynamic Sections (Section A: Sauce Preparation, Section B: Food Preparation, plus any custom categories) */}
              {categories.map((cat) => {
                const catRows = entries
                  .filter((e) => e.category_id === cat.id)
                  .map((e) => draftEntries[e.item_id] || e);
                const col2Header =
                  cat.id === "prep_cat_sauce"
                    ? "Sauce / Preparation"
                    : cat.id === "prep_cat_food"
                    ? "Food Prep Item"
                    : `${cat.name} Item`;
                return (
                  <React.Fragment key={cat.id}>
                    {renderSectionTable(cat.name, `Section ${cat.code}`, col2Header, catRows)}
                  </React.Fragment>
                );
              })}

              {/* Print-only Signature Area */}
              <div className="hidden print:grid grid-cols-3 gap-8 pt-6 mt-4 border-t border-zinc-300 text-xs">
                <div>
                  <p className="font-bold">Prepared By (Kitchen Staff):</p>
                  <div className="mt-6 border-b border-zinc-400" />
                </div>
                <div>
                  <p className="font-bold">Head Chef Signature:</p>
                  <div className="mt-6 border-b border-zinc-400" />
                </div>
                <div>
                  <p className="font-bold">Checked & Verified By (Admin):</p>
                  <div className="mt-6 border-b border-zinc-400" />
                </div>
              </div>
            </div>
          )}

          {/* Sticky Action Bar */}
          <div className="bg-white rounded-2xl border border-[#CA340A]/15 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-zinc-600">
              <span className="font-bold text-[#2C1710]">Formula:</span>{" "}
              <code className="bg-zinc-100 px-1.5 py-0.5 rounded">
                Closing = Opening + Prepared − Used − Wastage
              </code>
              {hasUnsavedChanges && (
                <span className="ml-2 text-amber-700 font-bold">• Unsaved changes</span>
              )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              {permissions.canPrintExport && (
                <>
                  <button
                    type="button"
                    onClick={handlePrint}
                    className="px-3.5 py-2 rounded-xl bg-white border border-zinc-200 text-zinc-800 text-xs font-bold hover:bg-zinc-50 transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer size={14} />
                    <span>Print Register</span>
                  </button>
                  <a
                    href={`/api/admin/preparation/export?date=${encodeURIComponent(selectedDate)}`}
                    className="px-3.5 py-2 rounded-xl bg-white border border-zinc-200 text-zinc-800 text-xs font-bold hover:bg-zinc-50 transition flex items-center gap-1.5"
                  >
                    <Download size={14} />
                    <span>Export Register</span>
                  </a>
                </>
              )}

              {canEdit && (
                <button
                  type="button"
                  onClick={handleSaveDraft}
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-[#2C1710] text-[#FFF9F5] text-xs font-bold hover:opacity-90 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save size={14} />
                  <span>{saving ? "Saving..." : "Save Draft"}</span>
                </button>
              )}

              {canEdit && permissions.canCloseDay && (
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(true)}
                  disabled={closingDay}
                  className="px-4 py-2 rounded-xl bg-[#CA340A] text-white text-xs font-bold hover:bg-[#b22c08] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Lock size={14} />
                  <span>Submit / Close Day</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* SUBVIEW 2: HISTORY & UNIT-SAFE ANALYTICS */}
      {subView === "history" && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-zinc-200 p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-500 mb-1">
                From Date
              </label>
              <input
                type="date"
                value={historyFilters.fromDate}
                onChange={(e) =>
                  setHistoryFilters((p) => ({ ...p, fromDate: e.target.value }))
                }
                className="px-3 py-1.5 rounded-xl border border-zinc-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-500 mb-1">
                To Date
              </label>
              <input
                type="date"
                value={historyFilters.toDate}
                onChange={(e) =>
                  setHistoryFilters((p) => ({ ...p, toDate: e.target.value }))
                }
                className="px-3 py-1.5 rounded-xl border border-zinc-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-500 mb-1">
                Section
              </label>
              <select
                value={historyFilters.categoryId}
                onChange={(e) =>
                  setHistoryFilters((p) => ({ ...p, categoryId: e.target.value, itemId: "" }))
                }
                className="px-3 py-1.5 rounded-xl border border-zinc-200 text-xs"
              >
                <option value="">All Sections</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-500 mb-1">
                Preparation Item
              </label>
              <select
                value={historyFilters.itemId}
                onChange={(e) =>
                  setHistoryFilters((p) => ({ ...p, itemId: e.target.value }))
                }
                className="px-3 py-1.5 rounded-xl border border-zinc-200 text-xs"
              >
                <option value="">All Items</option>
                {items
                  .filter(
                    (i) => !historyFilters.categoryId || i.category_id === historyFilters.categoryId
                  )
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
              </select>
            </div>
            <button
              type="button"
              onClick={fetchHistoryAndAudit}
              className="px-4 py-1.5 rounded-xl bg-[#2C1710] text-white text-xs font-bold cursor-pointer"
            >
              Apply Filters
            </button>
          </div>

          {/* Unit-safe Totals Cards */}
          {historyData.analytics && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {historyData.analytics.unitTotals.map((ut) => (
                <div
                  key={ut.unit}
                  className="bg-white rounded-2xl border border-[#CA340A]/12 p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-black uppercase text-[#CA340A]">
                      Unit: {ut.unit}
                    </span>
                    <BarChart3 size={14} className="text-zinc-400" />
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs pt-1">
                    <div>
                      <span className="text-[10px] text-zinc-500 block">Prepared</span>
                      <span className="font-bold text-zinc-900">
                        {ut.prepared} {ut.unit}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-zinc-500 block">Used</span>
                      <span className="font-bold text-zinc-900">
                        {ut.used} {ut.unit}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-zinc-500 block">Wastage</span>
                      <span className="font-bold text-red-700">
                        {ut.wastage} {ut.unit}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Date-wise Registers Table */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden">
            <div className="px-5 py-3 bg-[#2C1710] text-[#FFF9F5] text-xs font-bold">
              Historical Preparation Registers ({historyData.registers.length})
            </div>
            {historyLoading ? (
              <div className="p-8 text-center text-xs text-zinc-500">Loading history...</div>
            ) : historyData.registers.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-500">
                No preparation registers found for the selected range.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-zinc-50 border-b border-zinc-200 text-[10px] uppercase font-bold text-zinc-600">
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Day</th>
                      <th className="py-2.5 px-4">Shift</th>
                      <th className="py-2.5 px-4">Head Chef</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {historyData.registers.map((r) => (
                      <tr key={r.id} className="hover:bg-zinc-50">
                        <td className="py-2.5 px-4 font-mono font-bold">{r.date}</td>
                        <td className="py-2.5 px-4">{r.day_name}</td>
                        <td className="py-2.5 px-4">{r.shift}</td>
                        <td className="py-2.5 px-4">{r.head_chef || "—"}</td>
                        <td className="py-2.5 px-4">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100">
                            {r.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              onDateChange(r.date);
                              setSubView("register");
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#2C1710] text-white text-[11px] font-bold cursor-pointer"
                          >
                            Open
                          </button>
                          <a
                            href={`/api/admin/preparation/export?date=${encodeURIComponent(r.date)}`}
                            className="px-2.5 py-1 rounded-lg border border-zinc-200 text-zinc-700 text-[11px] font-bold"
                          >
                            Export CSV
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBVIEW 3: MASTER & UNITS MANAGEMENT (SEPARATE CATEGORIES & ITEMS) */}
      {subView === "master" && (
        <div className="space-y-6">
          {/* SECTION 1: PREPARATION CATEGORIES (COMPLETELY SEPARATE FROM ITEMS) */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden">
            <div className="px-5 py-3.5 bg-[#2C1710] text-[#FFF9F5] flex items-center justify-between">
              <div>
                <span className="text-xs font-bold block">
                  Preparation Categories ({categories.length})
                </span>
                <span className="text-[11px] text-[#FFF9F5]/75">
                  Manage Preparation sections separately from Preparation items
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingPrepCategory(null);
                  setPrepCatForm({
                    code: String.fromCharCode(65 + categories.length),
                    name: "",
                    display_order: String(categories.length + 1),
                  });
                  setShowPrepCategoryModal(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-[#CA340A] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} />
                <span>Add Prep Category</span>
              </button>
            </div>

            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {categories.map((cat) => {
                const catCount = items.filter((i) => i.category_id === cat.id && i.is_active).length;
                return (
                  <div
                    key={cat.id}
                    className="rounded-xl border border-zinc-200 bg-[#FFF9F5] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-[#2C1710] text-white text-[10px] font-black">
                          {cat.code}
                        </span>
                        <span className="font-bold text-xs text-zinc-900">{cat.name}</span>
                      </div>
                      <span className="text-[11px] text-zinc-500 mt-1 block">
                        Order #{cat.display_order} · {catCount} active item(s)
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPrepCategory(cat);
                          setPrepCatForm({
                            code: cat.code,
                            name: cat.name,
                            display_order: String(cat.display_order),
                          });
                          setShowPrepCategoryModal(true);
                        }}
                        className="px-2 py-1 rounded-lg bg-white border border-zinc-200 text-zinc-700 text-[11px] font-bold hover:bg-zinc-100 cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({
                            type: "category",
                            id: cat.id,
                            name: cat.name,
                          })
                        }
                        className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 cursor-pointer"
                        title="Delete Preparation Category"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* SECTION 2: PREPARATION ITEMS */}
          <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden">
            <div className="px-5 py-3.5 bg-[#2C1710] text-[#FFF9F5] flex items-center justify-between">
              <span className="text-xs font-bold">
                Preparation Master Items ({items.length}) — Isolated from Raw Inventory
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingMasterItem(null);
                  setMasterForm({
                    name: "",
                    category_id: categories[0]?.id || "prep_cat_sauce",
                    default_unit: "g",
                    allowed_units: ["g", "kg"],
                    conversion_factor: "",
                    conversion_from_unit: "",
                    conversion_to_unit: "",
                    display_order: String(items.length + 1),
                    notes: "",
                  });
                  setShowMasterModal(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-[#CA340A] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} />
                <span>Add Prep Item</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-zinc-50 border-b border-zinc-200 text-[10px] uppercase font-bold text-zinc-600">
                    <th className="py-2.5 px-4">No.</th>
                    <th className="py-2.5 px-4">Item Name</th>
                    <th className="py-2.5 px-4">Section</th>
                    <th className="py-2.5 px-4">Default Unit</th>
                    <th className="py-2.5 px-4">Allowed Units</th>
                    <th className="py-2.5 px-4">Conversion Factor</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {items.map((it) => {
                    const catObj = categories.find((c) => c.id === it.category_id);
                    return (
                      <tr key={it.id} className="hover:bg-zinc-50">
                        <td className="py-2.5 px-4 font-mono">{it.item_number}</td>
                        <td className="py-2.5 px-4 font-bold">{it.name}</td>
                        <td className="py-2.5 px-4">
                          {catObj ? `${catObj.code}. ${catObj.name}` : it.category_id}
                        </td>
                        <td className="py-2.5 px-4 font-mono">{it.default_unit}</td>
                        <td className="py-2.5 px-4 font-mono">{it.allowed_units.join(", ")}</td>
                        <td className="py-2.5 px-4 font-mono">
                          {it.conversion_factor
                            ? `1 ${it.conversion_from_unit} = ${it.conversion_factor} ${it.conversion_to_unit}`
                            : "Standard / None"}
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              it.is_active
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-zinc-200 text-zinc-600"
                            }`}
                          >
                            {it.is_active ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right space-x-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMasterItem(it);
                              setMasterForm({
                                name: it.name,
                                category_id: it.category_id,
                                default_unit: it.default_unit,
                                allowed_units: it.allowed_units,
                                conversion_factor: it.conversion_factor
                                  ? String(it.conversion_factor)
                                  : "",
                                conversion_from_unit: it.conversion_from_unit || "",
                                conversion_to_unit: it.conversion_to_unit || "",
                                display_order: String(it.display_order),
                                notes: it.notes || "",
                              });
                              setShowMasterModal(true);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-800 text-[11px] font-bold cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleMasterItemActive(it)}
                            className="px-2.5 py-1 rounded-lg border border-zinc-200 text-[11px] font-bold cursor-pointer"
                          >
                            {it.is_active ? "Deactivate" : "Activate"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({
                                type: "item",
                                id: it.id,
                                name: it.name,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 size={12} />
                            <span>Delete</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBVIEW 4: INDEPENDENT AUDIT TRAIL */}
      {subView === "audit" && (
        <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden">
          <div className="px-5 py-3 bg-[#2C1710] text-[#FFF9F5] text-xs font-bold">
            Preparation Audit Trail ({historyData.auditLogs.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-zinc-50 border-b border-zinc-200 text-[10px] uppercase font-bold text-zinc-600">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4">Reason / Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {historyData.auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-zinc-50">
                    <td className="py-2.5 px-4 font-mono text-[11px]">
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-bold text-[#2C1710]">{log.action}</td>
                    <td className="py-2.5 px-4">
                      {log.actor_name} ({log.actor_role})
                    </td>
                    <td className="py-2.5 px-4 text-zinc-600">
                      {log.reason || JSON.stringify(log.payload || log.corrected_value || {})}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL: SUBMIT / CLOSE DAY CONFIRMATION */}
      {showCloseConfirm && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-extrabold text-[#2C1710]">
              Submit & Close Preparation Register?
            </h3>
            <p className="text-xs text-zinc-600 leading-relaxed">
              Closing <strong>{selectedDate}</strong> will lock all <strong>{totalCount}</strong>{" "}
              items (Sauce: {sauceCompleted}/{sauceEntries.length}, Food: {foodCompleted}/
              {foodEntries.length}) and automatically carry forward every closing balance to the
              next day&apos;s opening balance.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowCloseConfirm(false)}
                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCloseDay}
                disabled={closingDay}
                className="px-4 py-2 rounded-xl bg-[#CA340A] text-white text-xs font-bold cursor-pointer"
              >
                {closingDay ? "Closing..." : "Confirm & Close Day"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: AUTHORIZED HISTORICAL CORRECTION */}
      {correctionTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#2C1710]">
                Authorized Correction — {correctionTarget.item_name}
              </h3>
              <button onClick={() => setCorrectionTarget(null)} className="cursor-pointer">
                <X size={16} />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-bold block mb-1">Opening ({correctionTarget.unit})</label>
                <input
                  type="number"
                  step="any"
                  value={corrForm.opening_qty}
                  onChange={(e) => setCorrForm((p) => ({ ...p, opening_qty: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
              <div>
                <label className="font-bold block mb-1">Prepared ({correctionTarget.unit})</label>
                <input
                  type="number"
                  step="any"
                  value={corrForm.prepared_qty}
                  onChange={(e) => setCorrForm((p) => ({ ...p, prepared_qty: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
              <div>
                <label className="font-bold block mb-1">Used ({correctionTarget.unit})</label>
                <input
                  type="number"
                  step="any"
                  value={corrForm.used_qty}
                  onChange={(e) => setCorrForm((p) => ({ ...p, used_qty: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
              <div>
                <label className="font-bold block mb-1">Wastage ({correctionTarget.unit})</label>
                <input
                  type="number"
                  step="any"
                  value={corrForm.wastage_qty}
                  onChange={(e) => setCorrForm((p) => ({ ...p, wastage_qty: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-bold block mb-1">Reason for Correction *</label>
              <textarea
                rows={2}
                required
                placeholder="Explain why this finalized register entry is being corrected..."
                value={corrForm.reason}
                onChange={(e) => setCorrForm((p) => ({ ...p, reason: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setCorrectionTarget(null)}
                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitCorrection}
                disabled={saving || !corrForm.reason.trim()}
                className="px-4 py-2 rounded-xl bg-[#CA340A] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Save Correction
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT PREPARATION MASTER ITEM */}
      {showMasterModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveMasterItem}
            className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#2C1710]">
                {editingMasterItem ? "Edit Preparation Item" : "New Preparation Item"}
              </h3>
              <button type="button" onClick={() => setShowMasterModal(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <label className="font-bold block mb-1">Item Name *</label>
                <input
                  type="text"
                  required
                  value={masterForm.name}
                  onChange={(e) => setMasterForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>

              <div>
                <label className="font-bold block mb-1">Section</label>
                <select
                  value={masterForm.category_id}
                  onChange={(e) => setMasterForm((p) => ({ ...p, category_id: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code}. {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-bold block mb-1">Default Unit</label>
                <select
                  value={masterForm.default_unit}
                  onChange={(e) =>
                    setMasterForm((p) => ({
                      ...p,
                      default_unit: e.target.value as PreparationUnit,
                    }))
                  }
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                >
                  {ALL_PREPARATION_UNITS.map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-span-2">
                <label className="font-bold block mb-1">Permitted Units</label>
                <div className="flex gap-2 flex-wrap">
                  {ALL_PREPARATION_UNITS.map(({ value: u, label }) => {
                    const checked = masterForm.allowed_units.includes(u);
                    return (
                      <label
                        key={u}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setMasterForm((p) => ({
                              ...p,
                              allowed_units: e.target.checked
                                ? [...p.allowed_units, u]
                                : p.allowed_units.filter((x) => x !== u),
                            }));
                          }}
                        />
                        <span className="font-mono">{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="font-bold block mb-1">Custom Conversion Factor</label>
                <input
                  type="number"
                  step="any"
                  placeholder="Optional"
                  value={masterForm.conversion_factor}
                  onChange={(e) =>
                    setMasterForm((p) => ({ ...p, conversion_factor: e.target.value }))
                  }
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="font-bold block mb-1">From</label>
                  <input
                    type="text"
                    placeholder="pcs"
                    value={masterForm.conversion_from_unit}
                    onChange={(e) =>
                      setMasterForm((p) => ({
                        ...p,
                        conversion_from_unit: e.target.value as any,
                      }))
                    }
                    className="w-full px-2 py-1.5 rounded-xl border border-zinc-200"
                  />
                </div>
                <div>
                  <label className="font-bold block mb-1">To</label>
                  <input
                    type="text"
                    placeholder="g"
                    value={masterForm.conversion_to_unit}
                    onChange={(e) =>
                      setMasterForm((p) => ({
                        ...p,
                        conversion_to_unit: e.target.value as any,
                      }))
                    }
                    className="w-full px-2 py-1.5 rounded-xl border border-zinc-200"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowMasterModal(false)}
                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#2C1710] text-white text-xs font-bold cursor-pointer"
              >
                {saving ? "Saving..." : "Save Item"}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* MODAL: ADD / EDIT PREPARATION CATEGORY */}
      {showPrepCategoryModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSavePrepCategory}
            className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#2C1710]">
                {editingPrepCategory ? "Edit Preparation Category" : "New Preparation Category"}
              </h3>
              <button type="button" onClick={() => setShowPrepCategoryModal(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 text-xs">
              <div>
                <label className="font-bold block mb-1">Code *</label>
                <input
                  type="text"
                  required
                  maxLength={4}
                  value={prepCatForm.code}
                  onChange={(e) => setPrepCatForm((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200 font-mono uppercase"
                />
              </div>
              <div className="col-span-2">
                <label className="font-bold block mb-1">Category Name *</label>
                <input
                  type="text"
                  required
                  value={prepCatForm.name}
                  onChange={(e) => setPrepCatForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
              <div className="col-span-3">
                <label className="font-bold block mb-1">Display Order</label>
                <input
                  type="number"
                  min="1"
                  value={prepCatForm.display_order}
                  onChange={(e) => setPrepCatForm((p) => ({ ...p, display_order: e.target.value }))}
                  className="w-full px-3 py-1.5 rounded-xl border border-zinc-200"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowPrepCategoryModal(false)}
                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#2C1710] text-white text-xs font-bold cursor-pointer"
              >
                {saving ? "Saving..." : "Save Category"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: DELETE CONFIRMATION (ITEM OR CATEGORY) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center gap-2 text-red-700">
              <AlertTriangle size={20} />
              <h3 className="text-base font-extrabold">
                Delete {deleteTarget.type === "category" ? "Preparation Category" : "Preparation Item"}?
              </h3>
            </div>
            <p className="text-xs text-zinc-600 leading-relaxed">
              Are you sure you want to delete{" "}
              <strong className="text-zinc-900">&ldquo;{deleteTarget.name}&rdquo;</strong>?
              Historical closed registers will remain preserved in audit history.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
              >
                {saving ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
