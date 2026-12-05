import fs from "fs";
import path from "path";
import { getSupabaseAdminClient } from "./supabase/admin";

export * from "@/types/inventory";
import {
  InventoryCategory,
  InventoryIngredient,
  InventoryDay,
  InventoryDayStatus,
  InventoryDayItem,
  InventoryMovement,
  InventoryPurchaseRecord,
  InventoryDashboardData,
  DEFAULT_CATEGORIES,
  DEFAULT_INGREDIENTS,
  getKolkataDateString,
  calculateUsedQty,
  calculateWeightedAverageCost,
  calculateFifoAllocation,
  StockBatch,
} from "@/types/inventory";

// ---------------------------------------------------------
// LOCAL FALLBACK STORE (Resilient Dual-Mode Operation)
// ---------------------------------------------------------

interface LocalStoreSchema {
  categories: InventoryCategory[];
  ingredients: InventoryIngredient[];
  days: InventoryDay[];
  dayItems: InventoryDayItem[];
  movements: InventoryMovement[];
  purchases: InventoryPurchaseRecord[];
  stockBatches?: StockBatch[];
  priceHistory?: any[];
}

function getLocalStorePath(): string {
  const p1 = path.join(process.cwd(), "src", "data", "inventory_store.json");
  if (fs.existsSync(/*turbopackIgnore: true*/ p1)) return p1;
  const p2 = path.join(
    process.cwd(),
    "menu-card",
    "src",
    "data",
    "inventory_store.json",
  );
  if (fs.existsSync(/*turbopackIgnore: true*/ p2)) return p2;
  return p1;
}

function readLocalStore(): LocalStoreSchema {
  const filePath = getLocalStorePath();
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (!parsed.purchases) parsed.purchases = [];
      if (!parsed.stockBatches) parsed.stockBatches = [];
      return parsed;
    }
  } catch (err) {
    console.warn(
      "Failed reading local inventory store, initializing fresh defaults:",
      err,
    );
  }

  const initialStore: LocalStoreSchema = {
    categories: [...DEFAULT_CATEGORIES],
    ingredients: [...DEFAULT_INGREDIENTS],
    days: [],
    dayItems: [],
    movements: [],
    purchases: [],
    stockBatches: [],
  };

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(initialStore, null, 2), "utf-8");
  } catch {}

  return initialStore;
}

function writeLocalStore(store: LocalStoreSchema): void {
  const filePath = getLocalStorePath();
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2), "utf-8");
  } catch (err) {
    console.error("Error writing to local inventory store:", err);
  }
}

// ---------------------------------------------------------
// DATABASE / FALLBACK ABSTRACTION LAYER
// ---------------------------------------------------------

