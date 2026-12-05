import fs from "fs";
import path from "path";
import { getSupabaseAdminClient } from "./supabase/admin";
import { getKolkataDateString } from "@/types/inventory";
import {
  PreparationCategory,
  PreparationItem,
  PreparationRegister,
  PreparationRegisterEntry,
  PreparationAuditLog,
  PreparationUnit,
  PreparationConflictItem,
  DEFAULT_PREPARATION_CATEGORIES,
  DEFAULT_PREPARATION_ITEMS,
  calculatePrepClosing,
  isEntryComplete,
  getDayNameFromDate,
  canConvertPrepUnit,
  convertPrepQty,
  getBaseUnit,
  isWeightUnit,
  roundPrepQty,
} from "@/types/preparation";

export * from "@/types/preparation";

// ---------------------------------------------------------------------------
// LOCAL FALLBACK STORE (Completely isolated from inventory_store.json)
// ---------------------------------------------------------------------------

interface PreparationLocalStore {
  categories: PreparationCategory[];
  items: PreparationItem[];
  registers: PreparationRegister[];
  entries: PreparationRegisterEntry[];
  auditLogs: PreparationAuditLog[];
}

function getPrepStorePath(): string {
  if (process.env.TEST_PREPARATION_STORE_PATH) {
    return process.env.TEST_PREPARATION_STORE_PATH;
  }
  const p1 = path.join(process.cwd(), "src", "data", "preparation_store.json");
  if (fs.existsSync(/*turbopackIgnore: true*/ p1)) return p1;
  const p2 = path.join(
    process.cwd(),
    "menu-card",
    "src",
    "data",
    "preparation_store.json"
  );
  if (fs.existsSync(/*turbopackIgnore: true*/ path.dirname(p2))) return p2;
  return p1;
}

function readPrepStore(): PreparationLocalStore {
  const filePath = getPrepStorePath();
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ filePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (!parsed.categories?.length) {
        parsed.categories = [...DEFAULT_PREPARATION_CATEGORIES];
      }
      if (!parsed.items?.length) {
        parsed.items = [...DEFAULT_PREPARATION_ITEMS];
      }
      if (!parsed.registers) parsed.registers = [];
      if (!parsed.entries) parsed.entries = [];
      if (!parsed.auditLogs) parsed.auditLogs = [];
      return parsed;
    }
  } catch (err) {
    console.warn("Failed reading local preparation store, initializing defaults:", err);
  }

  const initial: PreparationLocalStore = {
    categories: [...DEFAULT_PREPARATION_CATEGORIES],
    items: [...DEFAULT_PREPARATION_ITEMS],
    registers: [],
    entries: [],
    auditLogs: [],
  };

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(initial, null, 2), "utf-8");
  } catch {}

  return initial;
}

function writePrepStore(store: PreparationLocalStore): void {
  const filePath = getPrepStorePath();
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2), "utf-8");
  } catch (err) {
    console.error("Error writing local preparation store:", err);
  }
}

async function isPrepSupabaseAvailable(): Promise<boolean> {
  if (process.env.TEST_PREPARATION_STORE_PATH) return false;
  try {
    const admin = getSupabaseAdminClient() as any;
    const { error } = await admin
      .from("preparation_categories")
      .select("id")
      .limit(1);
    return !error;
  } catch {
    return false;
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// AUDIT LOGGING
// ---------------------------------------------------------------------------

export async function logPreparationAudit(params: {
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
}): Promise<PreparationAuditLog> {
  const entry: PreparationAuditLog = {
    id: makeId("prep_aud"),
    register_id: params.register_id ?? null,
    item_id: params.item_id ?? null,
    action: params.action,
    actor_name: params.actor_name,
    actor_role: params.actor_role,
    reason: params.reason ?? null,
    original_value: params.original_value ?? null,
    corrected_value: params.corrected_value ?? null,
    affected_balance_type: params.affected_balance_type ?? null,
    downstream_conflicts: params.downstream_conflicts ?? null,
    payload: params.payload ?? null,
    created_at: new Date().toISOString(),
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    await admin.from("preparation_audit_logs").insert(entry);
    return entry;
  }

  const store = readPrepStore();
  store.auditLogs.unshift(entry);
  writePrepStore(store);
  return entry;
}

export async function getPreparationAuditLogs(options?: {
  registerId?: string;
  itemId?: string;
  limit?: number;
}): Promise<PreparationAuditLog[]> {
  const limit = options?.limit ?? 100;

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let q = admin
      .from("preparation_audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (options?.registerId) q = q.eq("register_id", options.registerId);
    if (options?.itemId) q = q.eq("item_id", options.itemId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []) as PreparationAuditLog[];
  }

  const store = readPrepStore();
  return store.auditLogs
    .filter((l) => {
      if (options?.registerId && l.register_id !== options.registerId) return false;
      if (options?.itemId && l.item_id !== options.itemId) return false;
      return true;
    })
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// CATEGORIES & ITEMS MASTER (Idempotent seed & CRUD)
// ---------------------------------------------------------------------------

async function ensureSupabaseSeeded(): Promise<void> {
  const admin = getSupabaseAdminClient() as any;
  const { data: cats } = await admin.from("preparation_categories").select("id");
  if (!cats || cats.length === 0) {
    await admin
      .from("preparation_categories")
      .upsert(DEFAULT_PREPARATION_CATEGORIES, { onConflict: "id", ignoreDuplicates: true });
  }
  const { data: items } = await admin.from("preparation_items").select("id");
  if (!items || items.length === 0) {
    await admin
      .from("preparation_items")
      .upsert(DEFAULT_PREPARATION_ITEMS, { onConflict: "id", ignoreDuplicates: true });
  }
}

export async function getPreparationCategories(): Promise<PreparationCategory[]> {
  if (await isPrepSupabaseAvailable()) {
    await ensureSupabaseSeeded();
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("preparation_categories")
      .select("*")
      .eq("is_active", true)
      .order("display_order", { ascending: true });
    if (error) throw new Error(error.message);
    return (data || []) as PreparationCategory[];
  }

  const store = readPrepStore();
  return store.categories
    .filter((c) => c.is_active)
    .sort((a, b) => a.display_order - b.display_order);
}

export async function createPreparationCategory(
  input: { code?: string; name: string; display_order?: number },
  actor: { name: string; role: string }
): Promise<PreparationCategory> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error("Category name is required");

  const existingCats = await getPreparationCategories();
  if (existingCats.some((c) => c.name.trim().toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`Preparation category "${cleanName}" already exists.`);
  }

  const nextOrder =
    input.display_order ?? existingCats.reduce((m, c) => Math.max(m, c.display_order), 0) + 1;
  const cleanCode =
    (input.code || String.fromCharCode(65 + existingCats.length)).trim().toUpperCase();

  const now = new Date().toISOString();
  const newCat: PreparationCategory = {
    id: makeId("prep_cat"),
    code: cleanCode,
    name: cleanName,
    display_order: nextOrder,
    is_active: true,
    created_at: now,
    updated_at: now,
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("preparation_categories")
      .insert(newCat)
      .select()
      .single();
    if (error) throw new Error(error.message);
    await logPreparationAudit({
      action: "MASTER_CATEGORY_CREATED",
      actor_name: actor.name,
      actor_role: actor.role,
      payload: { category: data },
    });
    return data as PreparationCategory;
  }

  const store = readPrepStore();
  store.categories.push(newCat);
  writePrepStore(store);

  await logPreparationAudit({
    action: "MASTER_CATEGORY_CREATED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: { category: newCat },
  });

  return newCat;
}

export async function updatePreparationCategory(
  id: string,
  patch: Partial<{ code: string; name: string; display_order: number; is_active: boolean }>,
  actor: { name: string; role: string }
): Promise<PreparationCategory> {
  const existingCats = await getPreparationCategories();
  const existing = existingCats.find((c) => c.id === id);
  if (!existing) throw new Error("Preparation category not found");

  const updated: PreparationCategory = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    code: patch.code !== undefined ? patch.code.trim().toUpperCase() : existing.code,
    updated_at: new Date().toISOString(),
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("preparation_categories")
      .update({
        code: updated.code,
        name: updated.name,
        display_order: updated.display_order,
        is_active: updated.is_active,
        updated_at: updated.updated_at,
      })
      .eq("id", id)
      .select()
      .single();
    if (error) throw new Error(error.message);
    await logPreparationAudit({
      action: "MASTER_CATEGORY_UPDATED",
      actor_name: actor.name,
      actor_role: actor.role,
      original_value: existing,
      corrected_value: data,
    });
    return data as PreparationCategory;
  }

  const store = readPrepStore();
  const idx = store.categories.findIndex((c) => c.id === id);
  if (idx !== -1) store.categories[idx] = updated;
  writePrepStore(store);

  await logPreparationAudit({
    action: "MASTER_CATEGORY_UPDATED",
    actor_name: actor.name,
    actor_role: actor.role,
    original_value: existing,
    corrected_value: updated,
  });

  return updated;
}

export async function deletePreparationCategory(
  id: string,
  actor: { name: string; role: string }
): Promise<boolean> {
  const activeItems = await getPreparationItems(false);
  const itemsInCat = activeItems.filter((i) => i.category_id === id);
  if (itemsInCat.length > 0) {
    throw new Error(
      `Cannot delete category with ${itemsInCat.length} active preparation item(s). Delete or move them first.`
    );
  }

  const now = new Date().toISOString();
  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { error } = await admin
      .from("preparation_categories")
      .update({ is_active: false, updated_at: now })
      .eq("id", id);
    if (error) throw new Error(error.message);
  } else {
    const store = readPrepStore();
    const idx = store.categories.findIndex((c) => c.id === id);
    if (idx !== -1) {
      store.categories[idx] = { ...store.categories[idx], is_active: false, updated_at: now };
      writePrepStore(store);
    }
  }

  await logPreparationAudit({
    action: "MASTER_CATEGORY_DELETED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: { category_id: id },
  });
  return true;
}

