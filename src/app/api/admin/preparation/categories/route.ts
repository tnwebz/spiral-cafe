import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/auth";
import {
  getPreparationPermissions,
  getPreparationCategories,
  createPreparationCategory,
  updatePreparationCategory,
  deletePreparationCategory,
} from "@/lib/preparation";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await verifyAdminSession(req);
  if (!session.authenticated) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const categories = await getPreparationCategories();
    return NextResponse.json(
      { success: true, categories },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to load preparation categories" },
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
      { success: false, error: "Forbidden: Admin privileges required." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const category = await createPreparationCategory(
      {
        code: body.code,
        name: body.name,
        display_order: body.display_order !== undefined ? Number(body.display_order) : undefined,
      },
      { name: session.user || "Admin", role: session.role || "ADMIN" }
    );
    return NextResponse.json({ success: true, category });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to create preparation category" },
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
  if (!perms.canManageItems) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Admin privileges required." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    if (!body.id) {
      return NextResponse.json({ success: false, error: "Category id is required" }, { status: 400 });
    }
    const category = await updatePreparationCategory(
      body.id,
      {
        code: body.code,
        name: body.name,
        display_order: body.display_order !== undefined ? Number(body.display_order) : undefined,
        is_active: body.is_active,
      },
      { name: session.user || "Admin", role: session.role || "ADMIN" }
    );
    return NextResponse.json({ success: true, category });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to update preparation category" },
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
      { success: false, error: "Forbidden: Admin privileges required." },
      { status: 403 }
    );
  }

  try {
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, error: "id parameter is required" }, { status: 400 });
    }
    await deletePreparationCategory(id, {
      name: session.user || "Admin",
      role: session.role || "ADMIN",
    });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Failed to delete preparation category" },
      { status: 400 }
    );
  }
}