async function isSupabaseAvailable(): Promise<boolean> {
  try {
    const admin = getSupabaseAdminClient() as any;
    const { error } = await admin
      .from("inventory_categories")
      .select("id")
      .limit(1);
    if (error) {
      // Missing table or schema error
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// 1. Categories
export async function getInventoryCategories(): Promise<InventoryCategory[]> {
  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      const { data, error } = await admin
        .from("inventory_categories")
        .select("*")
        .eq("is_active", true)
        .order("display_order", { ascending: true });
      if (!error && data && data.length > 0) return data as InventoryCategory[];
    } catch {}
  }
  const store = readLocalStore();
  return store.categories
    .filter((c) => c.is_active)
    .sort((a, b) => a.display_order - b.display_order);
}

export async function createInventoryCategory(
  category: Omit<InventoryCategory, "id" | "created_at" | "updated_at">,
): Promise<InventoryCategory> {
  const id = `cat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const newCat: InventoryCategory = {
    id,
    ...category,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      const { data, error } = await admin
        .from("inventory_categories")
        .insert(newCat)
        .select()
        .single();
      if (!error && data) return data as InventoryCategory;
    } catch {}
  }

  const store = readLocalStore();
  store.categories.push(newCat);
  writeLocalStore(store);
  return newCat;
}

export async function updateInventoryCategory(
  id: string,
  patch: Partial<InventoryCategory>,
): Promise<InventoryCategory | null> {
  const now = new Date().toISOString();
  const cleanPatch: Partial<InventoryCategory> = {};
  if (patch.code !== undefined) cleanPatch.code = String(patch.code).trim().toUpperCase();
  if (patch.name !== undefined) cleanPatch.name = String(patch.name).trim();
  if (patch.display_order !== undefined) cleanPatch.display_order = Number(patch.display_order);
  if (patch.is_active !== undefined) cleanPatch.is_active = Boolean(patch.is_active);

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("inventory_categories")
      .update({ ...cleanPatch, updated_at: now })
      .eq("id", id)
      .select()
      .single();
    if (error) {
      throw new Error(`Failed to update category: ${error.message}`);
    }
    if (data && cleanPatch.name) {
      try {
        await admin
          .from("inventory_day_items")
          .update({ category_name: cleanPatch.name, updated_at: now })
          .eq("category_id", id);
      } catch {}
    }
    if (data) return data as InventoryCategory;
    return null;
  }

  const store = readLocalStore();
  const idx = store.categories.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  store.categories[idx] = {
    ...store.categories[idx],
    ...cleanPatch,
    updated_at: now,
  };
  writeLocalStore(store);
  return store.categories[idx];
}

// 2. Ingredients
export async function getInventoryIngredients(
  categoryId?: string,
): Promise<InventoryIngredient[]> {
  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      let query = admin
        .from("inventory_ingredients")
        .select("*")
        .eq("is_active", true)
        .order("display_order", { ascending: true });
      if (categoryId) {
        query = query.eq("category_id", categoryId);
      }
      const { data, error } = await query;
      if (!error && data && data.length > 0)
        return data as InventoryIngredient[];
    } catch {}
  }

  const store = readLocalStore();
  let list = store.ingredients.filter((i) => i.is_active);
  if (categoryId) {
    list = list.filter((i) => i.category_id === categoryId);
  }
  return list.sort((a, b) => a.display_order - b.display_order);
}

export async function createInventoryIngredient(
  item: Omit<
    InventoryIngredient,
    "id" | "item_number" | "created_at" | "updated_at"
  >,
): Promise<InventoryIngredient> {
  const now = new Date().toISOString();
  const parsedCost =
    item.cost_per_unit !== undefined &&
    item.cost_per_unit !== null &&
    !isNaN(Number(item.cost_per_unit))
      ? Number(item.cost_per_unit)
      : null;

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: existingMax } = await admin
      .from("inventory_ingredients")
      .select("item_number")
      .order("item_number", { ascending: false })
      .limit(1);
    const maxNum =
      existingMax && existingMax.length > 0
        ? Number(existingMax[0].item_number || 0)
        : 0;
    const nextNumber = maxNum + 1;
    const id = `ing_${nextNumber}_${Math.random().toString(36).slice(2, 6)}`;

    const dbPayload = {
      id,
      item_number: nextNumber,
      name: item.name.trim(),
      category_id: item.category_id,
      unit: item.unit.trim(),
      cost_per_unit: parsedCost,
      purchase_unit: item.purchase_unit || null,
      package_conversion_ratio: item.package_conversion_ratio ?? null,
      min_stock_level: Number(item.min_stock_level) || 0,
      display_order: item.display_order || nextNumber,
      is_active: true,
      notes: item.notes || null,
      created_at: now,
      updated_at: now,
    };

    const { data, error } = await admin
      .from("inventory_ingredients")
      .insert(dbPayload)
      .select()
      .single();
    if (error || !data) {
      throw new Error(error?.message || "Failed to create ingredient in Supabase");
    }

    // Attach to any existing unfinalized days (today / future)
    try {
      const todayStr = getKolkataDateString();
      const { data: openDays } = await admin
        .from("inventory_days")
        .select("id, total_active_ingredients")
        .gte("date", todayStr)
        .neq("status", "FINALIZED");
      const { data: cat } = await admin
        .from("inventory_categories")
        .select("name")
        .eq("id", dbPayload.category_id)
        .maybeSingle();

      if (openDays && openDays.length > 0) {
        for (const d of openDays) {
          await admin.from("inventory_day_items").upsert({
            id: `item_${d.id}_${dbPayload.id}`,
            inventory_day_id: d.id,
            ingredient_id: dbPayload.id,
            ingredient_number: dbPayload.item_number,
            ingredient_name: dbPayload.name,
            category_id: dbPayload.category_id,
            category_name: cat?.name || "Other",
            unit: dbPayload.unit,
            opening_qty: 0,
            purchased_qty: 0,
            wastage_qty: 0,
            closing_actual_qty: null,
            calculated_used_qty: null,
            unit_cost: parsedCost,
            is_counted: false,
            created_at: now,
            updated_at: now,
          });
          await admin
            .from("inventory_days")
            .update({
              total_active_ingredients: (d.total_active_ingredients || 0) + 1,
              updated_at: now,
            })
            .eq("id", d.id);
        }
      }
    } catch {}

    return data as InventoryIngredient;
  }

  const store = readLocalStore();
  const nextNumber =
    store.ingredients.reduce((max, i) => Math.max(max, i.item_number || 0), 0) +
    1;
  const id = `ing_${nextNumber}_${Math.random().toString(36).slice(2, 6)}`;

  const newIng: InventoryIngredient = {
    id,
    item_number: nextNumber,
    ...item,
    cost_per_unit: parsedCost,
    is_active: true,
    display_order: item.display_order || nextNumber,
    created_at: now,
    updated_at: now,
  };

  store.ingredients.push(newIng);

  // Reconcile into today's active local day if present
  const todayStr = getKolkataDateString();
  const todayDay = store.days.find((d) => d.date === todayStr);
  if (todayDay) {
    const cat = store.categories.find((c) => c.id === newIng.category_id);
    const dayItem: InventoryDayItem = {
      id: `item_${todayDay.id}_${newIng.id}`,
      inventory_day_id: todayDay.id,
      ingredient_id: newIng.id,
      ingredient_number: newIng.item_number,
      ingredient_name: newIng.name,
      category_id: newIng.category_id,
      category_name: cat?.name || "Other",
      unit: newIng.unit,
      opening_qty: 0,
      purchased_qty: 0,
      wastage_qty: 0,
      closing_actual_qty: null,
      calculated_used_qty: null,
      unit_cost: parsedCost,
      is_counted: false,
      created_at: now,
      updated_at: now,
    };
    store.dayItems.push(dayItem);
    todayDay.total_active_ingredients =
      (todayDay.total_active_ingredients || 0) + 1;
  }

  writeLocalStore(store);
  return newIng;
}

export async function updateInventoryIngredient(
  id: string,
  patch: Partial<InventoryIngredient>,
): Promise<InventoryIngredient | null> {
  const now = new Date().toISOString();
  const parsedCost =
    patch.cost_per_unit !== undefined
      ? patch.cost_per_unit === null ||
        patch.cost_per_unit === ("" as any) ||
        isNaN(Number(patch.cost_per_unit))
        ? null
        : Number(patch.cost_per_unit)
      : undefined;

  // Whitelist strictly valid DB columns
  const dbPatch: Record<string, any> = { updated_at: now };
  if (patch.name !== undefined && patch.name !== null)
    dbPatch.name = String(patch.name).trim();
  if (patch.category_id !== undefined && patch.category_id !== null)
    dbPatch.category_id = patch.category_id;
  if (patch.unit !== undefined && patch.unit !== null)
    dbPatch.unit = String(patch.unit).trim();
  if (parsedCost !== undefined) dbPatch.cost_per_unit = parsedCost;
  if (patch.purchase_unit !== undefined)
    dbPatch.purchase_unit = patch.purchase_unit || null;
  if (patch.package_conversion_ratio !== undefined)
    dbPatch.package_conversion_ratio =
      patch.package_conversion_ratio !== null
        ? Number(patch.package_conversion_ratio)
        : null;
  if (patch.min_stock_level !== undefined)
    dbPatch.min_stock_level = Number(patch.min_stock_level) || 0;
  if (patch.display_order !== undefined)
    dbPatch.display_order = Number(patch.display_order);
  if (patch.is_active !== undefined)
    dbPatch.is_active = Boolean(patch.is_active);
  if (patch.notes !== undefined) dbPatch.notes = patch.notes || null;

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: existing, error: fetchErr } = await admin
      .from("inventory_ingredients")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) {
      throw new Error(`Database error loading ingredient: ${fetchErr.message}`);
    }
    if (!existing) {
      return null;
    }

    const { data: updated, error: updateErr } = await admin
      .from("inventory_ingredients")
      .update(dbPatch)
      .eq("id", id)
      .select()
      .single();

    if (updateErr || !updated) {
      throw new Error(
        `Failed to save ingredient details: ${updateErr?.message || "Unknown error"}`,
      );
    }

    // Sync Name, Unit, Category to inventory_day_items and inventory_purchases
    const dayItemSync: Record<string, any> = { updated_at: now };
    if (dbPatch.name) dayItemSync.ingredient_name = dbPatch.name;
    if (dbPatch.unit) dayItemSync.unit = dbPatch.unit;
    if (dbPatch.category_id) {
      dayItemSync.category_id = dbPatch.category_id;
      const { data: cat } = await admin
        .from("inventory_categories")
        .select("name")
        .eq("id", dbPatch.category_id)
        .maybeSingle();
      if (cat?.name) dayItemSync.category_name = cat.name;
    }

    if (Object.keys(dayItemSync).length > 1) {
      try {
        await admin
          .from("inventory_day_items")
          .update(dayItemSync)
          .eq("ingredient_id", id);
      } catch {}
    }

    if (dbPatch.name || dbPatch.unit) {
      const purchaseSync: Record<string, any> = {};
      if (dbPatch.name) purchaseSync.ingredient_name = dbPatch.name;
      if (dbPatch.unit) purchaseSync.unit = dbPatch.unit;
      try {
        await admin
          .from("inventory_purchases")
          .update(purchaseSync)
          .eq("ingredient_id", id);
      } catch {}
    }

    // Recompute unfinalized day items if base cost changed
    if (parsedCost !== undefined) {
      try {
        const { data: unfinalizedDays } = await admin
          .from("inventory_days")
          .select("id, date")
          .neq("status", "FINALIZED");
        if (unfinalizedDays && unfinalizedDays.length > 0) {
          for (const d of unfinalizedDays) {
            const { data: dItem } = await admin
              .from("inventory_day_items")
              .select("*")
              .eq("inventory_day_id", d.id)
              .eq("ingredient_id", id)
              .maybeSingle();
            if (dItem) {
              const { data: dayPurchases } = await admin
                .from("inventory_purchases")
                .select("*")
                .eq("date", d.date)
                .eq("ingredient_id", id);
              if (!dayPurchases || dayPurchases.length === 0) {
                const fifoRes = computeItemFifoValuation(
                  dItem as InventoryDayItem,
                  undefined,
                  parsedCost,
                  [],
                  d.date,
                );
                await admin
                  .from("inventory_day_items")
                  .update({
                    unit_cost: fifoRes.unitCost,
                    opening_stock_value: fifoRes.openingStockValue,
                    available_batches: fifoRes.availableBatches,
                    closing_batches: fifoRes.closingBatches,
                    closing_stock_value: fifoRes.closingStockValue,
                    used_cost: fifoRes.usedCost,
                    wastage_cost: fifoRes.wastageCost,
                    used_breakdown: fifoRes.usedBreakdown || null,
                    closing_breakdown: fifoRes.closingBreakdown || null,
                    wastage_breakdown: fifoRes.wastageBreakdown || null,
                    updated_at: now,
                  })
                  .eq("id", dItem.id);
              }
            }
          }
        }
      } catch {}
    }

    return updated as InventoryIngredient;
  }

  const store = readLocalStore();
  const idx = store.ingredients.findIndex((i) => i.id === id);
  if (idx === -1) return null;

  const finalCost =
    parsedCost !== undefined ? parsedCost : store.ingredients[idx].cost_per_unit;

  const updatedIngredient: InventoryIngredient = {
    ...store.ingredients[idx],
    ...dbPatch,
    cost_per_unit: finalCost,
    updated_at: now,
  };

  store.ingredients[idx] = updatedIngredient;

  if (dbPatch.unit) {
    for (const item of store.dayItems) {
      if (item.ingredient_id === id) item.unit = dbPatch.unit;
    }
    for (const p of store.purchases) {
      if (p.ingredient_id === id) p.unit = dbPatch.unit;
    }
  }
  if (dbPatch.name) {
    for (const item of store.dayItems) {
      if (item.ingredient_id === id) item.ingredient_name = dbPatch.name;
    }
  }
  if (dbPatch.category_id) {
    const targetCategory = store.categories.find(
      (c) => c.id === dbPatch.category_id,
    );
    if (targetCategory) {
      for (const item of store.dayItems) {
        if (item.ingredient_id === id) {
          item.category_id = dbPatch.category_id;
          item.category_name = targetCategory.name;
        }
      }
    }
  }

  if (parsedCost !== undefined) {
    const finalizedDayIds = new Set(
      store.days.filter((d) => d.status === "FINALIZED").map((d) => d.id),
    );
    for (const item of store.dayItems) {
      if (
        item.ingredient_id === id &&
        !finalizedDayIds.has(item.inventory_day_id)
      ) {
        const hasPurchasesToday =
          item.purchase_entries && item.purchase_entries.length > 0;
        if (!hasPurchasesToday) {
          const dayObj = store.days.find((d) => d.id === item.inventory_day_id);
          const fifoRes = computeItemFifoValuation(
            item,
            undefined,
            finalCost,
            [],
            dayObj?.date || getKolkataDateString(),
          );
          item.unit_cost = fifoRes.unitCost;
          item.opening_stock_value = fifoRes.openingStockValue;
          item.available_batches = fifoRes.availableBatches;
          item.closing_batches = fifoRes.closingBatches;
          item.closing_stock_value = fifoRes.closingStockValue;
          item.used_cost = fifoRes.usedCost;
          item.wastage_cost = fifoRes.wastageCost;
        }
      }
    }
  }

  writeLocalStore(store);
  return store.ingredients[idx];
}

export async function archiveInventoryIngredient(id: string): Promise<boolean> {
  const updated = await updateInventoryIngredient(id, { is_active: false });
  if (!updated) return false;

  // Remove the archived ingredient from any unfinalized (DRAFT/COUNTING) daily registers
  // while preserving historical FINALIZED registers intact.
  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: openDays } = await admin
      .from("inventory_days")
      .select("id")
      .neq("status", "FINALIZED");
    const openDayIds = (openDays || []).map((d: any) => d.id);
    if (openDayIds.length > 0) {
      await admin
        .from("inventory_day_items")
        .delete()
        .eq("ingredient_id", id)
        .in("inventory_day_id", openDayIds);
    }
  } else {
    const store = readLocalStore();
    const finalizedIds = new Set(
      store.days.filter((d) => d.status === "FINALIZED").map((d) => d.id)
    );
    store.dayItems = store.dayItems.filter(
      (di) => !(di.ingredient_id === id && !finalizedIds.has(di.inventory_day_id))
    );
    writeLocalStore(store);
  }

  return true;
}

// ---------------------------------------------------------
// FIFO BATCH CONTEXT & VALUATION HELPERS
// ---------------------------------------------------------

export function getPreviousFinalizedDayContext(
  store: LocalStoreSchema,
  beforeDate: string,
): {
  prevDay: InventoryDay | undefined;
  prevClosingMap: Record<string, number>;
  prevCostMap: Record<string, number | null>;
  prevClosingBatchesMap: Record<string, StockBatch[]>;
} {
  const previousFinalizedDays = store.days
    .filter((d) => d.date < beforeDate && d.status === "FINALIZED")
    .sort((a, b) => b.date.localeCompare(a.date));
  const prevDay = previousFinalizedDays[0];

  const prevClosingMap: Record<string, number> = {};
  const prevCostMap: Record<string, number | null> = {};
  const prevClosingBatchesMap: Record<string, StockBatch[]> = {};

  if (prevDay) {
    const prevItems = store.dayItems.filter(
      (di) => di.inventory_day_id === prevDay.id,
    );
    for (const pi of prevItems) {
      if (
        pi.closing_actual_qty !== null &&
        pi.closing_actual_qty !== undefined &&
        !isNaN(Number(pi.closing_actual_qty))
      ) {
        prevClosingMap[pi.ingredient_id] = Number(pi.closing_actual_qty);
      }
      if (
        pi.unit_cost !== null &&
        pi.unit_cost !== undefined &&
        !isNaN(Number(pi.unit_cost))
      ) {
        prevCostMap[pi.ingredient_id] = Number(pi.unit_cost);
      }
      if (
        pi.closing_batches &&
        Array.isArray(pi.closing_batches) &&
        pi.closing_batches.length > 0
      ) {
        prevClosingBatchesMap[pi.ingredient_id] = pi.closing_batches;
      }
    }
  }

  return { prevDay, prevClosingMap, prevCostMap, prevClosingBatchesMap };
}

/**
 * Core FIFO Batch Allocation and Stock Valuation Engine
 * Never averages purchase prices.
 * Consumes oldest batches first for wastage and usage.
 * Calculates used_cost and closing_stock_value from actual batches.
 * Preserves batch unit costs and purchase histories without averaging.
 */
export function computeItemFifoValuation(
  item: InventoryDayItem,
  prevClosingBatches: StockBatch[] | undefined,
  fallbackCost: number | null | undefined,
  dayPurchases: InventoryPurchaseRecord[],
  targetDate: string,
): {
  availableBatches: StockBatch[];
  closingBatches: StockBatch[];
  usedCost: number | null;
  closingStockValue: number | null;
  wastageCost: number | null;
  openingStockValue: number;
  totalPurchaseCost: number;
  unitCost: number | null;
  latestPurchasePrice: number | null;
  usedBreakdown?: string;
  closingBreakdown?: string;
  wastageBreakdown?: string;
} {
  // 1. Build opening batches
  let openingBatches: StockBatch[] = [];
  if (prevClosingBatches && prevClosingBatches.length > 0) {
    const totalPrevQty = prevClosingBatches.reduce(
      (acc, b) => acc + (b.remaining_qty || 0),
      0,
    );
    // If opening qty matches carry-forward, carry forward the exact remaining batches
    if (Math.abs(totalPrevQty - item.opening_qty) < 0.001) {
      openingBatches = prevClosingBatches.map((b) => ({
        ...b,
        remaining_qty: Number(b.remaining_qty.toFixed(4)),
        remaining_value: Number((b.remaining_qty * b.unit_cost).toFixed(2)),
      }));
    } else if (item.opening_qty > 0) {
      const prevWeightedAvg =
        totalPrevQty > 0
          ? Number(
              (
                prevClosingBatches.reduce(
                  (acc, b) => acc + (b.remaining_qty || 0) * (b.unit_cost || 0),
                  0,
                ) / totalPrevQty
              ).toFixed(2),
            )
          : null;
      const unitCost =
        fallbackCost !== null && fallbackCost !== undefined
          ? Number(fallbackCost)
          : (prevWeightedAvg ?? prevClosingBatches[0]?.unit_cost ?? 0);
      openingBatches = [
        {
          id: `batch_open_${item.ingredient_id}_${targetDate}`,
          ingredient_id: item.ingredient_id,
          batch_type: "OPENING",
          date: targetDate,
          created_at: `${targetDate}T00:00:00.000Z`,
          original_qty: item.opening_qty,
          remaining_qty: item.opening_qty,
          unit: item.unit,
          unit_cost: unitCost,
          remaining_value: Number((item.opening_qty * unitCost).toFixed(2)),
          notes: "Manual Opening Stock",
        },
      ];
    }
  } else if (item.opening_qty > 0) {
    const unitCost =
      fallbackCost !== null && fallbackCost !== undefined ? Number(fallbackCost) : 0;
    openingBatches = [
      {
        id: `batch_open_${item.ingredient_id}_${targetDate}`,
        ingredient_id: item.ingredient_id,
        batch_type: "OPENING",
        date: targetDate,
        created_at: `${targetDate}T00:00:00.000Z`,
        original_qty: item.opening_qty,
        remaining_qty: item.opening_qty,
        unit: item.unit,
        unit_cost: unitCost,
        remaining_value: Number((item.opening_qty * unitCost).toFixed(2)),
        notes: "Opening Stock",
      },
    ];
  }

  // 2. Build today's purchase batches
  const sortedPurchases = [...dayPurchases].sort((a, b) => {
    const c1 = (a.created_at || a.date).localeCompare(b.created_at || b.date);
    if (c1 !== 0) return c1;
    return a.id.localeCompare(b.id);
  });

  const purchaseBatches: StockBatch[] = sortedPurchases.map((p) => ({
    id: `batch_purch_${p.id}`,
    ingredient_id: p.ingredient_id,
    batch_type: "PURCHASE",
    date: p.date,
    created_at: p.created_at || `${p.date}T12:00:00.000Z`,
    original_qty: p.quantity,
    remaining_qty: p.quantity,
    unit: p.unit || item.unit,
    unit_cost: p.price_per_unit,
    remaining_value: Number((p.quantity * p.price_per_unit).toFixed(2)),
    purchase_id: p.id,
    supplier: p.supplier || undefined,
    notes: p.notes || undefined,
  }));

  const availableBatches: StockBatch[] = [
    ...openingBatches,
    ...purchaseBatches,
  ];

  const openingStockValue = Number(
    openingBatches.reduce((acc, b) => acc + b.remaining_value, 0).toFixed(2),
  );
  const totalPurchaseCost = Number(
    purchaseBatches.reduce((acc, b) => acc + b.remaining_value, 0).toFixed(2),
  );
  const latestPurchasePrice =
    purchaseBatches.length > 0
      ? purchaseBatches[purchaseBatches.length - 1].unit_cost
      : null;

  const hasPricing =
    (prevClosingBatches && prevClosingBatches.some((b) => (b.unit_cost || 0) > 0)) ||
    (fallbackCost !== null && fallbackCost !== undefined) ||
    purchaseBatches.length > 0;

  // 3. FIFO Allocation
  if (
    item.closing_actual_qty !== null &&
    item.closing_actual_qty !== undefined
  ) {
    const calculatedUsed = calculateUsedQty(
      item.opening_qty,
      item.purchased_qty,
      item.wastage_qty,
      item.closing_actual_qty,
    );

    const fifo = calculateFifoAllocation(
      availableBatches,
      item.wastage_qty,
      calculatedUsed,
    );

    const effectiveUnitCost: number | null = !hasPricing
      ? null
      : fifo.closingStockQty > 0
      ? Number((fifo.closingStockValue / fifo.closingStockQty).toFixed(2))
      : (latestPurchasePrice ?? fallbackCost ?? null);

    return {
      availableBatches,
      closingBatches: fifo.remainingBatches,
      usedCost: hasPricing ? fifo.usedCost : null,
      closingStockValue: hasPricing ? fifo.closingStockValue : null,
      wastageCost: hasPricing && item.wastage_qty > 0 ? fifo.wastageCost : null,
      openingStockValue,
      totalPurchaseCost,
      unitCost: effectiveUnitCost,
      latestPurchasePrice,
      usedBreakdown: hasPricing ? fifo.usedBreakdown : undefined,
      closingBreakdown: hasPricing ? fifo.closingBreakdown : undefined,
      wastageBreakdown: hasPricing ? fifo.wastageBreakdown : undefined,
    };
  } else {
    let wastageCost: number | null = null;
    let wastageBreakdown: string | undefined = undefined;
    if (item.wastage_qty > 0) {
      const fifoWastage = calculateFifoAllocation(
        availableBatches,
        item.wastage_qty,
        0,
      );
      wastageCost = fifoWastage.wastageCost;
      wastageBreakdown = fifoWastage.wastageBreakdown;
    }

    return {
      availableBatches,
      closingBatches: availableBatches,
      usedCost: null,
      closingStockValue: null,
      wastageCost,
      openingStockValue,
      totalPurchaseCost,
      unitCost: latestPurchasePrice ?? fallbackCost ?? null,
      latestPurchasePrice,
      usedBreakdown: undefined,
      closingBreakdown: undefined,
      wastageBreakdown,
    };
  }
}

async function getPreviousFinalizedDayContextSupabase(
  admin: any,
  beforeDate: string,
): Promise<{
  prevDay: InventoryDay | undefined;
  prevClosingMap: Record<string, number>;
  prevCostMap: Record<string, number | null>;
  prevClosingBatchesMap: Record<string, StockBatch[]>;
}> {
  const prevClosingMap: Record<string, number> = {};
  const prevCostMap: Record<string, number | null> = {};
  const prevClosingBatchesMap: Record<string, StockBatch[]> = {};

  const { data: prevDays } = await admin
    .from("inventory_days")
    .select("*")
    .lt("date", beforeDate)
    .eq("status", "FINALIZED")
    .order("date", { ascending: false })
    .limit(1);

  const prevDay = prevDays && prevDays.length > 0 ? (prevDays[0] as InventoryDay) : undefined;

  if (prevDay) {
    const { data: prevItems } = await admin
      .from("inventory_day_items")
      .select("*")
      .eq("inventory_day_id", prevDay.id);

    if (prevItems && Array.isArray(prevItems)) {
      for (const pi of prevItems) {
        if (
          pi.closing_actual_qty !== null &&
          pi.closing_actual_qty !== undefined &&
          !isNaN(Number(pi.closing_actual_qty))
        ) {
          prevClosingMap[pi.ingredient_id] = Number(pi.closing_actual_qty);
        }
        if (
          pi.unit_cost !== null &&
          pi.unit_cost !== undefined &&
          !isNaN(Number(pi.unit_cost))
        ) {
          prevCostMap[pi.ingredient_id] = Number(pi.unit_cost);
        }
        if (
          pi.closing_batches &&
          Array.isArray(pi.closing_batches) &&
          pi.closing_batches.length > 0
        ) {
          prevClosingBatchesMap[pi.ingredient_id] = pi.closing_batches;
        }
      }
    }
  }

  return { prevDay, prevClosingMap, prevCostMap, prevClosingBatchesMap };
}

function buildDayItemDbRow(item: InventoryDayItem) {
  return {
    id: item.id,
    inventory_day_id: item.inventory_day_id,
    ingredient_id: item.ingredient_id,
    ingredient_number: item.ingredient_number,
    ingredient_name: item.ingredient_name,
    category_id: item.category_id,
    category_name: item.category_name,
    unit: item.unit,
    opening_qty: item.opening_qty ?? 0,
    purchased_qty: item.purchased_qty ?? 0,
    wastage_qty: item.wastage_qty ?? 0,
    closing_actual_qty: item.closing_actual_qty ?? null,
    calculated_used_qty: item.calculated_used_qty ?? null,
    unit_cost: item.unit_cost ?? null,
    opening_stock_value: item.opening_stock_value ?? 0,
    total_purchase_cost: item.total_purchase_cost ?? 0,
    closing_stock_value: item.closing_stock_value ?? null,
    used_cost: item.used_cost ?? null,
    wastage_cost: item.wastage_cost ?? null,
    used_breakdown: item.used_breakdown ?? null,
    closing_breakdown: item.closing_breakdown ?? null,
    wastage_breakdown: item.wastage_breakdown ?? null,
    latest_purchase_price: item.latest_purchase_price ?? null,
    avg_purchase_price: item.avg_purchase_price ?? null,
    purchase_entries: item.purchase_entries ?? [],
    available_batches: item.available_batches ?? [],
    closing_batches: item.closing_batches ?? [],
    is_counted: Boolean(item.is_counted),
    counted_by: item.counted_by ?? null,
    counted_at: item.counted_at ?? null,
    notes: item.notes ?? null,
    created_at: item.created_at || new Date().toISOString(),
    updated_at: item.updated_at || new Date().toISOString(),
  };
}

// 3. Daily Register Lifecycle & Carry-Forward
export async function getOrCreateDayRegister(
  dateStr?: string,
  staffName: string = "Staff",
): Promise<{
  day: InventoryDay;
  items: InventoryDayItem[];
  categories: InventoryCategory[];
}> {
  const targetDate = dateStr || getKolkataDateString();
  const categories = await getInventoryCategories();
  const ingredients = await getInventoryIngredients();
  const ingMap = new Map(ingredients.map((ing) => [ing.id, ing]));
  const catMap = new Map(categories.map((c) => [c.id, c.name]));

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const now = new Date().toISOString();
    const { prevDay, prevClosingMap, prevCostMap, prevClosingBatchesMap } =
      await getPreviousFinalizedDayContextSupabase(admin, targetDate);

    const { data: existingDay } = await admin
      .from("inventory_days")
      .select("*")
      .eq("date", targetDate)
      .maybeSingle();

    let day: InventoryDay;
    const dayId = existingDay ? existingDay.id : `day_${targetDate.replace(/-/g, "")}`;
    let items: InventoryDayItem[] = [];

    if (existingDay) {
      day = existingDay as InventoryDay;
      const { data: existingItems } = await admin
        .from("inventory_day_items")
        .select("*")
        .eq("inventory_day_id", day.id);
      const activeIngIds = new Set(ingredients.map((ing) => ing.id));
      items = ((existingItems || []) as InventoryDayItem[])
        .filter((it) => day.status === "FINALIZED" || activeIngIds.has(it.ingredient_id))
        .map((it) => ({
        ...it,
        opening_qty: Number(it.opening_qty) || 0,
        purchased_qty: Number(it.purchased_qty) || 0,
        wastage_qty: Number(it.wastage_qty) || 0,
        closing_actual_qty:
          it.closing_actual_qty !== null && it.closing_actual_qty !== undefined
            ? Number(it.closing_actual_qty)
            : null,
        calculated_used_qty:
          it.calculated_used_qty !== null && it.calculated_used_qty !== undefined
            ? Number(it.calculated_used_qty)
            : null,
        unit_cost:
          it.unit_cost !== null && it.unit_cost !== undefined
            ? Number(it.unit_cost)
            : null,
      }));

      const existingIngIds = new Set(items.map((i) => i.ingredient_id));
      const missing = ingredients.filter((ing) => !existingIngIds.has(ing.id));
      if (missing.length > 0) {
        const missingItems: InventoryDayItem[] = missing.map((ing) => ({
          id: `item_${day.id}_${ing.id}`,
          inventory_day_id: day.id,
          ingredient_id: ing.id,
          ingredient_number: ing.item_number,
          ingredient_name: ing.name,
          category_id: ing.category_id,
          category_name: catMap.get(ing.category_id) || "Other",
          unit: ing.unit,
          opening_qty:
            prevClosingMap[ing.id] !== undefined ? prevClosingMap[ing.id] : 0,
          purchased_qty: 0,
          wastage_qty: 0,
          closing_actual_qty: null,
          calculated_used_qty: null,
          is_counted: false,
          created_at: now,
          updated_at: now,
        }));
        items.push(...missingItems);
        day.total_active_ingredients = ingredients.length;
      }

      if (day.status !== "FINALIZED" && prevDay) {
        for (const item of items) {
          if (prevClosingMap[item.ingredient_id] !== undefined) {
            item.opening_qty = prevClosingMap[item.ingredient_id];
          }
        }
      }
    } else {
      day = {
        id: dayId,
        date: targetDate,
        status: "DRAFT",
        checked_by: staffName,
        total_active_ingredients: ingredients.length,
        counted_ingredients: 0,
        created_at: now,
        updated_at: now,
      };
      items = ingredients.map((ing) => ({
        id: `item_${dayId}_${ing.id}`,
        inventory_day_id: dayId,
        ingredient_id: ing.id,
        ingredient_number: ing.item_number,
        ingredient_name: ing.name,
        category_id: ing.category_id,
        category_name: catMap.get(ing.category_id) || "Other",
        unit: ing.unit,
        opening_qty:
          prevClosingMap[ing.id] !== undefined ? prevClosingMap[ing.id] : 0,
        purchased_qty: 0,
        wastage_qty: 0,
        closing_actual_qty: null,
        calculated_used_qty: null,
        is_counted: false,
        created_at: now,
        updated_at: now,
      }));
    }

    const { data: purchasesRaw } = await admin
      .from("inventory_purchases")
      .select("*")
      .eq("date", targetDate);
    const targetPurchases = ((purchasesRaw || []) as InventoryPurchaseRecord[]).map((p) => ({
      ...p,
      quantity: Number(p.quantity) || 0,
      price_per_unit: Number(p.price_per_unit) || 0,
      total_cost: Number(p.total_cost) || 0,
    }));

    let dayTotalClosing = 0;
    let dayTotalUsed = 0;
    let dayTotalWastage = 0;
    let dayTotalPurchase = 0;

    for (const item of items) {
      const itemPurchasesToday = targetPurchases.filter(
        (p) => p.ingredient_id === item.ingredient_id,
      );
      const ing = ingMap.get(item.ingredient_id);
      if (ing) {
        item.unit = ing.unit;
        item.ingredient_name = ing.name;
        item.ingredient_number = ing.item_number;
        item.category_id = ing.category_id;
        item.category_name = catMap.get(ing.category_id) || item.category_name;
      }

      if (itemPurchasesToday.length > 0) {
        item.purchased_qty = Number(
          itemPurchasesToday
            .reduce((sum, p) => sum + (p.quantity || 0), 0)
            .toFixed(3),
        );
      }
      item.purchase_entries = itemPurchasesToday;
      item.calculated_used_qty = calculateUsedQty(
        item.opening_qty,
        item.purchased_qty,
        item.wastage_qty,
        item.closing_actual_qty,
      );

      const prevBatches = prevClosingBatchesMap[item.ingredient_id];
      const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
      const prevWeightedAvg =
        prevBatches && prevBatches.length > 0
          ? (() => {
              const q = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0), 0);
              const v = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0) * (b.unit_cost || 0), 0);
              return q > 0 ? Number((v / q).toFixed(2)) : prevBatches[0].unit_cost;
            })()
          : null;
      const prevCost =
        prevWeightedAvg ?? prevCostMap[item.ingredient_id] ?? baseCost ?? null;

      const fifoRes = computeItemFifoValuation(
        item,
        prevBatches,
        prevCost,
        itemPurchasesToday,
        targetDate,
      );

      item.available_batches = fifoRes.availableBatches;
      item.closing_batches = fifoRes.closingBatches;
      item.opening_stock_value = fifoRes.openingStockValue;
      item.total_purchase_cost = fifoRes.totalPurchaseCost;
      item.latest_purchase_price =
        fifoRes.latestPurchasePrice ??
        (itemPurchasesToday.length > 0
          ? itemPurchasesToday[itemPurchasesToday.length - 1].price_per_unit
          : null);
      item.unit_cost = fifoRes.unitCost;
      item.closing_stock_value = fifoRes.closingStockValue;
      item.used_cost = fifoRes.usedCost;
      item.wastage_cost = fifoRes.wastageCost;
      item.used_breakdown = fifoRes.usedBreakdown;
      item.closing_breakdown = fifoRes.closingBreakdown;
      item.wastage_breakdown = fifoRes.wastageBreakdown;
      item.updated_at = now;

      if (item.closing_stock_value !== null && item.closing_stock_value !== undefined) {
        dayTotalClosing += item.closing_stock_value;
      }
      if (item.used_cost !== null && item.used_cost !== undefined) {
        dayTotalUsed += item.used_cost;
      }
      if (item.wastage_cost !== null && item.wastage_cost !== undefined) {
        dayTotalWastage += item.wastage_cost;
      }
      if (item.total_purchase_cost) {
        dayTotalPurchase += item.total_purchase_cost;
      }
    }

    day.counted_ingredients = items.filter((i) => i.is_counted).length;
    day.total_active_ingredients = items.length;
    day.total_closing_stock_value = Number(dayTotalClosing.toFixed(2));
    day.total_used_value = Number(dayTotalUsed.toFixed(2));
    day.total_wastage_value = Number(dayTotalWastage.toFixed(2));
    day.total_purchase_value = Number(dayTotalPurchase.toFixed(2));
    day.updated_at = now;

    await admin.from("inventory_days").upsert({
      id: day.id,
      date: day.date,
      status: day.status,
      checked_by: day.checked_by,
      finalized_by: day.finalized_by ?? null,
      finalized_at: day.finalized_at ?? null,
      total_active_ingredients: day.total_active_ingredients,
      counted_ingredients: day.counted_ingredients,
      total_closing_stock_value: day.total_closing_stock_value,
      total_used_value: day.total_used_value,
      total_wastage_value: day.total_wastage_value,
      total_purchase_value: day.total_purchase_value,
      notes: day.notes ?? null,
      created_at: day.created_at || now,
      updated_at: now,
    });

    if (items.length > 0) {
      const dbRows = items.map(buildDayItemDbRow);
      await admin
        .from("inventory_day_items")
        .upsert(dbRows, { onConflict: "id" });
    }

    return {
      day,
      items: items.sort((a, b) => a.ingredient_number - b.ingredient_number),
      categories,
    };
  }

  const store = readLocalStore();
  if (!store.purchases) store.purchases = [];

  // 1. Locate the latest previous FINALIZED day context
  const { prevDay, prevClosingMap, prevCostMap, prevClosingBatchesMap } =
    getPreviousFinalizedDayContext(store, targetDate);

  let day = store.days.find((d) => d.date === targetDate);
  const dayId = day ? day.id : `day_${targetDate.replace(/-/g, "")}`;

  let items: InventoryDayItem[] = [];

  if (day) {
    const activeIngIds = new Set(ingredients.map((ing) => ing.id));
    items = store.dayItems.filter(
      (di) =>
        di.inventory_day_id === day!.id &&
        (day!.status === "FINALIZED" || activeIngIds.has(di.ingredient_id))
    );
    const existingIngIds = new Set(items.map((i) => i.ingredient_id));
    const missing = ingredients.filter((ing) => !existingIngIds.has(ing.id));

    if (missing.length > 0) {
      const missingItems: InventoryDayItem[] = missing.map((ing) => ({
        id: `item_${day!.id}_${ing.id}`,
        inventory_day_id: day!.id,
        ingredient_id: ing.id,
        ingredient_number: ing.item_number,
        ingredient_name: ing.name,
        category_id: ing.category_id,
        category_name: catMap.get(ing.category_id) || "Other",
        unit: ing.unit,
        opening_qty:
          prevClosingMap[ing.id] !== undefined ? prevClosingMap[ing.id] : 0,
        purchased_qty: 0,
        wastage_qty: 0,
        closing_actual_qty: null,
        calculated_used_qty: null,
        is_counted: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }));
      store.dayItems.push(...missingItems);
      items.push(...missingItems);
      day.total_active_ingredients = ingredients.length;
    }

    // If day is still in DRAFT, synchronize opening balances from previous finalized day
    if (day.status !== "FINALIZED" && prevDay) {
      for (const item of items) {
        if (prevClosingMap[item.ingredient_id] !== undefined) {
          item.opening_qty = prevClosingMap[item.ingredient_id];
          item.calculated_used_qty = calculateUsedQty(
            item.opening_qty,
            item.purchased_qty,
            item.wastage_qty,
            item.closing_actual_qty,
          );
        }
      }
    }
  } else {
    // Create fresh day
    const newDay: InventoryDay = {
      id: dayId,
      date: targetDate,
      status: "DRAFT",
      checked_by: staffName,
      total_active_ingredients: ingredients.length,
      counted_ingredients: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    items = ingredients.map((ing) => {
      const opening =
        prevClosingMap[ing.id] !== undefined ? prevClosingMap[ing.id] : 0;
      return {
        id: `item_${dayId}_${ing.id}`,
        inventory_day_id: dayId,
        ingredient_id: ing.id,
        ingredient_number: ing.item_number,
        ingredient_name: ing.name,
        category_id: ing.category_id,
        category_name: catMap.get(ing.category_id) || "Other",
        unit: ing.unit,
        opening_qty: opening,
        purchased_qty: 0,
        wastage_qty: 0,
        closing_actual_qty: null,
        calculated_used_qty: null,
        is_counted: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    });

    store.days.push(newDay);
    store.dayItems.push(...items);
    day = newDay;
  }

  // 2. Load purchases and compute FIFO valuations
  const targetPurchases = store.purchases.filter((p) => p.date === targetDate);
  const allPurchasesForIngredients = store.purchases;

  let dayTotalClosing = 0;
  let dayTotalUsed = 0;
  let dayTotalWastage = 0;
  let dayTotalPurchase = 0;
  let hasIncompleteValuation = false;

  for (const item of items) {
    const itemPurchasesToday = targetPurchases.filter(
      (p) => p.ingredient_id === item.ingredient_id,
    );
    const allItemPurchases = allPurchasesForIngredients.filter(
      (p) => p.ingredient_id === item.ingredient_id,
    );
    const ing = ingMap.get(item.ingredient_id);

    // CRITICAL: Always synchronize ingredient definition (Unit, Name, Category) from Master Catalog
    if (ing) {
      item.unit = ing.unit;
      item.ingredient_name = ing.name;
      item.ingredient_number = ing.item_number;
      item.category_id = ing.category_id;
      item.category_name = catMap.get(ing.category_id) || item.category_name;
    }

    // If purchases were recorded via Add Purchase, enforce purchased_qty to match exact sum
    if (itemPurchasesToday.length > 0) {
      item.purchased_qty = Number(
        itemPurchasesToday
          .reduce((sum, p) => sum + (p.quantity || 0), 0)
          .toFixed(3),
      );
    }
    item.purchase_entries = itemPurchasesToday;

    item.calculated_used_qty = calculateUsedQty(
      item.opening_qty,
      item.purchased_qty,
      item.wastage_qty,
      item.closing_actual_qty,
    );

    const prevBatches = prevClosingBatchesMap[item.ingredient_id];
    const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
    const prevCost =
      (prevBatches && prevBatches.length > 0)
        ? (prevBatches[0].unit_cost ?? prevCostMap[item.ingredient_id] ?? baseCost)
        : (prevCostMap[item.ingredient_id] ?? baseCost ?? null);

    const fifoRes = computeItemFifoValuation(
      item,
      prevBatches,
      prevCost,
      itemPurchasesToday,
      targetDate,
    );

    item.available_batches = fifoRes.availableBatches;
    item.closing_batches = fifoRes.closingBatches;
    item.opening_stock_value = fifoRes.openingStockValue;
    item.total_purchase_cost = fifoRes.totalPurchaseCost;
    item.latest_purchase_price =
      fifoRes.latestPurchasePrice ??
      (itemPurchasesToday.length > 0
        ? itemPurchasesToday[itemPurchasesToday.length - 1].price_per_unit
        : null);
    item.unit_cost = fifoRes.unitCost;
    item.closing_stock_value = fifoRes.closingStockValue;
    item.used_cost = fifoRes.usedCost;
    item.wastage_cost = fifoRes.wastageCost;
    item.used_breakdown = fifoRes.usedBreakdown;
    item.closing_breakdown = fifoRes.closingBreakdown;
    item.wastage_breakdown = fifoRes.wastageBreakdown;
    item.wastage_cost = fifoRes.wastageCost;

    if (item.closing_stock_value !== null) {
      dayTotalClosing += item.closing_stock_value;
    } else if (item.closing_actual_qty !== null && item.unit_cost == null) {
      hasIncompleteValuation = true;
    }

    if (item.used_cost !== null) {
      dayTotalUsed += item.used_cost;
    }

    if (item.wastage_cost !== null) {
      dayTotalWastage += item.wastage_cost;
    }

    if (item.total_purchase_cost) {
      dayTotalPurchase += item.total_purchase_cost;
    }
  }

  day.total_closing_stock_value = Number(dayTotalClosing.toFixed(2));
  day.total_used_value = Number(dayTotalUsed.toFixed(2));
  day.total_wastage_value = Number(dayTotalWastage.toFixed(2));
  day.total_purchase_value = Number(dayTotalPurchase.toFixed(2));

  writeLocalStore(store);

  // Sync to Supabase if accessible
  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      await admin.from("inventory_days").upsert({
        id: day.id,
        date: day.date,
        status: day.status,
        checked_by: day.checked_by,
        total_active_ingredients: day.total_active_ingredients,
        counted_ingredients: day.counted_ingredients,
        total_closing_stock_value: day.total_closing_stock_value,
        total_used_value: day.total_used_value,
        total_wastage_value: day.total_wastage_value,
        total_purchase_value: day.total_purchase_value,
        updated_at: new Date().toISOString(),
      });
    } catch {}
  }

  return {
    day,
    items: items.sort((a, b) => a.ingredient_number - b.ingredient_number),
    categories,
  };
}

// 4. Batch Update Quantities (Daily Register Rows)
export interface DayItemUpdateInput {
  id: string; // item id or ingredient_id
  opening_qty?: number;
  purchased_qty?: number;
  wastage_qty?: number;
  closing_actual_qty?: number | null;
  unit_cost?: number | null;
  is_counted?: boolean;
  notes?: string | null;
}

export async function updateDayItemsBatch(
  dayId: string,
  updates: DayItemUpdateInput[],
  staffName: string = "Staff",
): Promise<{
  success: boolean;
  day: InventoryDay;
  items: InventoryDayItem[];
}> {
  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const now = new Date().toISOString();

    const { data: dayRow, error: dayErr } = await admin
      .from("inventory_days")
      .select("*")
      .eq("id", dayId)
      .maybeSingle();

    if (dayErr || !dayRow) {
      throw new Error(`Inventory day '${dayId}' not found.`);
    }
    const day = dayRow as InventoryDay;
    if (day.status === "FINALIZED") {
      throw new Error(
        "This inventory day is FINALIZED and locked. Reopening is restricted to admin.",
      );
    }

    const { prevClosingBatchesMap, prevCostMap } =
      await getPreviousFinalizedDayContextSupabase(admin, day.date);

    const { data: rawItems } = await admin
      .from("inventory_day_items")
      .select("*")
      .eq("inventory_day_id", dayId);

    const allDayItems: InventoryDayItem[] = ((rawItems || []) as InventoryDayItem[]).map((it) => ({
      ...it,
      opening_qty: Number(it.opening_qty) || 0,
      purchased_qty: Number(it.purchased_qty) || 0,
      wastage_qty: Number(it.wastage_qty) || 0,
      closing_actual_qty:
        it.closing_actual_qty !== null && it.closing_actual_qty !== undefined
          ? Number(it.closing_actual_qty)
          : null,
      calculated_used_qty:
        it.calculated_used_qty !== null && it.calculated_used_qty !== undefined
          ? Number(it.calculated_used_qty)
          : null,
      unit_cost:
        it.unit_cost !== null && it.unit_cost !== undefined
          ? Number(it.unit_cost)
          : null,
    }));

    const ingredients = await getInventoryIngredients();
    const ingMap = new Map(ingredients.map((i) => [i.id, i]));

    const { data: dayPurchasesRaw } = await admin
      .from("inventory_purchases")
      .select("*")
      .eq("date", day.date);
    const allDayPurchases = ((dayPurchasesRaw || []) as InventoryPurchaseRecord[]).map((p) => ({
      ...p,
      quantity: Number(p.quantity) || 0,
      price_per_unit: Number(p.price_per_unit) || 0,
      total_cost: Number(p.total_cost) || 0,
    }));

    const updatedItems: InventoryDayItem[] = [];

    for (const up of updates) {
      const itemIndex = allDayItems.findIndex(
        (di) => di.id === up.id || di.ingredient_id === up.id,
      );
      if (itemIndex === -1) continue;

      const current = allDayItems[itemIndex];
      const opening =
        up.opening_qty !== undefined
          ? Math.max(0, Number(up.opening_qty) || 0)
          : current.opening_qty;
      const purchased =
        up.purchased_qty !== undefined
          ? Math.max(0, Number(up.purchased_qty) || 0)
          : current.purchased_qty;
      const wastage =
        up.wastage_qty !== undefined
          ? Math.max(0, Number(up.wastage_qty) || 0)
          : current.wastage_qty;

      let closing = current.closing_actual_qty;
      let isCounted = current.is_counted;

      if (up.closing_actual_qty !== undefined) {
        if (up.closing_actual_qty === null) {
          closing = null;
          isCounted = false;
        } else {
          closing = Math.max(0, Number(up.closing_actual_qty) || 0);
          isCounted = true;
        }
      }

      if (up.is_counted !== undefined) {
        isCounted = up.is_counted;
      }

      const calculatedUsed = calculateUsedQty(
        opening,
        purchased,
        wastage,
        closing,
      );
      const ing = ingMap.get(current.ingredient_id);
      const prevBatches = prevClosingBatchesMap[current.ingredient_id];
      const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
      const prevWeightedAvg =
        prevBatches && prevBatches.length > 0
          ? (() => {
              const q = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0), 0);
              const v = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0) * (b.unit_cost || 0), 0);
              return q > 0 ? Number((v / q).toFixed(2)) : prevBatches[0].unit_cost;
            })()
          : null;
      const fallbackCost =
        up.unit_cost !== undefined
          ? up.unit_cost
          : (prevWeightedAvg ?? prevCostMap[current.ingredient_id] ?? baseCost ?? current.unit_cost ?? null);

      const dayPurchases = allDayPurchases.filter(
        (p) => p.ingredient_id === current.ingredient_id,
      );

      const tempItem: InventoryDayItem = {
        ...current,
        opening_qty: opening,
        purchased_qty: purchased,
        wastage_qty: wastage,
        closing_actual_qty: closing,
        calculated_used_qty: calculatedUsed,
      };

      const fifoRes = computeItemFifoValuation(
        tempItem,
        prevBatches,
        fallbackCost,
        dayPurchases,
        day.date,
      );

      const updated: InventoryDayItem = {
        ...current,
        opening_qty: opening,
        purchased_qty: purchased,
        wastage_qty: wastage,
        closing_actual_qty: closing,
        calculated_used_qty: calculatedUsed,
        unit_cost: fifoRes.unitCost,
        closing_stock_value: fifoRes.closingStockValue,
        used_cost: fifoRes.usedCost,
        wastage_cost: fifoRes.wastageCost,
        used_breakdown: fifoRes.usedBreakdown,
        closing_breakdown: fifoRes.closingBreakdown,
        wastage_breakdown: fifoRes.wastageBreakdown,
        opening_stock_value: fifoRes.openingStockValue,
        total_purchase_cost: fifoRes.totalPurchaseCost,
        latest_purchase_price:
          fifoRes.latestPurchasePrice ?? current.latest_purchase_price,
        available_batches: fifoRes.availableBatches,
        closing_batches: fifoRes.closingBatches,
        purchase_entries: dayPurchases,
        is_counted: isCounted,
        counted_by: isCounted ? staffName : current.counted_by,
        counted_at: isCounted ? current.counted_at || now : null,
        notes: up.notes !== undefined ? up.notes : current.notes,
        updated_at: now,
      };

      allDayItems[itemIndex] = updated;
      updatedItems.push(updated);
    }

    const countedCount = allDayItems.filter((di) => di.is_counted).length;
    const newStatus: InventoryDayStatus =
      countedCount === 0
        ? "DRAFT"
        : countedCount === allDayItems.length
          ? "READY_FOR_REVIEW"
          : "COUNTING";

    let totalClosing = 0;
    let totalUsed = 0;
    let totalWastage = 0;
    let totalPurchase = 0;
    for (const it of allDayItems) {
      if (it.closing_stock_value) totalClosing += it.closing_stock_value;
      if (it.used_cost) totalUsed += it.used_cost;
      if (it.wastage_cost) totalWastage += it.wastage_cost;
      if (it.total_purchase_cost) totalPurchase += it.total_purchase_cost;
    }

    const updatedDay: InventoryDay = {
      ...day,
      counted_ingredients: countedCount,
      status: newStatus,
      checked_by: staffName,
      total_closing_stock_value: Number(totalClosing.toFixed(2)),
      total_used_value: Number(totalUsed.toFixed(2)),
      total_wastage_value: Number(totalWastage.toFixed(2)),
      total_purchase_value: Number(totalPurchase.toFixed(2)),
      updated_at: now,
    };

    if (updatedItems.length > 0) {
      const { error: upItemErr } = await admin
        .from("inventory_day_items")
        .upsert(updatedItems.map(buildDayItemDbRow), { onConflict: "id" });
      if (upItemErr) {
        throw new Error(`Failed saving items: ${upItemErr.message}`);
      }
    }

    const { error: upDayErr } = await admin
      .from("inventory_days")
      .update({
        counted_ingredients: updatedDay.counted_ingredients,
        status: updatedDay.status,
        checked_by: staffName,
        total_closing_stock_value: updatedDay.total_closing_stock_value,
        total_used_value: updatedDay.total_used_value,
        total_wastage_value: updatedDay.total_wastage_value,
        total_purchase_value: updatedDay.total_purchase_value,
        updated_at: now,
      })
      .eq("id", dayId);

    if (upDayErr) {
      throw new Error(`Failed saving day summary: ${upDayErr.message}`);
    }

    return {
      success: true,
      day: updatedDay,
      items: allDayItems.sort(
        (a, b) => a.ingredient_number - b.ingredient_number,
      ),
    };
  }

  const store = readLocalStore();
  let dayIndex = store.days.findIndex((d) => d.id === dayId);
  if (dayIndex === -1) {
    throw new Error(`Inventory day '${dayId}' not found.`);
  }

  if (store.days[dayIndex].status === "FINALIZED") {
    throw new Error(
      "This inventory day is FINALIZED and locked. Reopening is restricted to admin.",
    );
  }

  const day = store.days[dayIndex];
  const { prevClosingBatchesMap, prevCostMap } = getPreviousFinalizedDayContext(
    store,
    day.date,
  );
  const updatedItems: InventoryDayItem[] = [];

  for (const up of updates) {
    const itemIndex = store.dayItems.findIndex(
      (di) =>
        di.inventory_day_id === dayId &&
        (di.id === up.id || di.ingredient_id === up.id),
    );
    if (itemIndex === -1) continue;

    const current = store.dayItems[itemIndex];
    const opening =
      up.opening_qty !== undefined
        ? Math.max(0, up.opening_qty)
        : current.opening_qty;
    const purchased =
      up.purchased_qty !== undefined
        ? Math.max(0, up.purchased_qty)
        : current.purchased_qty;
    const wastage =
      up.wastage_qty !== undefined
        ? Math.max(0, up.wastage_qty)
        : current.wastage_qty;

    let closing = current.closing_actual_qty;
    let isCounted = current.is_counted;

    if (up.closing_actual_qty !== undefined) {
      if (up.closing_actual_qty === null) {
        closing = null;
        isCounted = false;
      } else {
        closing = Math.max(0, up.closing_actual_qty);
        isCounted = true;
      }
    }

    if (up.is_counted !== undefined) {
      isCounted = up.is_counted;
    }

    const calculatedUsed = calculateUsedQty(
      opening,
      purchased,
      wastage,
      closing,
    );
    const ing = store.ingredients.find((i) => i.id === current.ingredient_id);
    const prevBatches = prevClosingBatchesMap[current.ingredient_id];
    const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
    const fallbackCost =
      up.unit_cost !== undefined
        ? up.unit_cost
        : (prevBatches && prevBatches.length > 0
          ? (prevBatches[0].unit_cost ?? prevCostMap[current.ingredient_id] ?? baseCost)
          : (prevCostMap[current.ingredient_id] ?? current.unit_cost ?? baseCost ?? null));
    const dayPurchases = (store.purchases || []).filter(
      (p) => p.date === day.date && p.ingredient_id === current.ingredient_id,
    );

    const tempItem: InventoryDayItem = {
      ...current,
      opening_qty: opening,
      purchased_qty: purchased,
      wastage_qty: wastage,
      closing_actual_qty: closing,
      calculated_used_qty: calculatedUsed,
    };

    const fifoRes = computeItemFifoValuation(
      tempItem,
      prevBatches,
      fallbackCost,
      dayPurchases,
      day.date,
    );

    const updated: InventoryDayItem = {
      ...current,
      opening_qty: opening,
      purchased_qty: purchased,
      wastage_qty: wastage,
      closing_actual_qty: closing,
      calculated_used_qty: calculatedUsed,
      unit_cost: fifoRes.unitCost,
      closing_stock_value: fifoRes.closingStockValue,
      used_cost: fifoRes.usedCost,
      wastage_cost: fifoRes.wastageCost,
      used_breakdown: fifoRes.usedBreakdown,
      closing_breakdown: fifoRes.closingBreakdown,
      wastage_breakdown: fifoRes.wastageBreakdown,
      opening_stock_value: fifoRes.openingStockValue,
      total_purchase_cost: fifoRes.totalPurchaseCost,
      latest_purchase_price:
        fifoRes.latestPurchasePrice ?? current.latest_purchase_price,
      available_batches: fifoRes.availableBatches,
      closing_batches: fifoRes.closingBatches,
      purchase_entries: dayPurchases,
      is_counted: isCounted,
      counted_by: isCounted ? staffName : current.counted_by,
      counted_at: isCounted
        ? current.counted_at || new Date().toISOString()
        : null,
      notes: up.notes !== undefined ? up.notes : current.notes,
      updated_at: new Date().toISOString(),
    };

    store.dayItems[itemIndex] = updated;
    updatedItems.push(updated);
  }

  // Recalculate Day stats
  const allDayItems = store.dayItems.filter(
    (di) => di.inventory_day_id === dayId,
  );
  const countedCount = allDayItems.filter((di) => di.is_counted).length;
  const newStatus: InventoryDayStatus =
    countedCount === 0
      ? "DRAFT"
      : countedCount === allDayItems.length
        ? "READY_FOR_REVIEW"
        : "COUNTING";

  let totalClosing = 0;
  let totalUsed = 0;
  let totalWastage = 0;
  let totalPurchase = 0;
  for (const it of allDayItems) {
    if (it.closing_stock_value) totalClosing += it.closing_stock_value;
    if (it.used_cost) totalUsed += it.used_cost;
    if (it.wastage_cost) totalWastage += it.wastage_cost;
    if (it.total_purchase_cost) totalPurchase += it.total_purchase_cost;
  }

  store.days[dayIndex] = {
    ...day,
    counted_ingredients: countedCount,
    status: newStatus,
    checked_by: staffName,
    total_closing_stock_value: Number(totalClosing.toFixed(2)),
    total_used_value: Number(totalUsed.toFixed(2)),
    total_wastage_value: Number(totalWastage.toFixed(2)),
    total_purchase_value: Number(totalPurchase.toFixed(2)),
    updated_at: new Date().toISOString(),
  };

  writeLocalStore(store);

  // Sync to Supabase
  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      for (const item of updatedItems) {
        await admin
          .from("inventory_day_items")
          .update({
            opening_qty: item.opening_qty,
            purchased_qty: item.purchased_qty,
            wastage_qty: item.wastage_qty,
            closing_actual_qty: item.closing_actual_qty,
            calculated_used_qty: item.calculated_used_qty,
            unit_cost: item.unit_cost,
            closing_stock_value: item.closing_stock_value,
            used_cost: item.used_cost,
            wastage_cost: item.wastage_cost,
            is_counted: item.is_counted,
            counted_by: item.counted_by,
            counted_at: item.counted_at,
            notes: item.notes,
            updated_at: item.updated_at,
          })
          .eq("id", item.id);
      }
      await admin
        .from("inventory_days")
        .update({
          counted_ingredients: countedCount,
          status: store.days[dayIndex].status,
          checked_by: staffName,
          total_closing_stock_value:
            store.days[dayIndex].total_closing_stock_value,
          total_used_value: store.days[dayIndex].total_used_value,
          total_wastage_value: store.days[dayIndex].total_wastage_value,
          total_purchase_value: store.days[dayIndex].total_purchase_value,
          updated_at: store.days[dayIndex].updated_at,
        })
        .eq("id", dayId);
    } catch {}
  }

  return {
    success: true,
    day: store.days[dayIndex],
    items: allDayItems.sort(
      (a, b) => a.ingredient_number - b.ingredient_number,
    ),
  };
}

// 5. Stock Checklist Single Item Count (Fast mobile tap/input)
export async function markChecklistItemCounted(
  dayId: string,
  ingredientId: string,
  physicalQty: number | null,
  staffName: string = "Staff",
  isCounted: boolean = true,
): Promise<InventoryDayItem> {
  const result = await updateDayItemsBatch(
    dayId,
    [
      {
        id: ingredientId,
        closing_actual_qty: physicalQty,
        is_counted: isCounted,
      },
    ],
    staffName,
  );

  const found = result.items.find(
    (i) => i.ingredient_id === ingredientId || i.id === ingredientId,
  );
  if (!found) throw new Error("Item not found after update");
  return found;
}

// 6. Finalize Day Register & Propagate Carry-Forward to Next Day
export async function finalizeDayRegister(
  dayId: string,
  managerName: string = "Manager",
  notes?: string,
): Promise<InventoryDay> {
  const finalizedAt = new Date().toISOString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: dayRow, error: dayErr } = await admin
      .from("inventory_days")
      .select("*")
      .eq("id", dayId)
      .maybeSingle();

    if (dayErr || !dayRow) throw new Error(`Inventory day '${dayId}' not found.`);

    const { data: dayItemsRaw } = await admin
      .from("inventory_day_items")
      .select("*")
      .eq("inventory_day_id", dayId);
    const dayItems = (dayItemsRaw || []) as InventoryDayItem[];

    let totalClosing = 0;
    let totalUsed = 0;
    let totalWastage = 0;
    let totalPurchase = 0;
    for (const item of dayItems) {
      if (item.closing_stock_value) totalClosing += Number(item.closing_stock_value);
      if (item.used_cost) totalUsed += Number(item.used_cost);
      if (item.wastage_cost) totalWastage += Number(item.wastage_cost);
      if (item.total_purchase_cost) totalPurchase += Number(item.total_purchase_cost);
    }

    const dayUpdates: Record<string, any> = {
      status: "FINALIZED",
      finalized_by: managerName,
      finalized_at: finalizedAt,
      total_closing_stock_value: Number(totalClosing.toFixed(2)),
      total_used_value: Number(totalUsed.toFixed(2)),
      total_wastage_value: Number(totalWastage.toFixed(2)),
      total_purchase_value: Number(totalPurchase.toFixed(2)),
      updated_at: finalizedAt,
    };
    if (notes) dayUpdates.notes = notes;

    const { data: updatedDay, error: upErr } = await admin
      .from("inventory_days")
      .update(dayUpdates)
      .eq("id", dayId)
      .select()
      .single();

    if (upErr || !updatedDay) {
      throw new Error(`Failed to finalize day: ${upErr?.message || "Unknown error"}`);
    }

    // Carry forward to immediate next unfinalized day if one already exists
    try {
      const { data: nextDays } = await admin
        .from("inventory_days")
        .select("*")
        .gt("date", updatedDay.date)
        .neq("status", "FINALIZED")
        .order("date", { ascending: true })
        .limit(1);

      if (nextDays && nextDays.length > 0) {
        const nextDay = nextDays[0] as InventoryDay;
        const { data: nextItemsRaw } = await admin
          .from("inventory_day_items")
          .select("*")
          .eq("inventory_day_id", nextDay.id);
        const nextDayItems = (nextItemsRaw || []) as InventoryDayItem[];

        const { data: nextPurchasesRaw } = await admin
          .from("inventory_purchases")
          .select("*")
          .eq("date", nextDay.date);
        const nextPurchases = (nextPurchasesRaw || []) as InventoryPurchaseRecord[];

        const updatedNextItems: InventoryDayItem[] = [];
        for (const prevItem of dayItems) {
          const nextItem = nextDayItems.find(
            (ni) => ni.ingredient_id === prevItem.ingredient_id,
          );
          if (nextItem) {
            nextItem.opening_qty =
              prevItem.closing_actual_qty !== null &&
              prevItem.closing_actual_qty !== undefined
                ? Number(prevItem.closing_actual_qty)
                : 0;
            nextItem.calculated_used_qty = calculateUsedQty(
              nextItem.opening_qty,
              Number(nextItem.purchased_qty) || 0,
              Number(nextItem.wastage_qty) || 0,
              nextItem.closing_actual_qty !== null &&
              nextItem.closing_actual_qty !== undefined
                ? Number(nextItem.closing_actual_qty)
                : null,
            );
            const itemPurchases = nextPurchases.filter(
              (p) => p.ingredient_id === nextItem.ingredient_id,
            );
            const fifoRes = computeItemFifoValuation(
              nextItem,
              prevItem.closing_batches,
              prevItem.unit_cost,
              itemPurchases,
              nextDay.date,
            );
            nextItem.available_batches = fifoRes.availableBatches;
            nextItem.closing_batches = fifoRes.closingBatches;
            nextItem.unit_cost = fifoRes.unitCost;
            nextItem.opening_stock_value = fifoRes.openingStockValue;
            nextItem.total_purchase_cost = fifoRes.totalPurchaseCost;
            nextItem.latest_purchase_price =
              fifoRes.latestPurchasePrice ?? nextItem.latest_purchase_price;
            nextItem.closing_stock_value = fifoRes.closingStockValue;
            nextItem.used_cost = fifoRes.usedCost;
            nextItem.wastage_cost = fifoRes.wastageCost;
            nextItem.used_breakdown = fifoRes.usedBreakdown;
            nextItem.closing_breakdown = fifoRes.closingBreakdown;
            nextItem.wastage_breakdown = fifoRes.wastageBreakdown;
            nextItem.updated_at = finalizedAt;
            updatedNextItems.push(nextItem);
          }
        }
        if (updatedNextItems.length > 0) {
          await admin
            .from("inventory_day_items")
            .upsert(updatedNextItems.map(buildDayItemDbRow), { onConflict: "id" });
        }
      }
    } catch {}

    return updatedDay as InventoryDay;
  }

  const store = readLocalStore();
  const dayIndex = store.days.findIndex((d) => d.id === dayId);
  if (dayIndex === -1) throw new Error(`Inventory day '${dayId}' not found.`);

  const day = store.days[dayIndex];
  day.status = "FINALIZED";
  day.finalized_by = managerName;
  day.finalized_at = finalizedAt;
  if (notes) day.notes = notes;
  day.updated_at = finalizedAt;

  const dayItems = store.dayItems.filter((di) => di.inventory_day_id === dayId);

  let totalClosing = 0;
  let totalUsed = 0;
  let totalWastage = 0;
  let totalPurchase = 0;
  for (const item of dayItems) {
    if (item.closing_stock_value) totalClosing += item.closing_stock_value;
    if (item.used_cost) totalUsed += item.used_cost;
    if (item.wastage_cost) totalWastage += item.wastage_cost;
    if (item.total_purchase_cost) totalPurchase += item.total_purchase_cost;
  }
  day.total_closing_stock_value = Number(totalClosing.toFixed(2));
  day.total_used_value = Number(totalUsed.toFixed(2));
  day.total_wastage_value = Number(totalWastage.toFixed(2));
  day.total_purchase_value = Number(totalPurchase.toFixed(2));

  const subsequentDraftDays = store.days
    .filter((d) => d.date > day.date && d.status !== "FINALIZED")
    .sort((a, b) => a.date.localeCompare(b.date));

  if (subsequentDraftDays.length > 0) {
    const nextDay = subsequentDraftDays[0];
    const nextDayItems = store.dayItems.filter(
      (di) => di.inventory_day_id === nextDay.id,
    );
    for (const prevItem of dayItems) {
      const nextItem = nextDayItems.find(
        (ni) => ni.ingredient_id === prevItem.ingredient_id,
      );
      if (nextItem) {
        nextItem.opening_qty =
          prevItem.closing_actual_qty !== null
            ? prevItem.closing_actual_qty
            : 0;
        nextItem.calculated_used_qty = calculateUsedQty(
          nextItem.opening_qty,
          nextItem.purchased_qty,
          nextItem.wastage_qty,
          nextItem.closing_actual_qty,
        );
        const itemPurchases = (store.purchases || []).filter(
          (p) =>
            p.date === nextDay.date &&
            p.ingredient_id === nextItem.ingredient_id,
        );
        const fifoRes = computeItemFifoValuation(
          nextItem,
          prevItem.closing_batches,
          prevItem.unit_cost,
          itemPurchases,
          nextDay.date,
        );
        nextItem.available_batches = fifoRes.availableBatches;
        nextItem.closing_batches = fifoRes.closingBatches;
        nextItem.unit_cost = fifoRes.unitCost;
        nextItem.opening_stock_value = fifoRes.openingStockValue;
        nextItem.total_purchase_cost = fifoRes.totalPurchaseCost;
        nextItem.latest_purchase_price =
          fifoRes.latestPurchasePrice ?? nextItem.latest_purchase_price;
        nextItem.closing_stock_value = fifoRes.closingStockValue;
        nextItem.used_cost = fifoRes.usedCost;
        nextItem.wastage_cost = fifoRes.wastageCost;
      }
    }
  }

  writeLocalStore(store);
  return day;
}

// 7. Reopen Day Register for Corrections (Switches status back to DRAFT)
export async function reopenDayRegister(
  dayId: string,
  adminName: string = "Admin",
  reason?: string,
): Promise<InventoryDay> {
  const reopenedAt = new Date().toISOString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: dayRow, error: fetchErr } = await admin
      .from("inventory_days")
      .select("*")
      .eq("id", dayId)
      .maybeSingle();

    if (fetchErr || !dayRow) {
      throw new Error(`Inventory day '${dayId}' not found.`);
    }

    const patch: Record<string, any> = {
      status: "DRAFT",
      finalized_at: null,
      finalized_by: null,
      updated_at: reopenedAt,
    };
    if (reason) {
      patch.notes = `[Reopened by ${adminName} at ${reopenedAt}]: ${reason}`;
    }

    const { data: updated, error: upErr } = await admin
      .from("inventory_days")
      .update(patch)
      .eq("id", dayId)
      .select()
      .single();

    if (upErr || !updated) {
      throw new Error(`Failed to reopen day: ${upErr?.message || "Unknown error"}`);
    }
    return updated as InventoryDay;
  }

  const store = readLocalStore();
  const dayIndex = store.days.findIndex((d) => d.id === dayId);
  if (dayIndex === -1) throw new Error(`Inventory day '${dayId}' not found.`);

  store.days[dayIndex].status = "DRAFT";
  store.days[dayIndex].finalized_at = null;
  store.days[dayIndex].finalized_by = null;
  store.days[dayIndex].updated_at = reopenedAt;
  if (reason) {
    store.days[dayIndex].notes =
      `[Reopened by ${adminName} at ${reopenedAt}]: ${reason}`;
  }

  writeLocalStore(store);
  return store.days[dayIndex];
}

async function recomputeSupabaseDayTotals(admin: any, dayId: string, now: string) {
  const { data: allDayItems } = await admin
    .from("inventory_day_items")
    .select("closing_stock_value, used_cost, wastage_cost, total_purchase_cost")
    .eq("inventory_day_id", dayId);

  let totalClosing = 0;
  let totalUsed = 0;
  let totalWastage = 0;
  let totalPurchase = 0;
  for (const it of (allDayItems || []) as any[]) {
    if (it.closing_stock_value) totalClosing += Number(it.closing_stock_value);
    if (it.used_cost) totalUsed += Number(it.used_cost);
    if (it.wastage_cost) totalWastage += Number(it.wastage_cost);
    if (it.total_purchase_cost) totalPurchase += Number(it.total_purchase_cost);
  }
  await admin
    .from("inventory_days")
    .update({
      total_closing_stock_value: Number(totalClosing.toFixed(2)),
      total_used_value: Number(totalUsed.toFixed(2)),
      total_wastage_value: Number(totalWastage.toFixed(2)),
      total_purchase_value: Number(totalPurchase.toFixed(2)),
      updated_at: now,
    })
    .eq("id", dayId);
}

async function reconcileSupabasePurchaseDayItem(
  admin: any,
  date: string,
  ingredientId: string,
  now: string,
): Promise<InventoryDayItem | null> {
  const { data: day } = await admin
    .from("inventory_days")
    .select("*")
    .eq("date", date)
    .maybeSingle();

  if (!day) return null;

  const { data: itemRaw } = await admin
    .from("inventory_day_items")
    .select("*")
    .eq("inventory_day_id", day.id)
    .eq("ingredient_id", ingredientId)
    .maybeSingle();

  if (!itemRaw) return null;

  const item: InventoryDayItem = {
    ...(itemRaw as InventoryDayItem),
    opening_qty: Number(itemRaw.opening_qty) || 0,
    purchased_qty: Number(itemRaw.purchased_qty) || 0,
    wastage_qty: Number(itemRaw.wastage_qty) || 0,
    closing_actual_qty:
      itemRaw.closing_actual_qty !== null && itemRaw.closing_actual_qty !== undefined
        ? Number(itemRaw.closing_actual_qty)
        : null,
    unit_cost:
      itemRaw.unit_cost !== null && itemRaw.unit_cost !== undefined
        ? Number(itemRaw.unit_cost)
        : null,
  };

  const { data: purchasesRaw } = await admin
    .from("inventory_purchases")
    .select("*")
    .eq("date", date)
    .eq("ingredient_id", ingredientId);
  const allItemPurchases = ((purchasesRaw || []) as InventoryPurchaseRecord[]).map((p) => ({
    ...p,
    quantity: Number(p.quantity) || 0,
    price_per_unit: Number(p.price_per_unit) || 0,
    total_cost: Number(p.total_cost) || 0,
  }));

  const totalPurchasedQty = allItemPurchases.reduce((acc, p) => acc + p.quantity, 0);
  item.purchased_qty = Number(totalPurchasedQty.toFixed(3));
  item.calculated_used_qty = calculateUsedQty(
    item.opening_qty,
    item.purchased_qty,
    item.wastage_qty,
    item.closing_actual_qty,
  );

  const { prevClosingBatchesMap, prevCostMap } =
    await getPreviousFinalizedDayContextSupabase(admin, day.date);
  const { data: ing } = await admin
    .from("inventory_ingredients")
    .select("*")
    .eq("id", ingredientId)
    .maybeSingle();

  const prevBatches = prevClosingBatchesMap[ingredientId];
  const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
  const prevWeightedAvg =
    prevBatches && prevBatches.length > 0
      ? (() => {
          const q = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0), 0);
          const v = prevBatches.reduce((a, b) => a + (b.remaining_qty || 0) * (b.unit_cost || 0), 0);
          return q > 0 ? Number((v / q).toFixed(2)) : prevBatches[0].unit_cost;
        })()
      : null;
  const fallbackCost =
    prevWeightedAvg ?? prevCostMap[ingredientId] ?? baseCost ?? item.unit_cost ?? null;

  const fifoRes = computeItemFifoValuation(
    item,
    prevBatches,
    fallbackCost,
    allItemPurchases,
    day.date,
  );

  item.available_batches = fifoRes.availableBatches;
  item.closing_batches = fifoRes.closingBatches;
  item.unit_cost = fifoRes.unitCost;
  item.latest_purchase_price = fifoRes.latestPurchasePrice;
  item.total_purchase_cost = fifoRes.totalPurchaseCost;
  item.opening_stock_value = fifoRes.openingStockValue;
  item.closing_stock_value = fifoRes.closingStockValue;
  item.used_cost = fifoRes.usedCost;
  item.wastage_cost = fifoRes.wastageCost;
  item.used_breakdown = fifoRes.usedBreakdown;
  item.closing_breakdown = fifoRes.closingBreakdown;
  item.wastage_breakdown = fifoRes.wastageBreakdown;
  item.purchase_entries = allItemPurchases;
  item.updated_at = now;

  await admin
    .from("inventory_day_items")
    .upsert(buildDayItemDbRow(item), { onConflict: "id" });

  await recomputeSupabaseDayTotals(admin, day.id, now);
  return item;
}

// 8. Purchases (Date-Wise Purchase Records & FIFO Batch Updating)
export async function recordInventoryPurchase(
  purchase: Omit<InventoryPurchaseRecord, "id" | "created_at">,
): Promise<{
  purchase: InventoryPurchaseRecord;
  dayItem: InventoryDayItem | null;
}> {
  const now = new Date().toISOString();
  const id = `pur_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const totalCost = Number(
    (purchase.quantity * purchase.price_per_unit).toFixed(2),
  );

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let ingName = purchase.ingredient_name;
    let ingUnit = purchase.unit;
    if (!ingName) {
      const { data: ing } = await admin
        .from("inventory_ingredients")
        .select("name, unit")
        .eq("id", purchase.ingredient_id)
        .maybeSingle();
      if (ing) {
        ingName = ing.name;
        if (!ingUnit) ingUnit = ing.unit;
      }
    }

    const newPurchase: InventoryPurchaseRecord = {
      id,
      ingredient_id: purchase.ingredient_id,
      ingredient_name: ingName || purchase.ingredient_id,
      date: purchase.date,
      quantity: Number(purchase.quantity),
      unit: ingUnit || "kg",
      price_per_unit: Number(purchase.price_per_unit),
      total_cost: totalCost,
      supplier: purchase.supplier || null,
      recorded_by: purchase.recorded_by || "Admin",
      notes: purchase.notes || null,
      created_at: now,
    };

    const { error: purErr } = await admin
      .from("inventory_purchases")
      .insert(newPurchase);
    if (purErr) {
      throw new Error(`Failed to record purchase: ${purErr.message}`);
    }

    // Log into inventory_movements (note: no ingredient_name column in SQL schema)
    try {
      await admin.from("inventory_movements").insert({
        id: `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ingredient_id: purchase.ingredient_id,
        date: purchase.date,
        movement_type: "PURCHASE",
        quantity: Number(purchase.quantity),
        unit: newPurchase.unit,
        supplier: purchase.supplier || null,
        cost: totalCost,
        recorded_by: purchase.recorded_by || "Admin",
        notes: purchase.notes || null,
        created_at: now,
      });
    } catch {}

    const updatedDayItem = await reconcileSupabasePurchaseDayItem(
      admin,
      purchase.date,
      purchase.ingredient_id,
      now,
    );

    return { purchase: newPurchase, dayItem: updatedDayItem };
  }

  const store = readLocalStore();
  if (!store.purchases) store.purchases = [];

  const newPurchase: InventoryPurchaseRecord = {
    id,
    ingredient_id: purchase.ingredient_id,
    ingredient_name: purchase.ingredient_name,
    date: purchase.date,
    quantity: Number(purchase.quantity),
    unit: purchase.unit,
    price_per_unit: Number(purchase.price_per_unit),
    total_cost: totalCost,
    supplier: purchase.supplier || null,
    recorded_by: purchase.recorded_by || "Admin",
    notes: purchase.notes || null,
    created_at: now,
  };

  store.purchases.push(newPurchase);

  store.movements.unshift({
    id: `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ingredient_id: purchase.ingredient_id,
    ingredient_name: purchase.ingredient_name,
    date: purchase.date,
    movement_type: "PURCHASE",
    quantity: Number(purchase.quantity),
    unit: purchase.unit,
    supplier: purchase.supplier || null,
    cost: totalCost,
    recorded_by: purchase.recorded_by || "Admin",
    created_at: now,
  });

  let updatedDayItem: InventoryDayItem | null = null;
  const day = store.days.find((d) => d.date === purchase.date);
  if (day) {
    const itemIndex = store.dayItems.findIndex(
      (di) =>
        di.inventory_day_id === day.id &&
        di.ingredient_id === purchase.ingredient_id,
    );
    if (itemIndex !== -1) {
      const allItemPurchases = store.purchases.filter(
        (p) =>
          p.date === purchase.date &&
          p.ingredient_id === purchase.ingredient_id,
      );
      const totalPurchasedQty = allItemPurchases.reduce(
        (acc, p) => acc + p.quantity,
        0,
      );
      store.dayItems[itemIndex].purchased_qty = Number(
        totalPurchasedQty.toFixed(3),
      );
      store.dayItems[itemIndex].calculated_used_qty = calculateUsedQty(
        store.dayItems[itemIndex].opening_qty,
        store.dayItems[itemIndex].purchased_qty,
        store.dayItems[itemIndex].wastage_qty,
        store.dayItems[itemIndex].closing_actual_qty,
      );

      const { prevClosingBatchesMap, prevCostMap } =
        getPreviousFinalizedDayContext(store, day.date);
      const ing = store.ingredients.find(
        (i) => i.id === purchase.ingredient_id,
      );
      const prevBatches = prevClosingBatchesMap[purchase.ingredient_id];
      const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
      const fallbackCost =
        (prevBatches && prevBatches.length > 0)
          ? (prevBatches[0].unit_cost ?? baseCost)
          : (baseCost ?? prevCostMap[purchase.ingredient_id] ?? store.dayItems[itemIndex].unit_cost);

      const fifoRes = computeItemFifoValuation(
        store.dayItems[itemIndex],
        prevBatches,
        fallbackCost,
        allItemPurchases,
        day.date,
      );

      store.dayItems[itemIndex].available_batches = fifoRes.availableBatches;
      store.dayItems[itemIndex].closing_batches = fifoRes.closingBatches;
      store.dayItems[itemIndex].unit_cost = fifoRes.unitCost;
      store.dayItems[itemIndex].latest_purchase_price =
        fifoRes.latestPurchasePrice ?? newPurchase.price_per_unit;
      store.dayItems[itemIndex].total_purchase_cost = fifoRes.totalPurchaseCost;
      store.dayItems[itemIndex].opening_stock_value = fifoRes.openingStockValue;
      store.dayItems[itemIndex].closing_stock_value = fifoRes.closingStockValue;
      store.dayItems[itemIndex].used_cost = fifoRes.usedCost;
      store.dayItems[itemIndex].wastage_cost = fifoRes.wastageCost;
      store.dayItems[itemIndex].used_breakdown = fifoRes.usedBreakdown;
      store.dayItems[itemIndex].closing_breakdown = fifoRes.closingBreakdown;
      store.dayItems[itemIndex].wastage_breakdown = fifoRes.wastageBreakdown;
      store.dayItems[itemIndex].purchase_entries = allItemPurchases;
      store.dayItems[itemIndex].updated_at = now;
      updatedDayItem = store.dayItems[itemIndex];

      const allDayItems = store.dayItems.filter(
        (di) => di.inventory_day_id === day.id,
      );
      let totalClosing = 0;
      let totalUsed = 0;
      let totalWastage = 0;
      let totalPurchase = 0;
      for (const it of allDayItems) {
        if (it.closing_stock_value) totalClosing += it.closing_stock_value;
        if (it.used_cost) totalUsed += it.used_cost;
        if (it.wastage_cost) totalWastage += it.wastage_cost;
        if (it.total_purchase_cost) totalPurchase += it.total_purchase_cost;
      }
      day.total_closing_stock_value = Number(totalClosing.toFixed(2));
      day.total_used_value = Number(totalUsed.toFixed(2));
      day.total_wastage_value = Number(totalWastage.toFixed(2));
      day.total_purchase_value = Number(totalPurchase.toFixed(2));
      day.updated_at = now;
    }
  }

  writeLocalStore(store);
  return { purchase: newPurchase, dayItem: updatedDayItem };
}

export async function deleteInventoryPurchase(
  purchaseId: string,
): Promise<{ success: boolean; message?: string }> {
  const now = new Date().toISOString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: existing, error: fetchErr } = await admin
      .from("inventory_purchases")
      .select("*")
      .eq("id", purchaseId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return { success: false, message: "Purchase not found" };
    }

    const { error: delErr } = await admin
      .from("inventory_purchases")
      .delete()
      .eq("id", purchaseId);
    if (delErr) {
      return { success: false, message: delErr.message };
    }

    await reconcileSupabasePurchaseDayItem(
      admin,
      existing.date,
      existing.ingredient_id,
      now,
    );
    return { success: true };
  }

  const store = readLocalStore();
  if (!store.purchases) store.purchases = [];
  const idx = store.purchases.findIndex((p) => p.id === purchaseId);
  if (idx === -1) return { success: false, message: "Purchase not found" };

  const [removed] = store.purchases.splice(idx, 1);

  const day = store.days.find((d) => d.date === removed.date);
  if (day) {
    const itemIndex = store.dayItems.findIndex(
      (di) =>
        di.inventory_day_id === day.id &&
        di.ingredient_id === removed.ingredient_id,
    );
    if (itemIndex !== -1) {
      const remainingPurchases = store.purchases.filter(
        (p) =>
          p.date === removed.date && p.ingredient_id === removed.ingredient_id,
      );
      const totalPurchasedQty = remainingPurchases.reduce(
        (acc, p) => acc + p.quantity,
        0,
      );
      store.dayItems[itemIndex].purchased_qty = Number(
        totalPurchasedQty.toFixed(3),
      );
      store.dayItems[itemIndex].calculated_used_qty = calculateUsedQty(
        store.dayItems[itemIndex].opening_qty,
        store.dayItems[itemIndex].purchased_qty,
        store.dayItems[itemIndex].wastage_qty,
        store.dayItems[itemIndex].closing_actual_qty,
      );
      const { prevClosingBatchesMap, prevCostMap } =
        getPreviousFinalizedDayContext(store, day.date);
      const ing = store.ingredients.find((i) => i.id === removed.ingredient_id);
      const prevBatches = prevClosingBatchesMap[removed.ingredient_id];
      const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
      const fallbackCost =
        (prevBatches && prevBatches.length > 0)
          ? (prevBatches[0].unit_cost ?? baseCost)
          : (baseCost ?? prevCostMap[removed.ingredient_id] ?? store.dayItems[itemIndex].unit_cost);

      const fifoRes = computeItemFifoValuation(
        store.dayItems[itemIndex],
        prevBatches,
        fallbackCost,
        remainingPurchases,
        day.date,
      );

      store.dayItems[itemIndex].available_batches = fifoRes.availableBatches;
      store.dayItems[itemIndex].closing_batches = fifoRes.closingBatches;
      store.dayItems[itemIndex].unit_cost = fifoRes.unitCost;
      store.dayItems[itemIndex].latest_purchase_price =
        fifoRes.latestPurchasePrice;
      store.dayItems[itemIndex].total_purchase_cost = fifoRes.totalPurchaseCost;
      store.dayItems[itemIndex].opening_stock_value = fifoRes.openingStockValue;
      store.dayItems[itemIndex].closing_stock_value = fifoRes.closingStockValue;
      store.dayItems[itemIndex].used_cost = fifoRes.usedCost;
      store.dayItems[itemIndex].wastage_cost = fifoRes.wastageCost;
      store.dayItems[itemIndex].used_breakdown = fifoRes.usedBreakdown;
      store.dayItems[itemIndex].closing_breakdown = fifoRes.closingBreakdown;
      store.dayItems[itemIndex].wastage_breakdown = fifoRes.wastageBreakdown;
      store.dayItems[itemIndex].purchase_entries = remainingPurchases;
      store.dayItems[itemIndex].updated_at = now;

      const allDayItems = store.dayItems.filter(
        (di) => di.inventory_day_id === day.id,
      );
      let totalClosing = 0;
      let totalUsed = 0;
      let totalWastage = 0;
      let totalPurchase = 0;
      for (const it of allDayItems) {
        if (it.closing_stock_value) totalClosing += it.closing_stock_value;
        if (it.used_cost) totalUsed += it.used_cost;
        if (it.wastage_cost) totalWastage += it.wastage_cost;
        if (it.total_purchase_cost) totalPurchase += it.total_purchase_cost;
      }
      day.total_closing_stock_value = Number(totalClosing.toFixed(2));
      day.total_used_value = Number(totalUsed.toFixed(2));
      day.total_wastage_value = Number(totalWastage.toFixed(2));
      day.total_purchase_value = Number(totalPurchase.toFixed(2));
      day.updated_at = now;
    }
  }

  writeLocalStore(store);
  return { success: true };
}