export async function deletePreparationItem(
  id: string,
  actor: { name: string; role: string }
): Promise<boolean> {
  const all = await getPreparationItems(true);
  const existing = all.find((i) => i.id === id);
  if (!existing) throw new Error("Preparation item not found");

  const now = new Date().toISOString();
  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { error } = await admin
      .from("preparation_items")
      .update({ is_active: false, updated_at: now })
      .eq("id", id);
    if (error) throw new Error(error.message);

    // Also remove from any open DRAFT preparation registers while preserving CLOSED/CORRECTED history
    const { data: draftRegs } = await admin
      .from("preparation_registers")
      .select("id")
      .eq("status", "DRAFT");
    const draftIds = (draftRegs || []).map((r: any) => r.id);
    if (draftIds.length > 0) {
      await admin
        .from("preparation_register_entries")
        .delete()
        .eq("item_id", id)
        .in("register_id", draftIds);
    }
  } else {
    const store = readPrepStore();
    const idx = store.items.findIndex((i) => i.id === id);
    if (idx !== -1) {
      store.items[idx] = { ...store.items[idx], is_active: false, updated_at: now };
    }
    const draftRegIds = new Set(
      store.registers.filter((r) => r.status === "DRAFT").map((r) => r.id)
    );
    store.entries = store.entries.filter(
      (e) => !(e.item_id === id && draftRegIds.has(e.register_id))
    );
    writePrepStore(store);
  }

  await logPreparationAudit({
    item_id: id,
    action: "MASTER_ITEM_DELETED",
    actor_name: actor.name,
    actor_role: actor.role,
    original_value: { name: existing.name, category_id: existing.category_id },
  });
  return true;
}

export async function getPreparationItems(
  includeInactive = false
): Promise<PreparationItem[]> {
  if (await isPrepSupabaseAvailable()) {
    await ensureSupabaseSeeded();
    const admin = getSupabaseAdminClient() as any;
    let q = admin
      .from("preparation_items")
      .select("*")
      .order("category_id", { ascending: true })
      .order("display_order", { ascending: true })
      .order("item_number", { ascending: true });
    if (!includeInactive) q = q.eq("is_active", true);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []) as PreparationItem[];
  }

  const store = readPrepStore();
  return store.items
    .filter((i) => includeInactive || i.is_active)
    .sort((a, b) => {
      if (a.category_id !== b.category_id) {
        return a.category_id.localeCompare(b.category_id);
      }
      if (a.display_order !== b.display_order) {
        return a.display_order - b.display_order;
      }
      return a.item_number - b.item_number;
    });
}

export async function createPreparationItem(
  input: {
    name: string;
    category_id: string;
    default_unit: PreparationUnit;
    allowed_units?: PreparationUnit[];
    conversion_factor?: number | null;
    conversion_from_unit?: PreparationUnit | null;
    conversion_to_unit?: PreparationUnit | null;
    display_order?: number;
    notes?: string | null;
  },
  actor: { name: string; role: string }
): Promise<PreparationItem> {
  const now = new Date().toISOString();
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error("Item name is required");

  const allowed: PreparationUnit[] =
    input.allowed_units && input.allowed_units.length > 0
      ? Array.from(new Set([input.default_unit, ...input.allowed_units]))
      : [input.default_unit];

  const existingItems = await getPreparationItems(true);
  const catItems = existingItems.filter((i) => i.category_id === input.category_id);
  const duplicate = catItems.find(
    (i) => i.is_active && i.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`Item "${cleanName}" already exists in this preparation category.`);
  }

  const maxNum = catItems.reduce((m, i) => Math.max(m, i.item_number), 0);
  const nextNum = maxNum + 1;

  const newItem: PreparationItem = {
    id: makeId("prep_item"),
    category_id: input.category_id,
    item_number: nextNum,
    name: cleanName,
    default_unit: input.default_unit,
    allowed_units: allowed,
    conversion_factor: input.conversion_factor ?? null,
    conversion_from_unit: input.conversion_from_unit ?? null,
    conversion_to_unit: input.conversion_to_unit ?? null,
    display_order: input.display_order ?? nextNum,
    is_active: true,
    notes: input.notes ?? null,
    created_at: now,
    updated_at: now,
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("preparation_items")
      .insert(newItem)
      .select()
      .single();
    if (error) throw new Error(error.message);
    await logPreparationAudit({
      item_id: data.id,
      action: "MASTER_ITEM_CREATED",
      actor_name: actor.name,
      actor_role: actor.role,
      payload: { item: data },
    });
    return data as PreparationItem;
  }

  const store = readPrepStore();
  store.items.push(newItem);
  writePrepStore(store);

  await logPreparationAudit({
    item_id: newItem.id,
    action: "MASTER_ITEM_CREATED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: { item: newItem },
  });

  return newItem;
}

