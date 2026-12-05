import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/auth";
import {
  getPreparationPermissions,
  getPreparationCategories,
  getPreparationItems,
  createPreparationItem,
  updatePreparationItem,
  deletePreparationItem,
} from "@/lib/preparation";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const url = new URL(req.url);
    const includeInactive = url.searchParams.get("includeInactive") === "true";
    const [categories, items] = await Promise.all([
      getPreparationCategories(),
      getPreparationItems(includeInactive),
    ]);
    return NextResponse.json(
      { success: true, categories, items },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to load preparation master" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canManageItems) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Admin privileges required to manage preparation items." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const created = await createPreparationItem(
      {
        name: body.name,
        category_id: body.category_id,
        default_unit: body.default_unit || "g",
        allowed_units: body.allowed_units,
        conversion_factor:
          body.conversion_factor !== undefined && body.conversion_factor !== ""
            ? Number(body.conversion_factor)
            : null,
        conversion_from_unit: body.conversion_from_unit || null,
        conversion_to_unit: body.conversion_to_unit || null,
        display_order: body.display_order !== undefined ? Number(body.display_order) : undefined,
        notes: body.notes || null,
      },
      { name: session.user || "Admin", role: session.role || "ADMIN" }
    );

    return NextResponse.json(
      { success: true, item: created },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to create preparation item" },
      { status: 400 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canManageItems && !perms.canConfigureUnits) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Admin privileges required to update preparation items." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    if (!body.id) {
      return NextResponse.json({ success: false, error: "Item id is required" }, { status: 400 });
    }
    const updated = await updatePreparationItem(
      body.id,
      {
        name: body.name,
        category_id: body.category_id,
        default_unit: body.default_unit,
        allowed_units: body.allowed_units,
        conversion_factor:
          body.conversion_factor !== undefined && body.conversion_factor !== "" && body.conversion_factor !== null
            ? Number(body.conversion_factor)
            : body.conversion_factor === null
            ? null
            : undefined,
        conversion_from_unit: body.conversion_from_unit,
        conversion_to_unit: body.conversion_to_unit,
        display_order: body.display_order !== undefined ? Number(body.display_order) : undefined,
        is_active: body.is_active,
        notes: body.notes,
      },
      { name: session.user || "Admin", role: session.role || "ADMIN" }
    );

    return NextResponse.json(
      { success: true, item: updated },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to update preparation item" },
      { status: 400 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const perms = getPreparationPermissions(session.role);
  if (!perms.canManageItems) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Admin privileges required to delete preparation items." },
      { status: 403 }
    );
  }

  try {
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, error: "id parameter is required" }, { status: 400 });
    }
    await deletePreparationItem(id, {
      name: session.user || "Admin",
      role: session.role || "ADMIN",
    });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to delete preparation item" },
      { status: 400 }
    );
  }
}