export async function getInventoryPurchases(
  ingredientId?: string,
  date?: string,
): Promise<InventoryPurchaseRecord[]> {
  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let query = admin
      .from("inventory_purchases")
      .select("*")
      .order("date", { ascending: false })
      .order("created_at", { ascending: false });
    if (ingredientId) query = query.eq("ingredient_id", ingredientId);
    if (date) query = query.eq("date", date);
    const { data, error } = await query;
    if (!error && data) {
      return (data as InventoryPurchaseRecord[]).map((p) => ({
        ...p,
        quantity: Number(p.quantity) || 0,
        price_per_unit: Number(p.price_per_unit) || 0,
        total_cost: Number(p.total_cost) || 0,
      }));
    }
  }

  const store = readLocalStore();
  let list = store.purchases || [];
  if (ingredientId) {
    list = list.filter((p) => p.ingredient_id === ingredientId);
  }
  if (date) {
    list = list.filter((p) => p.date === date);
  }
  return list.sort((a, b) => b.date.localeCompare(a.date));
}

export async function clearAllPurchasesAndPriceHistory(
  ingredientId?: string,
): Promise<{ success: boolean; message: string; count: number }> {
  const now = new Date().toISOString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let count = 0;

    if (ingredientId) {
      const { data: existing } = await admin
        .from("inventory_purchases")
        .select("id")
        .eq("ingredient_id", ingredientId);
      count = existing?.length || 0;
      await admin
        .from("inventory_purchases")
        .delete()
        .eq("ingredient_id", ingredientId);
    } else {
      const { data: existing } = await admin
        .from("inventory_purchases")
        .select("id");
      count = existing?.length || 0;
      await admin
        .from("inventory_purchases")
        .delete()
        .neq("id", "__never_match__");
    }

    const { data: unfinalizedDays } = await admin
      .from("inventory_days")
      .select("id, date")
      .neq("status", "FINALIZED");

    for (const d of (unfinalizedDays || []) as any[]) {
      let itemQuery = admin
        .from("inventory_day_items")
        .select("*")
        .eq("inventory_day_id", d.id);
      if (ingredientId) itemQuery = itemQuery.eq("ingredient_id", ingredientId);
      const { data: dayItemsRaw } = await itemQuery;
      for (const item of (dayItemsRaw || []) as any[]) {
        await reconcileSupabasePurchaseDayItem(admin, d.date, item.ingredient_id, now);
      }
    }

    return {
      success: true,
      message: `Cleared ${count} purchases and reset price history`,
      count,
    };
  }

  const store = readLocalStore();
  let count = 0;

  if (ingredientId) {
    const initialLen = (store.purchases || []).length;
    store.purchases = (store.purchases || []).filter(
      (p) => p.ingredient_id !== ingredientId,
    );
    count = initialLen - store.purchases.length;

    if (store.priceHistory) {
      store.priceHistory = store.priceHistory.filter(
        (ph) => ph.ingredient_id !== ingredientId,
      );
    }

    const ing = store.ingredients.find((i) => i.id === ingredientId);
    const baseCost = ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;

    // Reset dayItems for this ingredient across unfinalized days
    const finalizedDayIds = new Set(
      store.days.filter((d) => d.status === "FINALIZED").map((d) => d.id),
    );
    for (const item of store.dayItems) {
      if (
        item.ingredient_id === ingredientId &&
        !finalizedDayIds.has(item.inventory_day_id)
      ) {
        item.purchase_entries = [];
        item.purchased_qty = 0;
        item.total_purchase_cost = 0;
        item.latest_purchase_price = null;
        item.unit_cost = baseCost;
        if (baseCost !== null) {
          item.opening_stock_value = Number(
            (item.opening_qty * baseCost).toFixed(2),
          );
          if (item.available_batches) {
            item.available_batches = item.available_batches
              .map((b) =>
                b.batch_type === "OPENING"
                  ? {
                      ...b,
                      unit_cost: baseCost,
                      remaining_value: Number(
                        (b.remaining_qty * baseCost).toFixed(2),
                      ),
                    }
                  : b,
              )
              .filter((b) => b.batch_type === "OPENING");
          }
          item.closing_batches = item.available_batches;
        }
      }
    }
  } else {
    count = (store.purchases || []).length;
    store.purchases = [];
    store.priceHistory = [];

    const finalizedDayIds = new Set(
      store.days.filter((d) => d.status === "FINALIZED").map((d) => d.id),
    );

    const ingMap = new Map<string, InventoryIngredient>();
    for (const ing of store.ingredients) {
      ingMap.set(ing.id, ing);
    }

    for (const item of store.dayItems) {
      if (!finalizedDayIds.has(item.inventory_day_id)) {
        const ing = ingMap.get(item.ingredient_id);
        const baseCost =
          ing?.cost_per_unit != null ? Number(ing.cost_per_unit) : null;
        item.purchase_entries = [];
        item.purchased_qty = 0;
        item.total_purchase_cost = 0;
        item.latest_purchase_price = null;
        item.unit_cost = baseCost;
        if (baseCost !== null) {
          item.opening_stock_value = Number(
            (item.opening_qty * baseCost).toFixed(2),
          );
          item.available_batches =
            item.opening_qty > 0
              ? [
                  {
                    id: `batch_open_${item.id}`,
                    ingredient_id: item.ingredient_id,
                    batch_type: "OPENING",
                    date: "2026-01-01",
                    created_at: "0000-00-00T00:00:00.000Z",
                    original_qty: item.opening_qty,
                    remaining_qty: item.opening_qty,
                    unit: item.unit,
                    unit_cost: baseCost,
                    remaining_value: Number(
                      (item.opening_qty * baseCost).toFixed(2),
                    ),
                    notes: "Opening Stock",
                  },
                ]
              : [];
          item.closing_batches = item.available_batches;
        }
      }
    }
  }

  writeLocalStore(store);
  return {
    success: true,
    message: `Cleared ${count} purchases and reset price history`,
    count,
  };
}