export async function updatePreparationItem(
  id: string,
  patch: Partial<{
    name: string;
    category_id: string;
    default_unit: PreparationUnit;
    allowed_units: PreparationUnit[];
    conversion_factor: number | null;
    conversion_from_unit: PreparationUnit | null;
    conversion_to_unit: PreparationUnit | null;
    display_order: number;
    is_active: boolean;
    notes: string | null;
  }>,
  actor: { name: string; role: string }
): Promise<PreparationItem> {
  const all = await getPreparationItems(true);
  const existing = all.find((i) => i.id === id);
  if (!existing) throw new Error("Preparation item not found");

  const updated: PreparationItem = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    updated_at: new Date().toISOString(),
  };

  if (
    updated.allowed_units &&
    !updated.allowed_units.includes(updated.default_unit)
  ) {
    updated.allowed_units = [updated.default_unit, ...updated.allowed_units];
  }

  const unitChanged =
    patch.default_unit !== undefined && patch.default_unit !== existing.default_unit;

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data, error } = await admin
      .from("preparation_items")
      .update({
        name: updated.name,
        category_id: updated.category_id,
        default_unit: updated.default_unit,
        allowed_units: updated.allowed_units,
        conversion_factor: updated.conversion_factor,
        conversion_from_unit: updated.conversion_from_unit,
        conversion_to_unit: updated.conversion_to_unit,
        display_order: updated.display_order,
        is_active: updated.is_active,
        notes: updated.notes,
        updated_at: updated.updated_at,
      })
      .eq("id", id)
      .select()
      .single();
    if (error) throw new Error(error.message);

    await logPreparationAudit({
      item_id: id,
      action: unitChanged ? "UNIT_CHANGED" : "MASTER_ITEM_UPDATED",
      actor_name: actor.name,
      actor_role: actor.role,
      original_value: {
        name: existing.name,
        default_unit: existing.default_unit,
        allowed_units: existing.allowed_units,
        conversion_factor: existing.conversion_factor,
        is_active: existing.is_active,
      },
      corrected_value: {
        name: data.name,
        default_unit: data.default_unit,
        allowed_units: data.allowed_units,
        conversion_factor: data.conversion_factor,
        is_active: data.is_active,
      },
    });
    return data as PreparationItem;
  }

  const store = readPrepStore();
  const idx = store.items.findIndex((i) => i.id === id);
  if (idx !== -1) store.items[idx] = updated;
  writePrepStore(store);

  await logPreparationAudit({
    item_id: id,
    action: unitChanged ? "UNIT_CHANGED" : "MASTER_ITEM_UPDATED",
    actor_name: actor.name,
    actor_role: actor.role,
    original_value: {
      name: existing.name,
      default_unit: existing.default_unit,
      allowed_units: existing.allowed_units,
      conversion_factor: existing.conversion_factor,
      is_active: existing.is_active,
    },
    corrected_value: {
      name: updated.name,
      default_unit: updated.default_unit,
      allowed_units: updated.allowed_units,
      conversion_factor: updated.conversion_factor,
      is_active: updated.is_active,
    },
  });

  return updated;
}

// ---------------------------------------------------------------------------
// DAILY REGISTER & CARRY-FORWARD ENGINE
// ---------------------------------------------------------------------------

async function getPreviousClosedRegisterAndEntries(
  dateStr: string
): Promise<{
  register: PreparationRegister | null;
  entriesByItemId: Map<string, PreparationRegisterEntry>;
}> {
  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { data: prevRegs } = await admin
      .from("preparation_registers")
      .select("*")
      .lt("date", dateStr)
      .in("status", ["CLOSED", "CORRECTED"])
      .order("date", { ascending: false })
      .limit(1);

    const prevReg = prevRegs && prevRegs.length > 0 ? (prevRegs[0] as PreparationRegister) : null;
    const map = new Map<string, PreparationRegisterEntry>();
    if (prevReg) {
      const { data: prevEntries } = await admin
        .from("preparation_register_entries")
        .select("*")
        .eq("register_id", prevReg.id);
      for (const e of prevEntries || []) {
        map.set(e.item_id, e as PreparationRegisterEntry);
      }
    }
    return { register: prevReg, entriesByItemId: map };
  }

  const store = readPrepStore();
  const prevRegs = store.registers
    .filter((r) => r.date < dateStr && (r.status === "CLOSED" || r.status === "CORRECTED"))
    .sort((a, b) => b.date.localeCompare(a.date));
  const prevReg = prevRegs[0] ?? null;
  const map = new Map<string, PreparationRegisterEntry>();
  if (prevReg) {
    for (const e of store.entries) {
      if (e.register_id === prevReg.id) {
        map.set(e.item_id, e);
      }
    }
  }
  return { register: prevReg, entriesByItemId: map };
}

function computeCarryForwardOpening(
  item: PreparationItem,
  prevEntry?: PreparationRegisterEntry
): {
  opening_qty: number | null;
  unit: PreparationUnit;
  opening_source: "CARRY_FORWARD" | "MANUAL";
} {
  if (!prevEntry || prevEntry.closing_qty === null || prevEntry.closing_qty === undefined) {
    return {
      opening_qty: null,
      unit: item.default_unit,
      opening_source: "MANUAL",
    };
  }

  return {
    opening_qty: roundPrepQty(Number(prevEntry.closing_qty)),
    unit: prevEntry.unit,
    opening_source: "CARRY_FORWARD",
  };
}

function detectRegisterConflicts(
  entries: PreparationRegisterEntry[],
  prevEntriesMap: Map<string, PreparationRegisterEntry>,
  itemsMap: Map<string, PreparationItem>
): PreparationConflictItem[] {
  const conflicts: PreparationConflictItem[] = [];
  for (const entry of entries) {
    const prev = prevEntriesMap.get(entry.item_id);
    if (!prev || prev.closing_qty === null || prev.closing_qty === undefined) continue;

    let expectedOpening = Number(prev.closing_qty);
    if (prev.unit !== entry.unit) {
      const itemDef = itemsMap.get(entry.item_id);
      if (canConvertPrepUnit(prev.unit, entry.unit, itemDef)) {
        expectedOpening = convertPrepQty(expectedOpening, prev.unit, entry.unit, itemDef);
      } else {
        conflicts.push({
          item_id: entry.item_id,
          item_name: entry.item_name,
          unit: entry.unit,
          current_opening: entry.opening_qty,
          expected_opening: expectedOpening,
        });
        continue;
      }
    }

    if (
      entry.opening_qty !== null &&
      entry.opening_qty !== undefined &&
      Math.abs(roundPrepQty(entry.opening_qty) - roundPrepQty(expectedOpening)) > 0.0001
    ) {
      conflicts.push({
        item_id: entry.item_id,
        item_name: entry.item_name,
        unit: entry.unit,
        current_opening: entry.opening_qty,
        expected_opening: roundPrepQty(expectedOpening),
      });
    }
  }
  return conflicts;
}

