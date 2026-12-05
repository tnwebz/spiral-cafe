export type PreparationUnit = "g" | "kg" | "pcs" | "portions" | "ml" | "liter" | "pack";

export const ALL_PREPARATION_UNITS: { value: PreparationUnit; label: string }[] = [
  { value: "g", label: "g" },
  { value: "kg", label: "kg" },
  { value: "pcs", label: "piece" },
  { value: "portions", label: "portions" },
  { value: "ml", label: "ml" },
  { value: "liter", label: "liter" },
  { value: "pack", label: "pack" },
];

export type PreparationRegisterStatus = "DRAFT" | "CLOSED" | "CORRECTED";

export interface PreparationCategory {
  id: string;
  code: string;
  name: string;
  display_order: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface PreparationItem {
  id: string;
  category_id: string;
  item_number: number;
  name: string;
  default_unit: PreparationUnit;
  allowed_units: PreparationUnit[];
  conversion_factor?: number | null;
  conversion_from_unit?: PreparationUnit | null;
  conversion_to_unit?: PreparationUnit | null;
  display_order: number;
  is_active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface PreparationConflictItem {
  item_id: string;
  item_name: string;
  unit: PreparationUnit;
  current_opening: number | null;
  expected_opening: number;
}

export interface PreparationRegister {
  id: string;
  date: string; // YYYY-MM-DD (Asia/Kolkata)
  day_name: string;
  shift: string;
  head_chef: string;
  status: PreparationRegisterStatus;
  last_saved_at?: string | null;
  closed_by?: string | null;
  closed_at?: string | null;
  has_conflict: boolean;
  conflict_details?: PreparationConflictItem[] | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface PreparationRegisterEntry {
  id: string;
  register_id: string;
  item_id: string;
  category_id: string;
  item_number: number;
  item_name: string;
  unit: PreparationUnit;
  base_unit?: PreparationUnit | null;
  opening_qty: number | null;
  prepared_qty: number | null;
  used_qty: number | null;
  wastage_qty: number | null;
  closing_qty: number | null;
  opening_base_qty?: number | null;
  closing_base_qty?: number | null;
  prepared_by: string;
  checked_by: string;
  is_completed: boolean;
  is_confirmed_zero: boolean;
  opening_source: "CARRY_FORWARD" | "MANUAL" | "CORRECTION";
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface PreparationAuditLog {
  id: string;
  register_id?: string | null;
  item_id?: string | null;
  action: string;
  actor_name: string;
  actor_role: string;
  reason?: string | null;
  original_value?: Record<string, any> | null;
  corrected_value?: Record<string, any> | null;
  affected_balance_type?: string | null;
  downstream_conflicts?: any[] | null;
  payload?: Record<string, any> | null;
  created_at: string;
}

export interface PreparationPermissions {
  canView: boolean;
  canEditDraft: boolean;
  canEnterOpening: boolean;
  canCloseDay: boolean;
  canCorrectClosed: boolean;
  canManageItems: boolean;
  canConfigureUnits: boolean;
  canViewAudit: boolean;
  canPrintExport: boolean;
}

export function getPreparationPermissions(
  role?: "ADMIN" | "CASHIER" | "KITCHEN" | string
): PreparationPermissions {
  if (role === "ADMIN") {
    return {
      canView: true,
      canEditDraft: true,
      canEnterOpening: true,
      canCloseDay: true,
      canCorrectClosed: true,
      canManageItems: true,
      canConfigureUnits: true,
      canViewAudit: true,
      canPrintExport: true,
    };
  }
  if (role === "KITCHEN") {
    return {
      canView: true,
      canEditDraft: true,
      canEnterOpening: true,
      canCloseDay: true,
      canCorrectClosed: false,
      canManageItems: false,
      canConfigureUnits: false,
      canViewAudit: false,
      canPrintExport: true,
    };
  }
  // CASHIER or read-only fallback
  return {
    canView: true,
    canEditDraft: false,
    canEnterOpening: false,
    canCloseDay: false,
    canCorrectClosed: false,
    canManageItems: false,
    canConfigureUnits: false,
    canViewAudit: false,
    canPrintExport: true,
  };
}

// ---------------------------------------------------------------------------
// UNIT CONVERSION & DECIMAL PRECISION HELPERS
// ---------------------------------------------------------------------------

export function roundPrepQty(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

export function isWeightUnit(unit: PreparationUnit): boolean {
  return unit === "g" || unit === "kg";
}

export function isVolumeUnit(unit: PreparationUnit): boolean {
  return unit === "ml" || unit === "liter";
}

export function getBaseUnit(unit: PreparationUnit): PreparationUnit {
  if (isWeightUnit(unit)) return "g";
  if (isVolumeUnit(unit)) return "ml";
  return unit;
}

/**
 * Checks if two units can be converted either via standard weight (g <-> kg),
 * standard volume (ml <-> liter), or via an explicit item-specific conversion factor.
 */
export function canConvertPrepUnit(
  fromUnit: PreparationUnit,
  toUnit: PreparationUnit,
  item?: Pick<PreparationItem, "conversion_factor" | "conversion_from_unit" | "conversion_to_unit"> | null
): boolean {
  if (fromUnit === toUnit) return true;
  if (isWeightUnit(fromUnit) && isWeightUnit(toUnit)) return true;
  if (isVolumeUnit(fromUnit) && isVolumeUnit(toUnit)) return true;

  if (
    item?.conversion_factor &&
    item.conversion_factor > 0 &&
    item.conversion_from_unit &&
    item.conversion_to_unit
  ) {
    if (
      (item.conversion_from_unit === fromUnit && item.conversion_to_unit === toUnit) ||
      (item.conversion_from_unit === toUnit && item.conversion_to_unit === fromUnit)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Converts a quantity between compatible units.
 * Throws if the units are incompatible and no explicit item conversion factor is configured.
 */
export function convertPrepQty(
  qty: number,
  fromUnit: PreparationUnit,
  toUnit: PreparationUnit,
  item?: Pick<PreparationItem, "conversion_factor" | "conversion_from_unit" | "conversion_to_unit"> | null
): number {
  if (fromUnit === toUnit) return roundPrepQty(qty);

  if (fromUnit === "kg" && toUnit === "g") {
    return roundPrepQty(qty * 1000);
  }
  if (fromUnit === "g" && toUnit === "kg") {
    return roundPrepQty(qty / 1000);
  }
  if (fromUnit === "liter" && toUnit === "ml") {
    return roundPrepQty(qty * 1000);
  }
  if (fromUnit === "ml" && toUnit === "liter") {
    return roundPrepQty(qty / 1000);
  }

  if (
    item?.conversion_factor &&
    item.conversion_factor > 0 &&
    item.conversion_from_unit &&
    item.conversion_to_unit
  ) {
    if (item.conversion_from_unit === fromUnit && item.conversion_to_unit === toUnit) {
      return roundPrepQty(qty * item.conversion_factor);
    }
    if (item.conversion_from_unit === toUnit && item.conversion_to_unit === fromUnit) {
      return roundPrepQty(qty / item.conversion_factor);
    }
  }

  throw new Error(
    `Cannot convert incompatible units (${fromUnit} to ${toUnit}) without an explicit item conversion factor.`
  );
}

/**
 * Computes Closing = Opening + Prepared - Used - Wastage.
 * Returns null if opening/prepared/used/wastage are all unentered (null).
 */
export function calculatePrepClosing(
  opening: number | null | undefined,
  prepared: number | null | undefined,
  used: number | null | undefined,
  wastage: number | null | undefined
): number | null {
  if (
    opening === null ||
    opening === undefined ||
    prepared === null ||
    prepared === undefined ||
    used === null ||
    used === undefined ||
    wastage === null ||
    wastage === undefined
  ) {
    return null;
  }
  return roundPrepQty(Number(opening) + Number(prepared) - Number(used) - Number(wastage));
}

export function isEntryComplete(entry: {
  opening_qty: number | null | undefined;
  prepared_qty: number | null | undefined;
  used_qty: number | null | undefined;
  wastage_qty: number | null | undefined;
}): boolean {
  return (
    entry.opening_qty !== null &&
    entry.opening_qty !== undefined &&
    entry.prepared_qty !== null &&
    entry.prepared_qty !== undefined &&
    entry.used_qty !== null &&
    entry.used_qty !== undefined &&
    entry.wastage_qty !== null &&
    entry.wastage_qty !== undefined
  );
}

export function getDayNameFromDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return "";
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}

// ---------------------------------------------------------------------------
// EXACT 23 PREPARATION ITEMS SEED (11 Sauce + 12 Food)
// ---------------------------------------------------------------------------

export const DEFAULT_PREPARATION_CATEGORIES: PreparationCategory[] = [
  {
    id: "prep_cat_sauce",
    code: "A",
    name: "Sauce Preparation",
    display_order: 1,
    is_active: true,
  },
  {
    id: "prep_cat_food",
    code: "B",
    name: "Food Preparation",
    display_order: 2,
    is_active: true,
  },
];

export const DEFAULT_PREPARATION_ITEMS: PreparationItem[] = [
  // Section A – Sauce Preparation (11 items)
  { id: "prep_sauce_01", category_id: "prep_cat_sauce", item_number: 1, name: "Spiral Burger Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 1, is_active: true },
  { id: "prep_sauce_02", category_id: "prep_cat_sauce", item_number: 2, name: "Spiral Sando Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 2, is_active: true },
  { id: "prep_sauce_03", category_id: "prep_cat_sauce", item_number: 3, name: "Spiral Ranch", default_unit: "g", allowed_units: ["g", "kg"], display_order: 3, is_active: true },
  { id: "prep_sauce_04", category_id: "prep_cat_sauce", item_number: 4, name: "Spiral Sweet Ranch", default_unit: "g", allowed_units: ["g", "kg"], display_order: 4, is_active: true },
  { id: "prep_sauce_05", category_id: "prep_cat_sauce", item_number: 5, name: "Spiral Spicy Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 5, is_active: true },
  { id: "prep_sauce_06", category_id: "prep_cat_sauce", item_number: 6, name: "Korean Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 6, is_active: true },
  { id: "prep_sauce_07", category_id: "prep_cat_sauce", item_number: 7, name: "White Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 7, is_active: true },
  { id: "prep_sauce_08", category_id: "prep_cat_sauce", item_number: 8, name: "House Salsa", default_unit: "g", allowed_units: ["g", "kg"], display_order: 8, is_active: true },
  { id: "prep_sauce_09", category_id: "prep_cat_sauce", item_number: 9, name: "Double Cheese Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 9, is_active: true },
  { id: "prep_sauce_10", category_id: "prep_cat_sauce", item_number: 10, name: "Nachos Sauce", default_unit: "g", allowed_units: ["g", "kg"], display_order: 10, is_active: true },
  { id: "prep_sauce_11", category_id: "prep_cat_sauce", item_number: 11, name: "Pesto Paste", default_unit: "g", allowed_units: ["g", "kg"], display_order: 11, is_active: true },

  // Section B – Food Preparation (12 items)
  { id: "prep_food_01", category_id: "prep_cat_food", item_number: 1, name: "Burgers & Sandos", default_unit: "kg", allowed_units: ["kg", "pcs"], display_order: 1, is_active: true },
  { id: "prep_food_02", category_id: "prep_cat_food", item_number: 2, name: "Wings", default_unit: "kg", allowed_units: ["kg", "pcs"], display_order: 2, is_active: true },
  { id: "prep_food_03", category_id: "prep_cat_food", item_number: 3, name: "Popcorn", default_unit: "kg", allowed_units: ["kg", "g"], display_order: 3, is_active: true },
  { id: "prep_food_04", category_id: "prep_cat_food", item_number: 4, name: "Smash Patty", default_unit: "pcs", allowed_units: ["pcs"], display_order: 4, is_active: true },
  { id: "prep_food_05", category_id: "prep_cat_food", item_number: 5, name: "Mac and Cheese Chicken", default_unit: "portions", allowed_units: ["portions", "g"], display_order: 5, is_active: true },
  { id: "prep_food_06", category_id: "prep_cat_food", item_number: 6, name: "Steamed Chicken", default_unit: "kg", allowed_units: ["kg", "g"], display_order: 6, is_active: true },
  { id: "prep_food_07", category_id: "prep_cat_food", item_number: 7, name: "Spaghetti", default_unit: "g", allowed_units: ["g", "kg"], display_order: 7, is_active: true },
  { id: "prep_food_08", category_id: "prep_cat_food", item_number: 8, name: "Macaroni", default_unit: "g", allowed_units: ["g", "kg"], display_order: 8, is_active: true },
  { id: "prep_food_09", category_id: "prep_cat_food", item_number: 9, name: "Penne", default_unit: "g", allowed_units: ["g", "kg"], display_order: 9, is_active: true },
  { id: "prep_food_10", category_id: "prep_cat_food", item_number: 10, name: "Broccoli", default_unit: "g", allowed_units: ["g", "kg"], display_order: 10, is_active: true },
  { id: "prep_food_11", category_id: "prep_cat_food", item_number: 11, name: "Carrot", default_unit: "g", allowed_units: ["g", "kg"], display_order: 11, is_active: true },
  { id: "prep_food_12", category_id: "prep_cat_food", item_number: 12, name: "Corn", default_unit: "pcs", allowed_units: ["pcs", "g"], display_order: 12, is_active: true },
];