// 9. Category Management (Edit, Reorder, Archive, Move Ingredients)
export async function archiveInventoryCategory(
  categoryId: string,
): Promise<{ success: boolean; message?: string }> {
  const now = new Date().toISOString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: cat } = await admin
      .from("inventory_categories")
      .select("id")
      .eq("id", categoryId)
      .maybeSingle();
    if (!cat) return { success: false, message: "Category not found" };

    const { count: activeCount } = await admin
      .from("inventory_ingredients")
      .select("*", { count: "exact", head: true })
      .eq("is_active", true)
      .eq("category_id", categoryId);

    if ((activeCount || 0) > 0) {
      return {
        success: false,
        message: `Cannot archive category: ${activeCount} active ingredient(s) are assigned to it. Please move them to another category first.`,
      };
    }

    const { error } = await admin
      .from("inventory_categories")
      .update({ is_active: false, updated_at: now })
      .eq("id", categoryId);
    if (error) return { success: false, message: error.message };
    return { success: true };
  }

  const store = readLocalStore();
  const catIndex = store.categories.findIndex((c) => c.id === categoryId);
  if (catIndex === -1) return { success: false, message: "Category not found" };

  const activeCount = store.ingredients.filter(
    (i) => i.is_active && i.category_id === categoryId,
  ).length;
  if (activeCount > 0) {
    return {
      success: false,
      message: `Cannot archive category: ${activeCount} active ingredient(s) are assigned to it. Please move them to another category first.`,
    };
  }

  store.categories[catIndex].is_active = false;
  store.categories[catIndex].updated_at = new Date().toISOString();
  writeLocalStore(store);

  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      await admin
        .from("inventory_categories")
        .update({ is_active: false })
        .eq("id", categoryId);
    } catch {}
  }

  return { success: true };
}