export async function getPreparationRegisterByDate(
  dateInput?: string,
  actor?: { name: string; role: string }
): Promise<{
  register: PreparationRegister;
  categories: PreparationCategory[];
  items: PreparationItem[];
  entries: PreparationRegisterEntry[];
  previousClosedDate: string | null;
}> {
  const dateStr = dateInput || getKolkataDateString();
  const categories = await getPreparationCategories();
  const activeItems = await getPreparationItems(false);
  const allItems = await getPreparationItems(true);
  const itemsMap = new Map(allItems.map((i) => [i.id, i]));
  const { register: prevClosedReg, entriesByItemId: prevMap } =
    await getPreviousClosedRegisterAndEntries(dateStr);

  const now = new Date().toISOString();

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let { data: reg } = await admin
      .from("preparation_registers")
      .select("*")
      .eq("date", dateStr)
      .maybeSingle();

    if (!reg) {
      const newReg: PreparationRegister = {
        id: makeId("prep_reg"),
        date: dateStr,
        day_name: getDayNameFromDate(dateStr),
        shift: "Morning",
        head_chef: "",
        status: "DRAFT",
        last_saved_at: null,
        closed_by: null,
        closed_at: null,
        has_conflict: false,
        conflict_details: null,
        notes: null,
        created_at: now,
        updated_at: now,
      };
      const { data: insertedReg, error: regErr } = await admin
        .from("preparation_registers")
        .upsert(newReg, { onConflict: "date", ignoreDuplicates: true })
        .select()
        .maybeSingle();
      if (regErr) {
        const { data: retry } = await admin
          .from("preparation_registers")
          .select("*")
          .eq("date", dateStr)
          .single();
        reg = retry;
      } else {
        reg = insertedReg;
      }
      if (actor && reg) {
        await logPreparationAudit({
          register_id: reg.id,
          action: "REGISTER_CREATED",
          actor_name: actor.name,
          actor_role: actor.role,
          payload: { date: dateStr, previousClosedDate: prevClosedReg?.date ?? null },
        });
      }
    }

    const { data: existingEntries } = await admin
      .from("preparation_register_entries")
      .select("*")
      .eq("register_id", reg.id);

    const existingMap = new Map<string, PreparationRegisterEntry>(
      (existingEntries || []).map((e: any) => [e.item_id, e as PreparationRegisterEntry])
    );

    const missingEntries: PreparationRegisterEntry[] = [];
    for (const item of activeItems) {
      if (!existingMap.has(item.id)) {
        const cf = computeCarryForwardOpening(item, prevMap.get(item.id));
        missingEntries.push({
          id: makeId("prep_ent"),
          register_id: reg.id,
          item_id: item.id,
          category_id: item.category_id,
          item_number: item.item_number,
          item_name: item.name,
          unit: cf.unit,
          base_unit: getBaseUnit(cf.unit),
          opening_qty: cf.opening_qty,
          prepared_qty: null,
          used_qty: null,
          wastage_qty: null,
          closing_qty: null,
          opening_base_qty:
            cf.opening_qty !== null && isWeightUnit(cf.unit)
              ? convertPrepQty(cf.opening_qty, cf.unit, "g")
              : cf.opening_qty,
          closing_base_qty: null,
          prepared_by: "",
          checked_by: "",
          is_completed: false,
          is_confirmed_zero: false,
          opening_source: cf.opening_source,
          notes: null,
          created_at: now,
          updated_at: now,
        });
      }
    }

    if (missingEntries.length > 0) {
      await admin
        .from("preparation_register_entries")
        .upsert(missingEntries, { onConflict: "register_id,item_id", ignoreDuplicates: true });
    }

    const { data: finalEntries } = await admin
      .from("preparation_register_entries")
      .select("*")
      .eq("register_id", reg.id)
      .order("category_id", { ascending: true })
      .order("item_number", { ascending: true });

    const entries = (finalEntries || []) as PreparationRegisterEntry[];

    if (reg.status === "DRAFT" && prevClosedReg) {
      const conflicts = detectRegisterConflicts(entries, prevMap, itemsMap);
      const hasConflict = conflicts.length > 0;
      if (hasConflict !== Boolean(reg.has_conflict)) {
        await admin
          .from("preparation_registers")
          .update({
            has_conflict: hasConflict,
            conflict_details: hasConflict ? conflicts : null,
            updated_at: now,
          })
          .eq("id", reg.id);
        reg.has_conflict = hasConflict;
        reg.conflict_details = hasConflict ? conflicts : null;
      }
    }

    return {
      register: reg as PreparationRegister,
      categories,
      items: allItems,
      entries,
      previousClosedDate: prevClosedReg?.date ?? null,
    };
  }

  // Local Store Mode
  const store = readPrepStore();
  let reg = store.registers.find((r) => r.date === dateStr);
  let createdNew = false;

  if (!reg) {
    reg = {
      id: makeId("prep_reg"),
      date: dateStr,
      day_name: getDayNameFromDate(dateStr),
      shift: "Morning",
      head_chef: "",
      status: "DRAFT",
      last_saved_at: null,
      closed_by: null,
      closed_at: null,
      has_conflict: false,
      conflict_details: null,
      notes: null,
      created_at: now,
      updated_at: now,
    };
    store.registers.push(reg);
    createdNew = true;
  }

  const existingEntries = store.entries.filter((e) => e.register_id === reg!.id);
  const existingMap = new Map(existingEntries.map((e) => [e.item_id, e]));

  for (const item of activeItems) {
    if (!existingMap.has(item.id)) {
      const cf = computeCarryForwardOpening(item, prevMap.get(item.id));
      store.entries.push({
        id: makeId("prep_ent"),
        register_id: reg.id,
        item_id: item.id,
        category_id: item.category_id,
        item_number: item.item_number,
        item_name: item.name,
        unit: cf.unit,
        base_unit: getBaseUnit(cf.unit),
        opening_qty: cf.opening_qty,
        prepared_qty: null,
        used_qty: null,
        wastage_qty: null,
        closing_qty: null,
        opening_base_qty:
          cf.opening_qty !== null && isWeightUnit(cf.unit)
            ? convertPrepQty(cf.opening_qty, cf.unit, "g")
            : cf.opening_qty,
        closing_base_qty: null,
        prepared_by: "",
        checked_by: "",
        is_completed: false,
        is_confirmed_zero: false,
        opening_source: cf.opening_source,
        notes: null,
        created_at: now,
        updated_at: now,
      });
    }
  }

  const regEntries = store.entries
    .filter((e) => e.register_id === reg!.id)
    .sort((a, b) => {
      if (a.category_id !== b.category_id) return a.category_id.localeCompare(b.category_id);
      return a.item_number - b.item_number;
    });

  if (reg.status === "DRAFT" && prevClosedReg) {
    const conflicts = detectRegisterConflicts(regEntries, prevMap, itemsMap);
    reg.has_conflict = conflicts.length > 0;
    reg.conflict_details = conflicts.length > 0 ? conflicts : null;
  }

  writePrepStore(store);

  if (createdNew && actor) {
    await logPreparationAudit({
      register_id: reg.id,
      action: "REGISTER_CREATED",
      actor_name: actor.name,
      actor_role: actor.role,
      payload: { date: dateStr, previousClosedDate: prevClosedReg?.date ?? null },
    });
  }

  return {
    register: reg,
    categories,
    items: allItems,
    entries: regEntries,
    previousClosedDate: prevClosedReg?.date ?? null,
  };
}

// ---------------------------------------------------------------------------
// ENTRY VALIDATION & DRAFT SAVE
// ---------------------------------------------------------------------------

