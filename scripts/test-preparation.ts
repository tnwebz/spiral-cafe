import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

// Isolate Preparation store to a temp file so production data is never touched
const tempPrepStore = path.join(os.tmpdir(), `spiral-prep-test-${Date.now()}.json`);
process.env.TEST_PREPARATION_STORE_PATH = tempPrepStore;

import {
  getPreparationCategories,
  getPreparationItems,
  getPreparationRegisterByDate,
  savePreparationDraft,
  closePreparationRegister,
  correctClosedPreparationEntry,
  reconcilePreparationConflict,
  getPreparationHistory,
  getPreparationAnalytics,
  getPreparationAuditLogs,
  getPreparationPermissions,
  convertPrepQty,
  canConvertPrepUnit,
  calculatePrepClosing,
} from "../src/lib/preparation";

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) {
    console.log(`✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`❌ FAIL: ${name}${detail ? ` (${detail})` : ""}`);
    failed++;
  }
}

async function run() {
  console.log("=== SPIRAL CAFE PREPARATION MODULE — END-TO-END TEST SUITE ===\n");

  const adminActor = { name: "Nithish Admin", role: "ADMIN" };
  const kitchenActor = { name: "Chef Ravi", role: "KITCHEN" };

  // Snapshot existing inventory_store.json if it exists (Test 7 baseline)
  const invStorePath = path.join(process.cwd(), "src", "data", "inventory_store.json");
  const invHashBefore = fs.existsSync(invStorePath)
    ? crypto.createHash("sha256").update(fs.readFileSync(invStorePath)).digest("hex")
    : null;

  // -------------------------------------------------------------------------
  // TEST 1: Preparation Master (Exact 23 items: 11 Sauce + 12 Food)
  // -------------------------------------------------------------------------
  const cats = await getPreparationCategories();
  const items = await getPreparationItems();
  const sauceItems = items.filter((i) => i.category_id === "prep_cat_sauce");
  const foodItems = items.filter((i) => i.category_id === "prep_cat_food");

  assert(cats.length === 2, "1a. Exactly 2 preparation categories exist");
  assert(items.length === 23, "1b. Exactly 23 preparation items exist", `got ${items.length}`);
  assert(sauceItems.length === 11, "1c. Sauce Preparation has exactly 11 items");
  assert(foodItems.length === 12, "1d. Food Preparation has exactly 12 items");
  assert(
    sauceItems[0].name === "Spiral Burger Sauce" && sauceItems[10].name === "Pesto Paste",
    "1e. Sauce Preparation exact order & names preserved"
  );
  assert(
    foodItems[0].name === "Burgers & Sandos" && foodItems[11].name === "Corn",
    "1f. Food Preparation exact order & names preserved"
  );

  // -------------------------------------------------------------------------
  // TEST 2: Day 1 Register — Draft Save, Persistence, Closing Calc & Close Day
  // -------------------------------------------------------------------------
  const day1 = "2026-12-01";
  const reg1Init = await getPreparationRegisterByDate(day1, adminActor);
  assert(reg1Init.register.day_name === "Tuesday", "2a. Day name derived automatically (Tuesday)");
  assert(reg1Init.entries.length === 23, "2b. Day 1 register initialized with all 23 items");

  const day1Patches = reg1Init.entries.map((e) => {
    if (e.item_id === "prep_sauce_01") {
      return {
        item_id: e.item_id,
        opening_qty: 500,
        prepared_qty: 1000,
        used_qty: 700,
        wastage_qty: 50,
        prepared_by: "Chef A",
        checked_by: "Head Chef",
      };
    }
    return {
      item_id: e.item_id,
      opening_qty: 10,
      prepared_qty: 20,
      used_qty: 15,
      wastage_qty: 2,
      prepared_by: "Chef B",
      checked_by: "Head Chef",
    };
  });

  const savedDay1 = await savePreparationDraft(
    day1,
    { shift: "Morning", head_chef: "Chef Arjun", entries: day1Patches },
    kitchenActor
  );
  const burgerSauceDay1 = savedDay1.entries.find((e) => e.item_id === "prep_sauce_01");
  assert(burgerSauceDay1?.closing_qty === 750, "2c. Spiral Burger Sauce closing = 500+1000-700-50 = 750");

  // Re-fetch Day 1 to confirm persistence
  const reloadedDay1 = await getPreparationRegisterByDate(day1, adminActor);
  assert(
    reloadedDay1.entries.find((e) => e.item_id === "prep_sauce_01")?.closing_qty === 750 &&
      reloadedDay1.register.head_chef === "Chef Arjun",
    "2d. Day 1 draft persisted cleanly across reload"
  );

  // Close Day 1
  const closedDay1 = await closePreparationRegister(day1, {}, adminActor);
  assert(closedDay1.register.status === "CLOSED", "2e. Day 1 register closed successfully");
  assert(
    closedDay1.carryForwardStatus.nextDate === "2026-12-02" &&
      closedDay1.carryForwardStatus.carriedCount === 23,
    "2f. Day 1 closure triggered carry-forward for all 23 items to Day 2"
  );

  // -------------------------------------------------------------------------
  // TEST 3: Day 2 Carry-Forward & Idempotency
  // -------------------------------------------------------------------------
  const day2 = "2026-12-02";
  const reg2 = await getPreparationRegisterByDate(day2, adminActor);
  const reg2Repeat = await getPreparationRegisterByDate(day2, adminActor);
  assert(reg2.entries.length === 23 && reg2Repeat.entries.length === 23, "3a. Repeated Day 2 load is idempotent (no duplicate entries)");
  const burgerSauceDay2 = reg2.entries.find((e) => e.item_id === "prep_sauce_01");
  const cornDay2 = reg2.entries.find((e) => e.item_id === "prep_food_12");
  assert(burgerSauceDay2?.opening_qty === 750, "3b. Spiral Burger Sauce Day 2 opening auto-populated as 750 g");
  assert(cornDay2?.opening_qty === 13 && cornDay2?.unit === "pcs", "3c. Food Prep item (Corn) carried forward 13 pcs");

  // Save & Close Day 2
  const day2Patches = reg2.entries.map((e) => {
    if (e.item_id === "prep_sauce_01") {
      return {
        item_id: e.item_id,
        prepared_qty: 500,
        used_qty: 600,
        wastage_qty: 50,
        prepared_by: "Chef A",
        checked_by: "Head Chef",
      };
    }
    return {
      item_id: e.item_id,
      prepared_qty: 5,
      used_qty: 4,
      wastage_qty: 1,
      prepared_by: "Chef B",
      checked_by: "Head Chef",
    };
  });
  await closePreparationRegister(
    day2,
    { shift: "Morning", head_chef: "Chef Arjun", entries: day2Patches },
    adminActor
  );
  const reg3 = await getPreparationRegisterByDate("2026-12-03", adminActor);
  assert(
    reg3.entries.find((e) => e.item_id === "prep_sauce_01")?.opening_qty === 600,
    "3d. Day 3 Spiral Burger Sauce opening auto-populated as 600 g"
  );

  // -------------------------------------------------------------------------
  // TEST 4: Historical Data Protection, RBAC & Downstream Conflict Flagging
  // -------------------------------------------------------------------------
  let draftOnClosedBlocked = false;
  try {
    await savePreparationDraft(day1, { entries: [{ item_id: "prep_sauce_01", prepared_qty: 9999 }] }, adminActor);
  } catch {
    draftOnClosedBlocked = true;
  }
  assert(draftOnClosedBlocked, "4a. Direct draft edit on closed Day 1 is blocked");

  const kitchenPerms = getPreparationPermissions("KITCHEN");
  const cashierPerms = getPreparationPermissions("CASHIER");
  const adminPerms = getPreparationPermissions("ADMIN");
  assert(
    !kitchenPerms.canCorrectClosed && !cashierPerms.canCorrectClosed && adminPerms.canCorrectClosed,
    "4b. RBAC restricts historical corrections to ADMIN only"
  );

  const corrRes = await correctClosedPreparationEntry(
    day1,
    { item_id: "prep_sauce_01", wastage_qty: 100, reason: "Recounted wastage bin" },
    adminActor
  );
  assert(
    corrRes.register.status === "CORRECTED" && corrRes.entry.closing_qty === 700,
    "4c. Authorized correction updated Day 1 closing to 700 g and marked CORRECTED"
  );
  assert(
    corrRes.downstreamConflicts.some((c) => c.date === day2),
    "4d. Downstream Day 2 opening balance conflict flagged automatically"
  );

  const day2AfterCorr = await getPreparationRegisterByDate(day2, adminActor);
  assert(
    day2AfterCorr.register.has_conflict === true &&
      day2AfterCorr.entries.find((e) => e.item_id === "prep_sauce_01")?.opening_qty === 750,
    "4e. Existing Day 2 opening balance was NOT silently overwritten"
  );

  await reconcilePreparationConflict(day2, adminActor);
  const day2Reconciled = await getPreparationRegisterByDate(day2, adminActor);
  assert(
    day2Reconciled.register.has_conflict === false &&
      day2Reconciled.entries.find((e) => e.item_id === "prep_sauce_01")?.opening_qty === 700,
    "4f. Explicit conflict reconciliation updated Day 2 opening to 700 g"
  );

  // -------------------------------------------------------------------------
  // TEST 5: Measurement Units & Incompatible Unit Protection
  // -------------------------------------------------------------------------
  assert(convertPrepQty(1, "kg", "g") === 1000, "5a. Weight conversion 1 kg = 1000 g");
  assert(convertPrepQty(500, "g", "kg") === 0.5, "5b. Weight conversion 500 g = 0.5 kg");
  assert(!canConvertPrepUnit("pcs", "g"), "5c. Incompatible pcs -> g blocked without conversion factor");
  assert(!canConvertPrepUnit("portions", "kg"), "5d. Incompatible portions -> kg blocked without conversion factor");
  assert(!canConvertPrepUnit("g", "ml"), "5e. Incompatible g -> ml blocked without conversion factor");
  assert(
    calculatePrepClosing(0.125, 0.375, 0.2, 0.05) === 0.25,
    "5f. Decimal precision preserved cleanly"
  );

  let incompatibleUnitBlocked = false;
  try {
    await savePreparationDraft(
      "2026-12-03",
      { entries: [{ item_id: "prep_food_01", unit: "pcs" }] },
      adminActor
    );
  } catch {
    incompatibleUnitBlocked = true;
  }
  assert(incompatibleUnitBlocked, "5g. Changing kg -> pcs with existing opening balance is blocked");

  // -------------------------------------------------------------------------
  // TEST 6: Validation, Double Closure & Missing-Date Gap Handling
  // -------------------------------------------------------------------------
  let negClosingBlocked = false;
  try {
    await savePreparationDraft(
      "2026-12-03",
      { entries: [{ item_id: "prep_sauce_01", opening_qty: 100, prepared_qty: 0, used_qty: 200, wastage_qty: 0 }] },
      adminActor
    );
  } catch {
    negClosingBlocked = true;
  }
  assert(negClosingBlocked, "6a. Negative closing balance rejected");

  let doubleCloseBlocked = false;
  try {
    await closePreparationRegister(day1, {}, adminActor);
  } catch {
    doubleCloseBlocked = true;
  }
  assert(doubleCloseBlocked, "6b. Closing an already closed register twice is blocked");

  // Missing-date gap handling: Day 5 should carry forward from most recent closed Day 2 (550 g after Day 2 reconciliation)
  const regDay5 = await getPreparationRegisterByDate("2026-12-05", adminActor);
  assert(
    regDay5.previousClosedDate === day2 &&
      regDay5.entries.find((e) => e.item_id === "prep_sauce_01")?.opening_qty === 550,
    "6c. Skipped-date gap (Day 5) carries forward from most recent closed register (Day 2)"
  );

  // -------------------------------------------------------------------------
  // TEST 7: Strict Inventory Isolation
  // -------------------------------------------------------------------------
  const invHashAfter = fs.existsSync(invStorePath)
    ? crypto.createHash("sha256").update(fs.readFileSync(invStorePath)).digest("hex")
    : null;
  assert(invHashBefore === invHashAfter, "7a. Raw ingredient inventory store completely untouched");

  // -------------------------------------------------------------------------
  // TEST 8: History, Unit-Safe Analytics & Audit Logs
  // -------------------------------------------------------------------------
  const hist = await getPreparationHistory({ fromDate: "2026-12-01", toDate: "2026-12-05" });
  const analytics = await getPreparationAnalytics({ fromDate: "2026-12-01", toDate: "2026-12-05" });
  const audits = await getPreparationAuditLogs({ limit: 50 });

  assert(hist.registers.length >= 3, "8a. History returns date-wise preparation registers");
  assert(
    analytics.unitTotals.some((u) => u.unit === "g") &&
      analytics.unitTotals.some((u) => u.unit === "pcs") &&
      analytics.unitTotals.some((u) => u.unit === "portions"),
    "8b. Analytics keeps g, pcs, and portions strictly separate without mixing units"
  );
  assert(
    audits.some((a) => a.action === "HISTORICAL_CORRECTION") &&
      audits.some((a) => a.action === "CONFLICT_RECONCILED"),
    "8c. Independent preparation audit trail recorded closures, corrections & reconciliations"
  );

  try {
    fs.unlinkSync(tempPrepStore);
  } catch {}

  console.log(`\n=== TEST RESULTS: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error("Test suite crashed:", err);
  process.exit(1);
});