export async function moveIngredientCategory(
  ingredientId: string,
  newCategoryId: string,
): Promise<{
  success: boolean;
  ingredient?: InventoryIngredient;
  message?: string;
}> {
  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: targetCat } = await admin
      .from("inventory_categories")
      .select("id, name")
      .eq("id", newCategoryId)
      .maybeSingle();
    if (!targetCat) return { success: false, message: "Target category not found" };

    const updated = await updateInventoryIngredient(ingredientId, {
      category_id: newCategoryId,
    });
    if (!updated) return { success: false, message: "Ingredient not found" };
    return { success: true, ingredient: updated };
  }

  const store = readLocalStore();
  const ingIndex = store.ingredients.findIndex((i) => i.id === ingredientId);
  if (ingIndex === -1)
    return { success: false, message: "Ingredient not found" };

  const targetCategory = store.categories.find((c) => c.id === newCategoryId);
  if (!targetCategory)
    return { success: false, message: "Target category not found" };

  store.ingredients[ingIndex].category_id = newCategoryId;
  store.ingredients[ingIndex].updated_at = new Date().toISOString();

  // Update category on active daily registers
  for (const item of store.dayItems) {
    if (item.ingredient_id === ingredientId) {
      item.category_id = newCategoryId;
      item.category_name = targetCategory.name;
    }
  }

  writeLocalStore(store);

  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      await admin
        .from("inventory_ingredients")
        .update({
          category_id: newCategoryId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", ingredientId);
      await admin
        .from("inventory_day_items")
        .update({
          category_id: newCategoryId,
          category_name: targetCategory.name,
        })
        .eq("ingredient_id", ingredientId);
    } catch {}
  }

  return { success: true, ingredient: store.ingredients[ingIndex] };
}