export interface PreparationEntryPatch {
  item_id: string;
  unit?: PreparationUnit;
  opening_qty?: number | null;
  prepared_qty?: number | null;
  used_qty?: number | null;
  wastage_qty?: number | null;
  prepared_by?: string;
  checked_by?: string;
  is_confirmed_zero?: boolean;
  notes?: string | null;
}

function parseOptionalQty(val: unknown, fieldName: string): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (isNaN(num) || !isFinite(num) || num < 0) {
    throw new Error(`Invalid ${fieldName}: must be a non-negative number.`);
  }
  return roundPrepQty(num);
}

export async function savePreparationDraft(
  dateStr: string,
  payload: {
    shift?: string;
    head_chef?: string;
    notes?: string | null;
    entries: PreparationEntryPatch[];
  },
  actor: { name: string; role: string }
): Promise<{
  register: PreparationRegister;
  entries: PreparationRegisterEntry[];
}> {
  const { register, items, entries } = await getPreparationRegisterByDate(dateStr, actor);

  if (register.status === "CLOSED" || register.status === "CORRECTED") {
    throw new Error(
      "This register is already closed. Use the Authorized Correction workflow to modify closed records."
    );
  }

  const now = new Date().toISOString();
  const itemsMap = new Map(items.map((i) => [i.id, i]));
  const entryMap = new Map(entries.map((e) => [e.item_id, e]));
  const updatedEntries: PreparationRegisterEntry[] = [];
  let initialOpeningLogged = false;

  for (const patch of payload.entries || []) {
    const existing = entryMap.get(patch.item_id);
    if (!existing) continue;
    const itemDef = itemsMap.get(patch.item_id);

    let nextUnit = existing.unit;
    let nextOpening =
      patch.opening_qty !== undefined
        ? parseOptionalQty(patch.opening_qty, "opening")
        : existing.opening_qty;
    let nextPrepared =
      patch.prepared_qty !== undefined
        ? parseOptionalQty(patch.prepared_qty, "prepared")
        : existing.prepared_qty;
    let nextUsed =
      patch.used_qty !== undefined
        ? parseOptionalQty(patch.used_qty, "used")
        : existing.used_qty;
    let nextWastage =
      patch.wastage_qty !== undefined
        ? parseOptionalQty(patch.wastage_qty, "wastage")
        : existing.wastage_qty;

    if (patch.unit && patch.unit !== existing.unit) {
      if (itemDef && !itemDef.allowed_units.includes(patch.unit)) {
        throw new Error(
          `Unit "${patch.unit}" is not permitted for "${existing.item_name}". Allowed: ${itemDef.allowed_units.join(", ")}.`
        );
      }

      const hasExistingBalance =
        (nextOpening !== null && nextOpening > 0) ||
        (existing.closing_qty !== null && existing.closing_qty > 0);

      if (!canConvertPrepUnit(existing.unit, patch.unit, itemDef)) {
        if (hasExistingBalance) {
          throw new Error(
            `Cannot change unit of "${existing.item_name}" from ${existing.unit} to ${patch.unit} while an opening/closing balance exists without an explicit conversion factor.`
          );
        }
      } else {
        if (nextOpening !== null) {
          nextOpening = convertPrepQty(nextOpening, existing.unit, patch.unit, itemDef);
        }
        if (nextPrepared !== null) {
          nextPrepared = convertPrepQty(nextPrepared, existing.unit, patch.unit, itemDef);
        }
        if (nextUsed !== null) {
          nextUsed = convertPrepQty(nextUsed, existing.unit, patch.unit, itemDef);
        }
        if (nextWastage !== null) {
          nextWastage = convertPrepQty(nextWastage, existing.unit, patch.unit, itemDef);
        }
      }
      nextUnit = patch.unit;
    }

    const closing = calculatePrepClosing(nextOpening, nextPrepared, nextUsed, nextWastage);
    if (closing !== null && closing < 0) {
      throw new Error(
        `Negative closing balance (${closing} ${nextUnit}) is not allowed for "${existing.item_name}".`
      );
    }

    const preparedBy =
      patch.prepared_by !== undefined ? patch.prepared_by.trim() : existing.prepared_by;
    const checkedBy =
      patch.checked_by !== undefined ? patch.checked_by.trim() : existing.checked_by;

    const complete = isEntryComplete({
      opening_qty: nextOpening,
      prepared_qty: nextPrepared,
      used_qty: nextUsed,
      wastage_qty: nextWastage,
    });

    if (
      existing.opening_qty === null &&
      nextOpening !== null &&
      existing.opening_source === "MANUAL"
    ) {
      initialOpeningLogged = true;
    }

    const updatedEntry: PreparationRegisterEntry = {
      ...existing,
      unit: nextUnit,
      base_unit: getBaseUnit(nextUnit),
      opening_qty: nextOpening,
      prepared_qty: nextPrepared,
      used_qty: nextUsed,
      wastage_qty: nextWastage,
      closing_qty: closing,
      opening_base_qty:
        nextOpening !== null && isWeightUnit(nextUnit)
          ? convertPrepQty(nextOpening, nextUnit, "g")
          : nextOpening,
      closing_base_qty:
        closing !== null && isWeightUnit(nextUnit)
          ? convertPrepQty(closing, nextUnit, "g")
          : closing,
      prepared_by: preparedBy,
      checked_by: checkedBy,
      is_completed: complete,
      is_confirmed_zero:
        patch.is_confirmed_zero !== undefined
          ? patch.is_confirmed_zero
          : existing.is_confirmed_zero,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
      updated_at: now,
    };

    entryMap.set(patch.item_id, updatedEntry);
    updatedEntries.push(updatedEntry);
  }

  const nextRegister: PreparationRegister = {
    ...register,
    shift: payload.shift !== undefined ? payload.shift.trim() || "Morning" : register.shift,
    head_chef: payload.head_chef !== undefined ? payload.head_chef.trim() : register.head_chef,
    notes: payload.notes !== undefined ? payload.notes : register.notes,
    last_saved_at: now,
    updated_at: now,
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { error: regErr } = await admin
      .from("preparation_registers")
      .update({
        shift: nextRegister.shift,
        head_chef: nextRegister.head_chef,
        notes: nextRegister.notes,
        last_saved_at: nextRegister.last_saved_at,
        updated_at: nextRegister.updated_at,
      })
      .eq("id", register.id);
    if (regErr) throw new Error(regErr.message);

    if (updatedEntries.length > 0) {
      const { error: entErr } = await admin
        .from("preparation_register_entries")
        .upsert(updatedEntries, { onConflict: "id" });
      if (entErr) throw new Error(entErr.message);
    }
  } else {
    const store = readPrepStore();
    const rIdx = store.registers.findIndex((r) => r.id === register.id);
    if (rIdx !== -1) store.registers[rIdx] = nextRegister;
    for (const ue of updatedEntries) {
      const eIdx = store.entries.findIndex((e) => e.id === ue.id);
      if (eIdx !== -1) store.entries[eIdx] = ue;
    }
    writePrepStore(store);
  }

  await logPreparationAudit({
    register_id: register.id,
    action: initialOpeningLogged ? "OPENING_INITIALIZED" : "DRAFT_SAVED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: {
      date: dateStr,
      updatedCount: updatedEntries.length,
    },
  });

  return {
    register: nextRegister,
    entries: Array.from(entryMap.values()).sort((a, b) => {
      if (a.category_id !== b.category_id) return a.category_id.localeCompare(b.category_id);
      return a.item_number - b.item_number;
    }),
  };
}

