import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/lib/auth";
import { getAllMenuItems } from "@/lib/db";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getInventoryCategories, createInventoryCategory, archiveInventoryCategory } from "@/lib/inventory";

export const dynamic = "force-dynamic";

export const DEFAULT_MENU_CATEGORIES = [
  { id: "side-quest", name: "Side Quest" },
  { id: "the-wing-dept", name: "Wing Dept." },
  { id: "share-club", name: "Share Club" },
  { id: "burgers", name: "Burgers" },
  { id: "sandos", name: "Sandos" },
  { id: "pasta", name: "Pasta" },
  { id: "hot-coffee", name: "Hot Coffee" },
  { id: "iced-coffee", name: "Iced Coffee" },
  { id: "coolers", name: "Coolers" },
  { id: "shakes", name: "Shakes" },
  { id: "speciality", name: "Speciality" },
  { id: "baristazz-special", name: "Baristazz Special" },
  { id: "combos", name: "Special Combos" },
];

export async function GET() {
  try {
    const map = new Map<string, { id: string; name: string; isCustom?: boolean }>();

    for (const c of DEFAULT_MENU_CATEGORIES) {
      map.set(c.id.toLowerCase(), { ...c, isCustom: false });
    }

    // Include custom menu categories synced into inventory_categories
    try {
      const invCats = await getInventoryCategories();
      for (const ic of invCats) {
        if (ic.id.startsWith("menu_cat_")) {
          const slug = ic.id.replace(/^menu_cat_/, "");
          if (!map.has(slug.toLowerCase())) {
            map.set(slug.toLowerCase(), { id: slug, name: ic.name, isCustom: true });
          }
        }
      }
    } catch {}

    // Also include any category present on existing menu items
    try {
      const items = await getAllMenuItems();
      for (const it of items) {
        const cid = (it.categoryId || "").trim();
        const cname = (it.categoryName || cid).trim();
        if (cid && !map.has(cid.toLowerCase())) {
          map.set(cid.toLowerCase(), { id: cid, name: cname, isCustom: true });
        }
      }
    } catch {}

    return NextResponse.json(
      { success: true, categories: Array.from(map.values()) },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to load menu categories." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const authError = await requireAdminAuth(req, "ADMIN");
  if (authError) return authError;

  try {
    const body = await req.json();
    const rawName = String(body.name || "").trim();
    if (!rawName) {
      return NextResponse.json(
        { success: false, error: "Category name is required." },
        { status: 400 }
      );
    }

    const slug = rawName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

    if (!slug) {
      return NextResponse.json(
        { success: false, error: "Please enter a valid category name." },
        { status: 400 }
      );
    }

    // Sync to inventory_categories so it also shows in the Inventory page
    const invCats = await getInventoryCategories();
    const existingInv = invCats.find(
      (c) =>
        c.id === `menu_cat_${slug}` ||
        c.name.toLowerCase().trim() === rawName.toLowerCase()
    );

    if (!existingInv) {
      const usedCodes = new Set(invCats.map((c) => c.code.toUpperCase()));
      let nextCode = "";
      for (let i = 65; i <= 90; i++) {
        const ch = String.fromCharCode(i);
        if (!usedCodes.has(ch)) {
          nextCode = ch;
          break;
        }
      }
      if (!nextCode) {
        nextCode = `M${invCats.length + 1}`;
      }

      const maxOrder = invCats.reduce(
        (max, c) => Math.max(max, c.display_order || 0),
        0
      );

      // Insert with deterministic menu_cat_<slug> ID in Supabase if available, else createInventoryCategory
      try {
        const sb = getSupabaseAdminClient() as any;
        const now = new Date().toISOString();
        const { error } = await sb.from("inventory_categories").upsert({
          id: `menu_cat_${slug}`,
          code: nextCode,
          name: rawName,
          display_order: maxOrder + 1,
          is_active: true,
          created_at: now,
          updated_at: now,
        });
        if (error) {
          await createInventoryCategory({
            code: nextCode,
            name: rawName,
            display_order: maxOrder + 1,
            is_active: true,
          });
        }
      } catch {
        await createInventoryCategory({
          code: nextCode,
          name: rawName,
          display_order: maxOrder + 1,
          is_active: true,
        });
      }
    }

    return NextResponse.json(
      {
        success: true,
        category: { id: slug, name: rawName },
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error("Create menu category error:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Failed to create category." },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const authError = await requireAdminAuth(req, "ADMIN");
  if (authError) return authError;

  try {
    const url = new URL(req.url);
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) {
      return NextResponse.json(
        { success: false, error: "Category id is required." },
        { status: 400 }
      );
    }

    const isDefault = DEFAULT_MENU_CATEGORIES.some(
      (c) => c.id.toLowerCase() === id.toLowerCase()
    );
    if (isDefault) {
      return NextResponse.json(
        { success: false, error: "Default menu categories cannot be deleted." },
        { status: 400 }
      );
    }

    // Ensure no menu items still belong to this category
    const items = await getAllMenuItems();
    const matchingItems = items.filter(
      (it) => (it.categoryId || "").toLowerCase() === id.toLowerCase()
    );
    if (matchingItems.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: `Cannot delete category: ${matchingItems.length} menu item(s) still belong to it. Move or delete those items first.`,
        },
        { status: 400 }
      );
    }

    // Archive/remove the synced inventory category
    const invId = `menu_cat_${id}`;
    const res = await archiveInventoryCategory(invId);
    if (!res.success && res.message && !res.message.includes("not found")) {
      return NextResponse.json(
        { success: false, error: res.message },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "Category deleted from Menu Management & Inventory.",
    });
  } catch (err: any) {
    console.error("Delete menu category error:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Failed to delete category." },
      { status: 500 }
    );
  }
}