export async function updateIngredientCost(
  ingredientId: string,
  costPerUnit: number,
): Promise<{ success: boolean; ingredient?: InventoryIngredient }> {
  const updated = await updateInventoryIngredient(ingredientId, {
    cost_per_unit: Number(costPerUnit),
  });
  return updated ? { success: true, ingredient: updated } : { success: false };
}

// 10. Movements (Audited Purchases and Wastage)
export async function recordInventoryMovement(
  movement: Omit<InventoryMovement, "id" | "created_at">,
): Promise<InventoryMovement> {
  const now = new Date().toISOString();
  const id = `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const targetDate = movement.date || getKolkataDateString();

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const dbMov = {
      id,
      inventory_day_id: movement.inventory_day_id || null,
      ingredient_id: movement.ingredient_id,
      date: targetDate,
      movement_type: movement.movement_type,
      quantity: Number(movement.quantity),
      unit: movement.unit,
      reason: movement.reason || null,
      supplier: movement.supplier || null,
      cost: movement.cost ?? null,
      recorded_by: movement.recorded_by || "Staff",
      notes: movement.notes || null,
      created_at: now,
    };

    const { error: movErr } = await admin.from("inventory_movements").insert(dbMov);
    if (movErr) {
      throw new Error(`Failed to record movement: ${movErr.message}`);
    }

    // Reconcile into target date's day item if day exists
    const { data: day } = await admin
      .from("inventory_days")
      .select("id, status")
      .eq("date", targetDate)
      .maybeSingle();

    if (day && day.status !== "FINALIZED") {
      const { data: itemRaw } = await admin
        .from("inventory_day_items")
        .select("*")
        .eq("inventory_day_id", day.id)
        .eq("ingredient_id", movement.ingredient_id)
        .maybeSingle();
      if (itemRaw) {
        const patch: DayItemUpdateInput = { id: itemRaw.id };
        if (movement.movement_type === "PURCHASE") {
          patch.purchased_qty = (Number(itemRaw.purchased_qty) || 0) + Number(movement.quantity);
        } else if (movement.movement_type === "WASTAGE") {
          patch.wastage_qty = (Number(itemRaw.wastage_qty) || 0) + Number(movement.quantity);
        }
        await updateDayItemsBatch(day.id, [patch], movement.recorded_by || "Staff");
      }
    }

    return {
      ...dbMov,
      ingredient_name: movement.ingredient_name,
    } as InventoryMovement;
  }

  const store = readLocalStore();
  const newMov: InventoryMovement = {
    id,
    ...movement,
    created_at: now,
  };

  store.movements.unshift(newMov);

  const day = store.days.find((d) => d.date === targetDate);
  if (day) {
    const itemIndex = store.dayItems.findIndex(
      (di) =>
        di.inventory_day_id === day.id &&
        di.ingredient_id === movement.ingredient_id,
    );
    if (itemIndex !== -1) {
      const current = store.dayItems[itemIndex];
      if (movement.movement_type === "PURCHASE") {
        current.purchased_qty += movement.quantity;
      } else if (movement.movement_type === "WASTAGE") {
        current.wastage_qty += movement.quantity;
      }
      current.calculated_used_qty = calculateUsedQty(
        current.opening_qty,
        current.purchased_qty,
        current.wastage_qty,
        current.closing_actual_qty,
      );
      current.updated_at = new Date().toISOString();
    }
  }

  writeLocalStore(store);

  if (await isSupabaseAvailable()) {
    try {
      const admin = getSupabaseAdminClient() as any;
      await admin.from("inventory_movements").insert(newMov);
    } catch {}
  }

  return newMov;
}

export async function getInventoryMovements(
  ingredientId?: string,
  limit: number = 50,
): Promise<InventoryMovement[]> {
  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let query = admin
      .from("inventory_movements")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (ingredientId) query = query.eq("ingredient_id", ingredientId);
    const { data, error } = await query;
    if (!error && data) {
      const ingredients = await getInventoryIngredients();
      const ingMap = new Map(ingredients.map((i) => [i.id, i.name]));
      return (data as InventoryMovement[]).map((m) => ({
        ...m,
        quantity: Number(m.quantity) || 0,
        cost: m.cost !== null && m.cost !== undefined ? Number(m.cost) : null,
        ingredient_name: ingMap.get(m.ingredient_id) || m.ingredient_id,
      }));
    }
  }

  const store = readLocalStore();
  let list = store.movements;
  if (ingredientId) {
    list = list.filter((m) => m.ingredient_id === ingredientId);
  }
  return list.slice(0, limit);
}

// 11. Dashboard Aggregation
export async function getInventoryDashboard(
  dateStr?: string,
): Promise<InventoryDashboardData> {
  const { day, items, categories } = await getOrCreateDayRegister(dateStr);
  const ingredients = await getInventoryIngredients();

  const totalIngredients = ingredients.length;
  const totalCategories = categories.length;
  const countedToday = items.filter((i) => i.is_counted).length;

  const ingMap = new Map(ingredients.map((ing) => [ing.id, ing]));
  let lowStockCount = 0;

  for (const item of items) {
    const ing = ingMap.get(item.ingredient_id);
    const minThreshold = ing?.min_stock_level || 0;
    const currentQty =
      item.closing_actual_qty !== null
        ? item.closing_actual_qty
        : item.opening_qty;
    if (currentQty <= minThreshold) {
      lowStockCount++;
    }
  }

  const categoryProgress: Record<
    string,
    {
      categoryId: string;
      categoryCode: string;
      categoryName: string;
      total: number;
      counted: number;
      isDone: boolean;
    }
  > = {};

  for (const cat of categories) {
    const catItems = items.filter((i) => i.category_id === cat.id);
    const countedCat = catItems.filter((i) => i.is_counted).length;
    categoryProgress[cat.id] = {
      categoryId: cat.id,
      categoryCode: cat.code,
      categoryName: cat.name,
      total: catItems.length,
      counted: countedCat,
      isDone: catItems.length > 0 && countedCat === catItems.length,
    };
  }

  return {
    date: day.date,
    day,
    totalIngredients,
    totalCategories,
    countedToday,
    lowStockCount,
    categories,
    items,
    categoryProgress,
  };
}

// 12. Inventory Analytics Data Engine
export interface InventoryAnalyticsData {
  startDate: string;
  endDate: string;
  totalFinalizedDays: number;
  totalConsumptionCost: number; // ₹
  totalPurchasedCost: number; // ₹
  totalWastageCost: number; // ₹
  latestClosingStockValue: number; // ₹
  latestFinalizedDate: string | null;
  missingCostItemsCount: number;
  dailyConsumptionTrend: Array<{
    date: string;
    consumptionCost: number;
    purchasedCost: number;
    wastageCost: number;
  }>;
  categoryConsumption: Array<{
    categoryId: string;
    categoryCode: string;
    categoryName: string;
    consumptionCost: number;
    purchasedCost: number;
    closingStockValue: number;
  }>;
  highestConsumptionIngredients: Array<{
    ingredientId: string;
    ingredientName: string;
    unit: string;
    usedQty: number;
    consumptionCost: number;
    avgUnitCost: number;
  }>;
  mostUsedIngredients: Array<{
    ingredientId: string;
    ingredientName: string;
    unit: string;
    usedQty: number;
  }>;
  mostWastedIngredients: Array<{
    ingredientId: string;
    ingredientName: string;
    unit: string;
    wastageQty: number;
    wastageCost: number;
  }>;
  purchasesHistory: Array<{
    id: string;
    date: string;
    ingredientName: string;
    quantity: number;
    unit: string;
    pricePerUnit: number;
    totalCost: number;
    supplier?: string | null;
  }>;
}

export async function getInventoryAnalytics(
  startDate: string,
  endDate: string,
): Promise<InventoryAnalyticsData> {
  const categories = await getInventoryCategories();
  const ingredients = await getInventoryIngredients();

  let finalizedDays: InventoryDay[] = [];
  let allRelevantDayItems: InventoryDayItem[] = [];
  let allRelevantPurchases: InventoryPurchaseRecord[] = [];

  if (await isSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: daysData } = await admin
      .from("inventory_days")
      .select("*")
      .gte("date", startDate)
      .lte("date", endDate)
      .eq("status", "FINALIZED")
      .order("date", { ascending: true });

    finalizedDays = (daysData || []) as InventoryDay[];

    if (finalizedDays.length > 0) {
      const dayIds = finalizedDays.map((d) => d.id);
      const { data: itemsData } = await admin
        .from("inventory_day_items")
        .select("*")
        .in("inventory_day_id", dayIds);
      allRelevantDayItems = ((itemsData || []) as any[]).map((it) => ({
        ...it,
        opening_qty: Number(it.opening_qty) || 0,
        purchased_qty: Number(it.purchased_qty) || 0,
        wastage_qty: Number(it.wastage_qty) || 0,
        closing_actual_qty:
          it.closing_actual_qty !== null && it.closing_actual_qty !== undefined
            ? Number(it.closing_actual_qty)
            : null,
        calculated_used_qty:
          it.calculated_used_qty !== null && it.calculated_used_qty !== undefined
            ? Number(it.calculated_used_qty)
            : null,
        unit_cost:
          it.unit_cost !== null && it.unit_cost !== undefined
            ? Number(it.unit_cost)
            : null,
        closing_stock_value:
          it.closing_stock_value !== null && it.closing_stock_value !== undefined
            ? Number(it.closing_stock_value)
            : null,
        used_cost:
          it.used_cost !== null && it.used_cost !== undefined
            ? Number(it.used_cost)
            : null,
        wastage_cost:
          it.wastage_cost !== null && it.wastage_cost !== undefined
            ? Number(it.wastage_cost)
            : null,
        total_purchase_cost:
          it.total_purchase_cost !== null && it.total_purchase_cost !== undefined
            ? Number(it.total_purchase_cost)
            : 0,
      }));
    }

    const { data: purchasesData } = await admin
      .from("inventory_purchases")
      .select("*")
      .gte("date", startDate)
      .lte("date", endDate)
      .order("date", { ascending: false });

    allRelevantPurchases = ((purchasesData || []) as any[]).map((p) => ({
      ...p,
      quantity: Number(p.quantity) || 0,
      price_per_unit: Number(p.price_per_unit) || 0,
      total_cost: Number(p.total_cost) || 0,
    }));
  } else {
    const store = readLocalStore();
    finalizedDays = store.days
      .filter(
        (d) =>
          d.date >= startDate && d.date <= endDate && d.status === "FINALIZED",
      )
      .sort((a, b) => a.date.localeCompare(b.date));
    allRelevantDayItems = store.dayItems;
    allRelevantPurchases = (store.purchases || []).filter(
      (p) => p.date >= startDate && p.date <= endDate,
    );
  }

  const latestFinalizedDay =
    finalizedDays.length > 0 ? finalizedDays[finalizedDays.length - 1] : null;

  let totalConsumptionCost = 0;
  let totalPurchasedCost = 0;
  let totalWastageCost = 0;
  let latestClosingStockValue = 0;

  if (latestFinalizedDay) {
    const latestItems = allRelevantDayItems.filter(
      (di) => di.inventory_day_id === latestFinalizedDay.id,
    );
    for (const it of latestItems) {
      if (it.closing_stock_value) {
        latestClosingStockValue += it.closing_stock_value;
      }
    }
  }

  // Groupings by ingredient and category
  const ingUsageMap: Record<
    string,
    {
      ingredientId: string;
      ingredientName: string;
      unit: string;
      usedQty: number;
      consumptionCost: number;
      unitCosts: number[];
      wastageQty: number;
      wastageCost: number;
    }
  > = {};

  const catConsumptionMap: Record<
    string,
    {
      categoryId: string;
      categoryCode: string;
      categoryName: string;
      consumptionCost: number;
      purchasedCost: number;
      closingStockValue: number;
    }
  > = {};

  for (const cat of categories) {
    catConsumptionMap[cat.id] = {
      categoryId: cat.id,
      categoryCode: cat.code,
      categoryName: cat.name,
      consumptionCost: 0,
      purchasedCost: 0,
      closingStockValue: 0,
    };
  }

  const dailyConsumptionTrend: Array<{
    date: string;
    consumptionCost: number;
    purchasedCost: number;
    wastageCost: number;
  }> = [];

  let missingCostItemsCount = 0;

  for (const day of finalizedDays) {
    const dayItems = allRelevantDayItems.filter(
      (di) => di.inventory_day_id === day.id,
    );
    let dayUsedVal = 0;
    let dayPurchaseVal = 0;
    let dayWastageVal = 0;

    for (const it of dayItems) {
      if (!ingUsageMap[it.ingredient_id]) {
        ingUsageMap[it.ingredient_id] = {
          ingredientId: it.ingredient_id,
          ingredientName: it.ingredient_name,
          unit: it.unit,
          usedQty: 0,
          consumptionCost: 0,
          unitCosts: [],
          wastageQty: 0,
          wastageCost: 0,
        };
      }

      if (it.calculated_used_qty !== null && it.calculated_used_qty > 0) {
        ingUsageMap[it.ingredient_id].usedQty += it.calculated_used_qty;
      }

      if (it.used_cost !== null && it.used_cost !== undefined) {
        ingUsageMap[it.ingredient_id].consumptionCost += it.used_cost;
        dayUsedVal += it.used_cost;
        if (catConsumptionMap[it.category_id]) {
          catConsumptionMap[it.category_id].consumptionCost += it.used_cost;
        }
      } else if (
        it.calculated_used_qty !== null &&
        it.calculated_used_qty > 0
      ) {
        missingCostItemsCount++;
      }

      if (it.unit_cost) {
        ingUsageMap[it.ingredient_id].unitCosts.push(it.unit_cost);
      }

      if (it.wastage_qty > 0) {
        ingUsageMap[it.ingredient_id].wastageQty += it.wastage_qty;
        if (it.wastage_cost) {
          ingUsageMap[it.ingredient_id].wastageCost += it.wastage_cost;
          dayWastageVal += it.wastage_cost;
        }
      }

      if (it.total_purchase_cost) {
        dayPurchaseVal += it.total_purchase_cost;
        if (catConsumptionMap[it.category_id]) {
          catConsumptionMap[it.category_id].purchasedCost +=
            it.total_purchase_cost;
        }
      }
    }

    totalConsumptionCost += dayUsedVal;
    totalPurchasedCost += dayPurchaseVal;
    totalWastageCost += dayWastageVal;

    dailyConsumptionTrend.push({
      date: day.date,
      consumptionCost: Number(dayUsedVal.toFixed(2)),
      purchasedCost: Number(dayPurchaseVal.toFixed(2)),
      wastageCost: Number(dayWastageVal.toFixed(2)),
    });
  }

  // In latest day, record category closing stock value
  if (latestFinalizedDay) {
    const latestItems = allRelevantDayItems.filter(
      (di) => di.inventory_day_id === latestFinalizedDay.id,
    );
    for (const it of latestItems) {
      if (it.closing_stock_value && catConsumptionMap[it.category_id]) {
        catConsumptionMap[it.category_id].closingStockValue +=
          it.closing_stock_value;
      }
    }
  }

  const allUsageList = Object.values(ingUsageMap);

  // Highest consumption cost
  const highestConsumptionIngredients = [...allUsageList]
    .filter((u) => u.consumptionCost > 0)
    .sort((a, b) => b.consumptionCost - a.consumptionCost)
    .slice(0, 15)
    .map((u) => ({
      ingredientId: u.ingredientId,
      ingredientName: u.ingredientName,
      unit: u.unit,
      usedQty: Number(u.usedQty.toFixed(2)),
      consumptionCost: Number(u.consumptionCost.toFixed(2)),
      avgUnitCost:
        u.unitCosts.length > 0
          ? Number(
              (
                u.unitCosts.reduce((a, b) => a + b, 0) / u.unitCosts.length
              ).toFixed(2),
            )
          : 0,
    }));

  // Most used ingredients by quantity (preserving units)
  const mostUsedIngredients = [...allUsageList]
    .filter((u) => u.usedQty > 0)
    .sort((a, b) => b.usedQty - a.usedQty)
    .slice(0, 15)
    .map((u) => ({
      ingredientId: u.ingredientId,
      ingredientName: u.ingredientName,
      unit: u.unit,
      usedQty: Number(u.usedQty.toFixed(2)),
    }));

  // Most wasted ingredients
  const mostWastedIngredients = [...allUsageList]
    .filter((u) => u.wastageQty > 0)
    .sort(
      (a, b) => b.wastageCost - a.wastageCost || b.wastageQty - a.wastageQty,
    )
    .slice(0, 15)
    .map((u) => ({
      ingredientId: u.ingredientId,
      ingredientName: u.ingredientName,
      unit: u.unit,
      wastageQty: Number(u.wastageQty.toFixed(2)),
      wastageCost: Number(u.wastageCost.toFixed(2)),
    }));

  // Filter purchases for date range
  const purchasesHistory = allRelevantPurchases
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((p) => {
      const ing = ingredients.find((i) => i.id === p.ingredient_id);
      return {
        id: p.id,
        date: p.date,
        ingredientName: p.ingredient_name || ing?.name || p.ingredient_id,
        quantity: p.quantity,
        unit: p.unit,
        pricePerUnit: p.price_per_unit,
        totalCost: p.total_cost,
        supplier: p.supplier || null,
      };
    });

  return {
    startDate,
    endDate,
    totalFinalizedDays: finalizedDays.length,
    totalConsumptionCost: Number(totalConsumptionCost.toFixed(2)),
    totalPurchasedCost: Number(totalPurchasedCost.toFixed(2)),
    totalWastageCost: Number(totalWastageCost.toFixed(2)),
    latestClosingStockValue: Number(latestClosingStockValue.toFixed(2)),
    latestFinalizedDate: latestFinalizedDay?.date || null,
    missingCostItemsCount,
    dailyConsumptionTrend,
    categoryConsumption: Object.values(catConsumptionMap).map((c) => ({
      ...c,
      consumptionCost: Number(c.consumptionCost.toFixed(2)),
      purchasedCost: Number(c.purchasedCost.toFixed(2)),
      closingStockValue: Number(c.closingStockValue.toFixed(2)),
    })),
    highestConsumptionIngredients,
    mostUsedIngredients,
    mostWastedIngredients,
    purchasesHistory,
  };
}

// 13. CSV Export Generator
export function generateRegisterCSV(
  day: InventoryDay,
  items: InventoryDayItem[],
  categories: InventoryCategory[],
): string {
  const lines: string[] = [];
  lines.push(`SPIRAL CAFE — DAILY INVENTORY REGISTER`);
  lines.push(
    `Date: ${day.date}, Status: ${day.status}, Staff: ${day.checked_by || "Staff"}`,
  );
  lines.push(
    `Formula: Used = Opening + Purchased - Wastage - Closing Actual | Stock Value = Closing Actual * Weighted Avg Cost`,
  );
  lines.push("");
  lines.push(
    "Item #,Category,Ingredient,Unit,Opening,Purchased,Wastage,Closing Actual,Unit Cost (Rs),Stock Value (Rs),Used,Used Cost (Rs),Status,Notes",
  );

  const catMap = new Map(categories.map((c) => [c.id, c]));

  for (const item of items) {
    const cat = catMap.get(item.category_id);
    const catLabel = cat ? `[${cat.code}] ${cat.name}` : item.category_name;
    const closingStr =
      item.closing_actual_qty !== null
        ? item.closing_actual_qty.toString()
        : "";
    const unitCostStr =
      item.unit_cost !== null && item.unit_cost !== undefined
        ? item.unit_cost.toFixed(2)
        : "Not Set";
    const stockValStr =
      item.closing_stock_value !== null &&
      item.closing_stock_value !== undefined
        ? item.closing_stock_value.toFixed(2)
        : "";
    const usedStr =
      item.calculated_used_qty !== null
        ? item.calculated_used_qty.toString()
        : "";
    const usedCostStr =
      item.used_cost !== null && item.used_cost !== undefined
        ? item.used_cost.toFixed(2)
        : "";
    const statusStr = item.is_counted ? "COUNTED" : "PENDING";
    const notesClean = (item.notes || "").replace(/"/g, '""');

    lines.push(
      [
        item.ingredient_number,
        `"${catLabel}"`,
        `"${item.ingredient_name}"`,
        item.unit,
        item.opening_qty,
        item.purchased_qty,
        item.wastage_qty,
        closingStr,
        unitCostStr,
        stockValStr,
        usedStr,
        usedCostStr,
        statusStr,
        `"${notesClean}"`,
      ].join(","),
    );
  }

  return lines.join("\r\n");
}