// ---------------------------------------------------------------------------
// SUBMIT / CLOSE DAY & CARRY-FORWARD
// ---------------------------------------------------------------------------

export async function closePreparationRegister(
  dateStr: string,
  payload: {
    shift?: string;
    head_chef?: string;
    notes?: string | null;
    entries?: PreparationEntryPatch[];
  },
  actor: { name: string; role: string }
): Promise<{
  register: PreparationRegister;
  entries: PreparationRegisterEntry[];
  carryForwardStatus: {
    nextDate: string;
    carriedCount: number;
    hasNextDayConflict: boolean;
  };
}> {
  // First save any pending draft values atomically
  if (payload.entries && payload.entries.length > 0) {
    await savePreparationDraft(
      dateStr,
      {
        shift: payload.shift,
        head_chef: payload.head_chef,
        notes: payload.notes,
        entries: payload.entries,
      },
      actor
    );
  }

  const { register, entries } = await getPreparationRegisterByDate(dateStr, actor);

  if (register.status === "CLOSED" || register.status === "CORRECTED") {
    throw new Error(`Register for ${dateStr} is already ${register.status} and cannot be closed twice.`);
  }

  if (!register.shift?.trim() && !payload.shift?.trim()) {
    throw new Error("Shift is required before closing the preparation register.");
  }
  if (!register.head_chef?.trim() && !payload.head_chef?.trim()) {
    throw new Error("Head Chef name is required before closing the preparation register.");
  }

  // Validate all active items are complete and non-negative
  const incomplete: string[] = [];
  const negativeItems: string[] = [];
  const missingStaff: string[] = [];

  for (const entry of entries) {
    if (!isEntryComplete(entry)) {
      incomplete.push(entry.item_name);
      continue;
    }
    const closing = calculatePrepClosing(
      entry.opening_qty,
      entry.prepared_qty,
      entry.used_qty,
      entry.wastage_qty
    );
    if (closing === null || closing < 0) {
      negativeItems.push(`${entry.item_name} (${closing} ${entry.unit})`);
    }
    if (!entry.prepared_by?.trim() || !entry.checked_by?.trim()) {
      missingStaff.push(entry.item_name);
    }
  }

  if (incomplete.length > 0) {
    throw new Error(
      `Cannot close register: ${incomplete.length} item(s) are incomplete (${incomplete.slice(0, 4).join(", ")}${incomplete.length > 4 ? "..." : ""}).`
    );
  }
  if (negativeItems.length > 0) {
    throw new Error(
      `Cannot close register: negative closing balance detected for ${negativeItems.join(", ")}.`
    );
  }
  if (missingStaff.length > 0) {
    throw new Error(
      `Cannot close register: "Prepared by" and "Checked by" are required for all items (missing on: ${missingStaff.slice(0, 3).join(", ")}${missingStaff.length > 3 ? "..." : ""}).`
    );
  }

  const now = new Date().toISOString();
  const closedRegister: PreparationRegister = {
    ...register,
    shift: payload.shift?.trim() || register.shift,
    head_chef: payload.head_chef?.trim() || register.head_chef,
    notes: payload.notes !== undefined ? payload.notes : register.notes,
    status: "CLOSED",
    last_saved_at: now,
    closed_by: actor.name,
    closed_at: now,
    updated_at: now,
  };

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    const { error } = await admin
      .from("preparation_registers")
      .update({
        shift: closedRegister.shift,
        head_chef: closedRegister.head_chef,
        notes: closedRegister.notes,
        status: "CLOSED",
        last_saved_at: now,
        closed_by: actor.name,
        closed_at: now,
        updated_at: now,
      })
      .eq("id", register.id)
      .eq("status", "DRAFT");
    if (error) throw new Error(error.message);
  } else {
    const store = readPrepStore();
    const rIdx = store.registers.findIndex((r) => r.id === register.id);
    if (rIdx !== -1) store.registers[rIdx] = closedRegister;
    writePrepStore(store);
  }

  await logPreparationAudit({
    register_id: register.id,
    action: "REGISTER_CLOSED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: {
      date: dateStr,
      totalEntries: entries.length,
      shift: closedRegister.shift,
      head_chef: closedRegister.head_chef,
    },
  });

  // Carry-forward to next day safely (idempotent, never silently overwrites existing next-day balances)
  const nextDate = addDays(dateStr, 1);
  const nextDayData = await getPreparationRegisterByDate(nextDate, actor);

  await logPreparationAudit({
    register_id: nextDayData.register.id,
    action: "CARRY_FORWARD_APPLIED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: {
      sourceDate: dateStr,
      targetDate: nextDate,
      carriedCount: entries.length,
      hasConflict: nextDayData.register.has_conflict,
    },
  });

  return {
    register: closedRegister,
    entries,
    carryForwardStatus: {
      nextDate,
      carriedCount: entries.length,
      hasNextDayConflict: Boolean(nextDayData.register.has_conflict),
    },
  };
}

// ---------------------------------------------------------------------------
// AUTHORIZED CORRECTIONS & CONFLICT RECONCILIATION
// ---------------------------------------------------------------------------

export async function correctClosedPreparationEntry(
  dateStr: string,
  payload: {
    item_id: string;
    opening_qty?: number | null;
    prepared_qty?: number | null;
    used_qty?: number | null;
    wastage_qty?: number | null;
    prepared_by?: string;
    checked_by?: string;
    reason: string;
    allowNegative?: boolean;
  },
  actor: { name: string; role: string }
): Promise<{
  register: PreparationRegister;
  entry: PreparationRegisterEntry;
  downstreamConflicts: { date: string; registerId: string }[];
}> {
  if (!payload.reason || !payload.reason.trim()) {
    throw new Error("A detailed reason is required for authorized corrections.");
  }

  const { register, entries } = await getPreparationRegisterByDate(dateStr, actor);
  if (register.status === "DRAFT") {
    throw new Error("Draft registers can be edited directly without a correction record.");
  }

  const existing = entries.find((e) => e.item_id === payload.item_id);
  if (!existing) throw new Error("Preparation entry not found in this register.");

  const nextOpening =
    payload.opening_qty !== undefined
      ? parseOptionalQty(payload.opening_qty, "opening")
      : existing.opening_qty;
  const nextPrepared =
    payload.prepared_qty !== undefined
      ? parseOptionalQty(payload.prepared_qty, "prepared")
      : existing.prepared_qty;
  const nextUsed =
    payload.used_qty !== undefined
      ? parseOptionalQty(payload.used_qty, "used")
      : existing.used_qty;
  const nextWastage =
    payload.wastage_qty !== undefined
      ? parseOptionalQty(payload.wastage_qty, "wastage")
      : existing.wastage_qty;

  const nextClosing = calculatePrepClosing(nextOpening, nextPrepared, nextUsed, nextWastage);
  if (nextClosing !== null && nextClosing < 0 && !payload.allowNegative) {
    throw new Error(
      `Correction results in a negative closing balance (${nextClosing} ${existing.unit}).`
    );
  }

  const now = new Date().toISOString();
  const updatedEntry: PreparationRegisterEntry = {
    ...existing,
    opening_qty: nextOpening,
    prepared_qty: nextPrepared,
    used_qty: nextUsed,
    wastage_qty: nextWastage,
    closing_qty: nextClosing,
    opening_base_qty:
      nextOpening !== null && isWeightUnit(existing.unit)
        ? convertPrepQty(nextOpening, existing.unit, "g")
        : nextOpening,
    closing_base_qty:
      nextClosing !== null && isWeightUnit(existing.unit)
        ? convertPrepQty(nextClosing, existing.unit, "g")
        : nextClosing,
    prepared_by:
      payload.prepared_by !== undefined ? payload.prepared_by.trim() : existing.prepared_by,
    checked_by:
      payload.checked_by !== undefined ? payload.checked_by.trim() : existing.checked_by,
    is_completed: isEntryComplete({
      opening_qty: nextOpening,
      prepared_qty: nextPrepared,
      used_qty: nextUsed,
      wastage_qty: nextWastage,
    }),
    updated_at: now,
  };

  // Detect downstream conflicts on subsequent dates if closing changed
  const downstreamConflicts: { date: string; registerId: string }[] = [];
  const allItems = await getPreparationItems(true);
  const itemsMap = new Map(allItems.map((i) => [i.id, i]));

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    await admin
      .from("preparation_register_entries")
      .update({
        opening_qty: updatedEntry.opening_qty,
        prepared_qty: updatedEntry.prepared_qty,
        used_qty: updatedEntry.used_qty,
        wastage_qty: updatedEntry.wastage_qty,
        closing_qty: updatedEntry.closing_qty,
        opening_base_qty: updatedEntry.opening_base_qty,
        closing_base_qty: updatedEntry.closing_base_qty,
        prepared_by: updatedEntry.prepared_by,
        checked_by: updatedEntry.checked_by,
        is_completed: updatedEntry.is_completed,
        updated_at: now,
      })
      .eq("id", existing.id);

    await admin
      .from("preparation_registers")
      .update({ status: "CORRECTED", updated_at: now })
      .eq("id", register.id);

    const { data: laterRegs } = await admin
      .from("preparation_registers")
      .select("*")
      .gt("date", dateStr)
      .order("date", { ascending: true });

    for (const lr of laterRegs || []) {
      const { register: prevClosed, entriesByItemId: prevMap } =
        await getPreviousClosedRegisterAndEntries(lr.date);
      if (!prevClosed) continue;
      const { data: lrEntries } = await admin
        .from("preparation_register_entries")
        .select("*")
        .eq("register_id", lr.id);
      const conflicts = detectRegisterConflicts(
        (lrEntries || []) as PreparationRegisterEntry[],
        prevMap,
        itemsMap
      );
      if (conflicts.length > 0) {
        await admin
          .from("preparation_registers")
          .update({
            has_conflict: true,
            conflict_details: conflicts,
            updated_at: now,
          })
          .eq("id", lr.id);
        downstreamConflicts.push({ date: lr.date, registerId: lr.id });
      }
    }
  } else {
    const store = readPrepStore();
    const eIdx = store.entries.findIndex((e) => e.id === existing.id);
    if (eIdx !== -1) store.entries[eIdx] = updatedEntry;
    const rIdx = store.registers.findIndex((r) => r.id === register.id);
    if (rIdx !== -1) {
      store.registers[rIdx] = {
        ...store.registers[rIdx],
        status: "CORRECTED",
        updated_at: now,
      };
    }
    writePrepStore(store);

    const laterRegs = store.registers
      .filter((r) => r.date > dateStr)
      .sort((a, b) => a.date.localeCompare(b.date));

    for (const lr of laterRegs) {
      const { entriesByItemId: prevMap } = await getPreviousClosedRegisterAndEntries(lr.date);
      const lrEntries = store.entries.filter((e) => e.register_id === lr.id);
      const conflicts = detectRegisterConflicts(lrEntries, prevMap, itemsMap);
      if (conflicts.length > 0) {
        const idx = store.registers.findIndex((r) => r.id === lr.id);
        if (idx !== -1) {
          store.registers[idx] = {
            ...store.registers[idx],
            has_conflict: true,
            conflict_details: conflicts,
            updated_at: now,
          };
        }
        downstreamConflicts.push({ date: lr.date, registerId: lr.id });
      }
    }
    writePrepStore(store);
  }

  await logPreparationAudit({
    register_id: register.id,
    item_id: existing.item_id,
    action: "HISTORICAL_CORRECTION",
    actor_name: actor.name,
    actor_role: actor.role,
    reason: payload.reason.trim(),
    original_value: {
      opening_qty: existing.opening_qty,
      prepared_qty: existing.prepared_qty,
      used_qty: existing.used_qty,
      wastage_qty: existing.wastage_qty,
      closing_qty: existing.closing_qty,
    },
    corrected_value: {
      opening_qty: updatedEntry.opening_qty,
      prepared_qty: updatedEntry.prepared_qty,
      used_qty: updatedEntry.used_qty,
      wastage_qty: updatedEntry.wastage_qty,
      closing_qty: updatedEntry.closing_qty,
    },
    affected_balance_type:
      existing.opening_qty !== updatedEntry.opening_qty ? "OPENING_AND_CLOSING" : "CLOSING",
    downstream_conflicts: downstreamConflicts,
  });

  return {
    register: { ...register, status: "CORRECTED", updated_at: now },
    entry: updatedEntry,
    downstreamConflicts,
  };
}

export async function reconcilePreparationConflict(
  dateStr: string,
  actor: { name: string; role: string }
): Promise<{
  register: PreparationRegister;
  entries: PreparationRegisterEntry[];
  reconciledCount: number;
}> {
  const { register, items, entries } = await getPreparationRegisterByDate(dateStr, actor);
  const { entriesByItemId: prevMap } = await getPreviousClosedRegisterAndEntries(dateStr);
  const itemsMap = new Map(items.map((i) => [i.id, i]));
  const conflicts = detectRegisterConflicts(entries, prevMap, itemsMap);
  const now = new Date().toISOString();
  const updatedEntries: PreparationRegisterEntry[] = [];

  for (const c of conflicts) {
    const entry = entries.find((e) => e.item_id === c.item_id);
    if (!entry) continue;
    const newClosing = calculatePrepClosing(
      c.expected_opening,
      entry.prepared_qty,
      entry.used_qty,
      entry.wastage_qty
    );
    updatedEntries.push({
      ...entry,
      opening_qty: c.expected_opening,
      closing_qty: newClosing,
      opening_base_qty: isWeightUnit(entry.unit)
        ? convertPrepQty(c.expected_opening, entry.unit, "g")
        : c.expected_opening,
      closing_base_qty:
        newClosing !== null && isWeightUnit(entry.unit)
          ? convertPrepQty(newClosing, entry.unit, "g")
          : newClosing,
      opening_source: "CARRY_FORWARD",
      updated_at: now,
    });
  }

  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    if (updatedEntries.length > 0) {
      await admin
        .from("preparation_register_entries")
        .upsert(updatedEntries, { onConflict: "id" });
    }
    await admin
      .from("preparation_registers")
      .update({
        has_conflict: false,
        conflict_details: null,
        updated_at: now,
      })
      .eq("id", register.id);
  } else {
    const store = readPrepStore();
    for (const ue of updatedEntries) {
      const idx = store.entries.findIndex((e) => e.id === ue.id);
      if (idx !== -1) store.entries[idx] = ue;
    }
    const rIdx = store.registers.findIndex((r) => r.id === register.id);
    if (rIdx !== -1) {
      store.registers[rIdx] = {
        ...store.registers[rIdx],
        has_conflict: false,
        conflict_details: null,
        updated_at: now,
      };
    }
    writePrepStore(store);
  }

  await logPreparationAudit({
    register_id: register.id,
    action: "CONFLICT_RECONCILED",
    actor_name: actor.name,
    actor_role: actor.role,
    payload: { date: dateStr, reconciledItems: conflicts },
  });

  const refreshed = await getPreparationRegisterByDate(dateStr, actor);
  return {
    register: refreshed.register,
    entries: refreshed.entries,
    reconciledCount: updatedEntries.length,
  };
}

// ---------------------------------------------------------------------------
// HISTORY & ANALYTICS (Unit-safe aggregation)
// ---------------------------------------------------------------------------

export async function getPreparationHistory(filters?: {
  fromDate?: string;
  toDate?: string;
  categoryId?: string;
  itemId?: string;
}): Promise<{
  registers: PreparationRegister[];
  entries: PreparationRegisterEntry[];
}> {
  if (await isPrepSupabaseAvailable()) {
    const admin = getSupabaseAdminClient() as any;
    let regQ = admin
      .from("preparation_registers")
      .select("*")
      .order("date", { ascending: false })
      .limit(60);
    if (filters?.fromDate) regQ = regQ.gte("date", filters.fromDate);
    if (filters?.toDate) regQ = regQ.lte("date", filters.toDate);
    const { data: regs, error: regErr } = await regQ;
    if (regErr) throw new Error(regErr.message);

    const regIds = (regs || []).map((r: any) => r.id);
    if (regIds.length === 0) return { registers: [], entries: [] };

    let entQ = admin
      .from("preparation_register_entries")
      .select("*")
      .in("register_id", regIds);
    if (filters?.categoryId) entQ = entQ.eq("category_id", filters.categoryId);
    if (filters?.itemId) entQ = entQ.eq("item_id", filters.itemId);
    const { data: ents, error: entErr } = await entQ;
    if (entErr) throw new Error(entErr.message);

    return {
      registers: (regs || []) as PreparationRegister[],
      entries: (ents || []) as PreparationRegisterEntry[],
    };
  }

  const store = readPrepStore();
  const regs = store.registers
    .filter((r) => {
      if (filters?.fromDate && r.date < filters.fromDate) return false;
      if (filters?.toDate && r.date > filters.toDate) return false;
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 60);

  const regIdSet = new Set(regs.map((r) => r.id));
  const ents = store.entries.filter((e) => {
    if (!regIdSet.has(e.register_id)) return false;
    if (filters?.categoryId && e.category_id !== filters.categoryId) return false;
    if (filters?.itemId && e.item_id !== filters.itemId) return false;
    return true;
  });

  return { registers: regs, entries: ents };
}

export async function getPreparationAnalytics(filters?: {
  fromDate?: string;
  toDate?: string;
  categoryId?: string;
  itemId?: string;
}) {
  const { registers, entries } = await getPreparationHistory(filters);
  const regDateMap = new Map(registers.map((r) => [r.id, r]));

  // Aggregate strictly by compatible unit (kg normalized to g, while pcs/portions/ml stay separate)
  const unitTotals: Record<
    string,
    { unit: string; prepared: number; used: number; wastage: number; closing: number }
  > = {};

  const itemStatsMap = new Map<
    string,
    {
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
    }
  >();

  const dailyActivityMap = new Map<
    string,
    {
      date: string;
      status: string;
      shift: string;
      head_chef: string;
      completed_items: number;
      total_items: number;
      byUnit: Record<string, { prepared: number; used: number; wastage: number; closing: number }>;
    }
  >();

  for (const e of entries) {
    const reg = regDateMap.get(e.register_id);
    if (!reg) continue;

    const normUnit = isWeightUnit(e.unit) ? "g" : e.unit;
    const factor = e.unit === "kg" ? 1000 : 1;

    const prepVal = e.prepared_qty !== null ? roundPrepQty(e.prepared_qty * factor) : 0;
    const usedVal = e.used_qty !== null ? roundPrepQty(e.used_qty * factor) : 0;
    const wasteVal = e.wastage_qty !== null ? roundPrepQty(e.wastage_qty * factor) : 0;
    const closeVal = e.closing_qty !== null ? roundPrepQty(e.closing_qty * factor) : 0;

    if (!unitTotals[normUnit]) {
      unitTotals[normUnit] = { unit: normUnit, prepared: 0, used: 0, wastage: 0, closing: 0 };
    }
    unitTotals[normUnit].prepared = roundPrepQty(unitTotals[normUnit].prepared + prepVal);
    unitTotals[normUnit].used = roundPrepQty(unitTotals[normUnit].used + usedVal);
    unitTotals[normUnit].wastage = roundPrepQty(unitTotals[normUnit].wastage + wasteVal);
    unitTotals[normUnit].closing = roundPrepQty(unitTotals[normUnit].closing + closeVal);

    if (!itemStatsMap.has(e.item_id)) {
      itemStatsMap.set(e.item_id, {
        item_id: e.item_id,
        item_name: e.item_name,
        category_id: e.category_id,
        unit: normUnit,
        total_prepared: 0,
        total_used: 0,
        total_wastage: 0,
        latest_closing: null,
        latest_date: null,
        days_recorded: 0,
      });
    }
    const ist = itemStatsMap.get(e.item_id)!;
    ist.total_prepared = roundPrepQty(ist.total_prepared + prepVal);
    ist.total_used = roundPrepQty(ist.total_used + usedVal);
    ist.total_wastage = roundPrepQty(ist.total_wastage + wasteVal);
    if (e.is_completed) ist.days_recorded += 1;
    if (
      e.closing_qty !== null &&
      (!ist.latest_date || reg.date >= ist.latest_date)
    ) {
      ist.latest_date = reg.date;
      ist.latest_closing = closeVal;
    }

    if (!dailyActivityMap.has(reg.date)) {
      dailyActivityMap.set(reg.date, {
        date: reg.date,
        status: reg.status,
        shift: reg.shift,
        head_chef: reg.head_chef,
        completed_items: 0,
        total_items: 0,
        byUnit: {},
      });
    }
    const da = dailyActivityMap.get(reg.date)!;
    da.total_items += 1;
    if (e.is_completed) da.completed_items += 1;
    if (!da.byUnit[normUnit]) {
      da.byUnit[normUnit] = { prepared: 0, used: 0, wastage: 0, closing: 0 };
    }
    da.byUnit[normUnit].prepared = roundPrepQty(da.byUnit[normUnit].prepared + prepVal);
    da.byUnit[normUnit].used = roundPrepQty(da.byUnit[normUnit].used + usedVal);
    da.byUnit[normUnit].wastage = roundPrepQty(da.byUnit[normUnit].wastage + wasteVal);
    da.byUnit[normUnit].closing = roundPrepQty(da.byUnit[normUnit].closing + closeVal);
  }

  return {
    unitTotals: Object.values(unitTotals),
    itemStats: Array.from(itemStatsMap.values()),
    dailyActivity: Array.from(dailyActivityMap.values()).sort((a, b) =>
      b.date.localeCompare(a.date)
    ),
  };
}
